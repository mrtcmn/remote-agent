// The master shares its owner's git credentials (SSH keys and GitHub Apps)
// with each paired machine, so one setup on the master serves all machines.
// The bundle travels encrypted with a key from the machine token: only the
// master and that machine know the token, even when the path is plain HTTP.
// Each machine keeps copies under ids `${pairedMasterId}:${masterRowId}`, so a
// key removed on the master is removed on the next pull.
import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { eq, inArray, like } from 'drizzle-orm';
import { db, sshKeys, githubApps, githubAppInstallations, projects } from '../../db';
import type { PairedMaster } from '../../db/schema';
import { encrypt, decrypt, getEncryptionKey } from '../github-app/crypto';
import { workspaceService } from '../workspace';

type App = typeof githubApps.$inferSelect;
type Installation = typeof githubAppInstallations.$inferSelect;

export interface CredentialBundle {
  sshKeys: Array<{ id: string; name: string; publicKey: string; privateKey: string }>;
  /** Secrets are plaintext inside the box; each side encrypts them at rest with its own key. */
  githubApps: Array<App & { installations: Installation[] }>;
}

const boxKey = (machineToken: string) =>
  createHash('sha256').update(`ra-credentials\0${machineToken}`).digest();

export const sealBundle = (bundle: CredentialBundle, machineToken: string) =>
  encrypt(JSON.stringify(bundle), boxKey(machineToken));

export const openBundle = (box: string, machineToken: string): CredentialBundle =>
  JSON.parse(decrypt(box, boxKey(machineToken)));

/** Master side: the owner's keys and apps, with the secrets in plaintext. */
export async function credentialBundle(userId: string): Promise<CredentialBundle> {
  const key = getEncryptionKey();
  const keys = await db.query.sshKeys.findMany({ where: eq(sshKeys.userId, userId) });
  const shared = await Promise.all(keys.map(async (k: typeof sshKeys.$inferSelect) => {
    const privateKey = await readFile(k.privateKeyPath, 'utf8').catch(() => null);
    return privateKey ? { id: k.id, name: k.name, publicKey: k.publicKey, privateKey } : null;
  }));
  const apps = await db.query.githubApps.findMany({ where: eq(githubApps.userId, userId) });
  const installs = apps.length
    ? await db.query.githubAppInstallations.findMany({
        where: inArray(githubAppInstallations.githubAppId, apps.map((a: App) => a.id)),
      })
    : [];
  return {
    sshKeys: shared.filter((k) => k !== null),
    githubApps: apps.map((a: App) => ({
      ...a,
      clientSecret: decrypt(a.clientSecret, key),
      privateKey: decrypt(a.privateKey, key),
      webhookSecret: a.webhookSecret ? decrypt(a.webhookSecret, key) : null,
      installations: installs.filter((i: Installation) => i.githubAppId === a.id),
    })),
  };
}

/** Machine side: make the local copies match the bundle. */
export async function applyBundle(master: PairedMaster, bundle: CredentialBundle): Promise<void> {
  const userId = master.ownerUserId;
  const prefix = `${master.id}:`;
  const key = getEncryptionKey();

  const keepKeys = new Set<string>();
  for (const k of bundle.sshKeys) {
    const id = prefix + k.id;
    keepKeys.add(id);
    const privateKeyPath = await workspaceService.writeSharedSSHKey(userId, id, k.privateKey);
    const row = { name: k.name, publicKey: k.publicKey, privateKeyPath };
    await db.insert(sshKeys).values({ id, userId, ...row, createdAt: new Date() })
      .onConflictDoUpdate({ target: sshKeys.id, set: row });
  }
  for (const k of await db.query.sshKeys.findMany({ where: like(sshKeys.id, `${prefix}%`) })) {
    if (keepKeys.has(k.id)) continue;
    await db.update(projects).set({ sshKeyId: null }).where(eq(projects.sshKeyId, k.id));
    await db.delete(sshKeys).where(eq(sshKeys.id, k.id));
    await rm(k.privateKeyPath, { force: true });
  }

  const keepApps = new Set<string>();
  const keepInstalls = new Set<string>();
  for (const { installations, id: remoteId, ...a } of bundle.githubApps) {
    const id = prefix + remoteId;
    keepApps.add(id);
    const row = {
      ...a,
      userId,
      isDefault: false,
      clientSecret: encrypt(a.clientSecret, key),
      privateKey: encrypt(a.privateKey, key),
      webhookSecret: a.webhookSecret ? encrypt(a.webhookSecret, key) : null,
      createdAt: new Date(a.createdAt),
      updatedAt: new Date(a.updatedAt),
    };
    await db.insert(githubApps).values({ id, ...row }).onConflictDoUpdate({ target: githubApps.id, set: row });
    for (const { id: remoteInstallId, ...i } of installations) {
      const installId = prefix + remoteInstallId;
      keepInstalls.add(installId);
      const irow = { ...i, githubAppId: id, createdAt: new Date(i.createdAt) };
      await db.insert(githubAppInstallations).values({ id: installId, ...irow })
        .onConflictDoUpdate({ target: githubAppInstallations.id, set: irow });
    }
  }
  for (const i of await db.query.githubAppInstallations.findMany({ where: like(githubAppInstallations.id, `${prefix}%`) })) {
    if (!keepInstalls.has(i.id)) await db.delete(githubAppInstallations).where(eq(githubAppInstallations.id, i.id));
  }
  for (const a of await db.query.githubApps.findMany({ where: like(githubApps.id, `${prefix}%`) })) {
    if (!keepApps.has(a.id)) await db.delete(githubApps).where(eq(githubApps.id, a.id));
  }
}
