import { test, expect } from 'bun:test';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// One throwaway SQLite database plays both sides: the master's rows and the
// machine's copies (the copies carry the paired-master prefix).
const home = mkdtempSync(join(tmpdir(), 'ra-creds-'));
process.env.RA_MODE = 'local';
process.env.RA_HOME = home;
process.env.RA_JWT_SECRET = 'test-secret';
await import('../../db/migrate');
const { db, user, sshKeys, githubApps, githubAppInstallations } = await import('../../db');
const { encrypt, getEncryptionKey } = await import('../github-app/crypto');
const { workspaceService } = await import('../workspace');
const { credentialBundle, sealBundle, openBundle, applyBundle } = await import('./credentials');

test('the master shares its keys and apps sealed; the machine copies and later drops them', async () => {
  const key = getEncryptionKey();
  await db.insert(user).values({ id: 'u1', name: 'U', email: 'u@x', emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
  const keyId = await workspaceService.storeSSHKey('u1', '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n', 'ssh-ed25519 AAA');
  await db.insert(githubApps).values({
    id: 'app1', userId: 'u1', appId: 7, appSlug: 's', name: 'App', clientId: 'c',
    clientSecret: encrypt('csecret', key), privateKey: encrypt('PEM', key), htmlUrl: 'h',
    createdAt: new Date(), updatedAt: new Date(),
  });
  await db.insert(githubAppInstallations).values({
    id: 'inst1', githubAppId: 'app1', installationId: 99, accountLogin: 'mofactor', accountType: 'Organization', createdAt: new Date(),
  });

  const box = sealBundle(await credentialBundle('u1'), 'machine-token');
  expect(box).not.toContain('PEM');
  expect(() => openBundle(box, 'other-token')).toThrow();

  const master = { id: 'pm', ownerUserId: 'u1', name: 'r01' } as never;
  await applyBundle(master, openBundle(box, 'machine-token'));
  await applyBundle(master, openBundle(box, 'machine-token')); // a second pull changes nothing

  const copy = await db.query.sshKeys.findFirst({ where: (k, { eq }) => eq(k.id, `pm:${keyId}`) });
  expect(readFileSync(copy!.privateKeyPath, 'utf8')).toContain('abc');
  const app = await db.query.githubApps.findFirst({ where: (a, { eq }) => eq(a.id, 'pm:app1') });
  expect(app!.privateKey).not.toBe('PEM'); // encrypted again at rest
  const inst = await db.query.githubAppInstallations.findFirst({ where: (i, { eq }) => eq(i.id, 'pm:inst1') });
  expect(inst!.githubAppId).toBe('pm:app1');
  expect(inst!.installationId).toBe(99);

  // The master removes everything: the next pull removes the copies.
  await applyBundle(master, { sshKeys: [], githubApps: [] });
  expect(existsSync(copy!.privateKeyPath)).toBe(false);
  expect(await db.query.githubApps.findFirst({ where: (a, { eq }) => eq(a.id, 'pm:app1') })).toBeUndefined();
  expect((await db.select().from(sshKeys)).map((k) => k.id)).toEqual([keyId]);
});
