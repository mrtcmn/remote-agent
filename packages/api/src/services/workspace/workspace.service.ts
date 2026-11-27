import { mkdir, writeFile, readFile, readdir, rm, chmod, copyFile, cp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { $ } from 'bun';
import { nanoid } from 'nanoid';
import { eq } from 'drizzle-orm';
import { db, sshKeys, projects } from '../../db';

/** True only for paths strictly under the workspaces root — in-place project folders are not. */
export function isInsideWorkspaces(workspacesRoot: string, path: string): boolean {
  return resolve(path).startsWith(resolve(workspacesRoot) + '/');
}

export interface SkillConfig {
  name: string;
  content: string;
}

export interface HookHandler {
  type: 'command';
  command: string;
  timeout?: number;
}

export interface HookMatcher {
  matcher?: string;
  hooks: HookHandler[];
}

export interface HookConfig {
  hooks: Record<string, HookMatcher[]>;
}

export interface PairWorkspaceOptions {
  sshPrivateKey?: string;
  sshPublicKey?: string;
  skills?: SkillConfig[];
  hooks?: HookConfig;
  claudeSettings?: Record<string, unknown>;
}

export class WorkspaceService {
  private workspacesRoot: string;
  private sshKeysRoot: string;
  private configRoot: string;
  private templatesRoot: string;
  private agentHome: string;

  constructor(opts?: { workspacesRoot?: string; sshKeysRoot?: string; configRoot?: string; templatesRoot?: string; agentHome?: string }) {
    this.workspacesRoot = opts?.workspacesRoot || '/app/workspaces';
    this.sshKeysRoot = opts?.sshKeysRoot || '/app/ssh-keys';
    this.configRoot = opts?.configRoot || '/app/config';
    this.templatesRoot = opts?.templatesRoot || '/app/templates';
    this.agentHome = opts?.agentHome || '/home/agent';
  }

  async createUserWorkspace(userId: string): Promise<string> {
    const userPath = join(this.workspacesRoot, userId);
    await mkdir(userPath, { recursive: true });
    await mkdir(join(this.agentHome, '.claude'), { recursive: true });
    return userPath;
  }

  async pairWorkspace(userId: string, opts: PairWorkspaceOptions): Promise<void> {
    const userPath = await this.createUserWorkspace(userId);

    // 1. Store SSH keys
    if (opts.sshPrivateKey) {
      await this.storeSSHKey(userId, opts.sshPrivateKey, opts.sshPublicKey);
    }

    // 2. Deploy global CLAUDE.md + skills from templates
    await this.deployGlobalTemplates(userId);

    // 3. Store custom API-provided skills (on top of template ones)
    if (opts.skills?.length) {
      await this.storeSkills(userId, opts.skills);
    }

    // 4. Store custom hooks (merged with notification hooks)
    await this.storeHooks(userId, undefined, undefined, opts.hooks);

    // 5. Store Claude settings
    if (opts.claudeSettings) {
      await this.storeSettings(userId, opts.claudeSettings);
    }
  }

  private normalizeSSHKey(key: string): string {
    // Remove \r (Windows line endings) and trim whitespace
    let normalized = key.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    // SSH keys must end with a newline
    if (!normalized.endsWith('\n')) {
      normalized += '\n';
    }
    return normalized;
  }

  /** Writes a key file for a key that a master shares; returns its path. */
  async writeSharedSSHKey(userId: string, keyId: string, privateKey: string): Promise<string> {
    const dir = join(this.sshKeysRoot, userId);
    await mkdir(dir, { recursive: true });
    const path = join(dir, `${keyId.replace(/[^\w-]/g, '_')}_id_rsa`);
    await writeFile(path, this.normalizeSSHKey(privateKey), { mode: 0o600 });
    await chmod(path, 0o600);
    return path;
  }

  async storeSSHKey(userId: string, privateKey: string, publicKey?: string): Promise<string> {
    const userKeysDir = join(this.sshKeysRoot, userId);
    await mkdir(userKeysDir, { recursive: true });

    const keyId = nanoid();
    const privateKeyPath = join(userKeysDir, `${keyId}_id_rsa`);
    const publicKeyPath = join(userKeysDir, `${keyId}_id_rsa.pub`);

    const normalizedPrivateKey = this.normalizeSSHKey(privateKey);
    await writeFile(privateKeyPath, normalizedPrivateKey, { mode: 0o600 });
    await chmod(privateKeyPath, 0o600);

    if (publicKey) {
      const normalizedPublicKey = this.normalizeSSHKey(publicKey);
      await writeFile(publicKeyPath, normalizedPublicKey, { mode: 0o644 });
    }

    // Register key with ssh-agent
    await this.registerWithSSHAgent(privateKeyPath);

    // Store in database
    await db.insert(sshKeys).values({
      id: keyId,
      userId,
      name: 'default',
      publicKey: publicKey || '',
      privateKeyPath,
      createdAt: new Date(),
    });

    return keyId;
  }

  private async registerWithSSHAgent(privateKeyPath: string): Promise<void> {
    try {
      // Ensure ssh-agent is running, start one if not
      if (!process.env.SSH_AUTH_SOCK) {
        const agentOutput = await $`ssh-agent -s`.quiet();
        const output = agentOutput.stdout.toString();
        // Parse SSH_AUTH_SOCK and SSH_AGENT_PID from agent output
        const sockMatch = output.match(/SSH_AUTH_SOCK=([^;]+)/);
        const pidMatch = output.match(/SSH_AGENT_PID=(\d+)/);
        if (sockMatch) process.env.SSH_AUTH_SOCK = sockMatch[1];
        if (pidMatch) process.env.SSH_AGENT_PID = pidMatch[1];
      }

      // Add the key to the agent
      await $`ssh-add ${privateKeyPath}`.quiet();
    } catch (err) {
      console.warn(`Failed to register SSH key with agent: ${err}`);
    }
  }

  async getSSHKeyPath(userId: string, keyId?: string): Promise<string | null> {
    const key = await db.query.sshKeys.findFirst({
      where: keyId
        ? eq(sshKeys.id, keyId)
        : eq(sshKeys.userId, userId),
    });

    return key?.privateKeyPath || null;
  }

  async storeSkills(userId: string, skills: SkillConfig[]): Promise<void> {
    const skillsDir = join(this.agentHome, '.claude', 'skills');
    await mkdir(skillsDir, { recursive: true });

    for (const skill of skills) {
      const skillPath = join(skillsDir, `${skill.name}.md`);
      await writeFile(skillPath, skill.content);
    }
  }

  async deployGlobalTemplates(userId: string): Promise<void> {
    const claudeTemplateDir = join(this.templatesRoot, 'claude');
    const claudeDir = join(this.agentHome, '.claude');

    // Deploy CLAUDE.md to agent home root
    try {
      await copyFile(join(claudeTemplateDir, 'CLAUDE.md'), join(this.agentHome, 'CLAUDE.md'));
    } catch {
      // CLAUDE.md template not found, skip
    }

    // Deploy skills to ~/.claude/skills/
    try {
      const skillsSource = join(claudeTemplateDir, 'skills');
      const skillsDest = join(claudeDir, 'skills');
      await readdir(skillsSource);
      await cp(skillsSource, skillsDest, { recursive: true, force: true });
    } catch {
      // Skills directory not found, skip
    }
  }

  async storeHooks(userId: string, sessionId?: string, terminalId?: string, customHooks?: HookConfig): Promise<void> {
    const settingsPath = join(this.agentHome, '.claude', 'settings.json');

    // Build hook commands that read from stdin and pass actual data from Claude CLI.
    // Use $REMOTE_AGENT_SESSION_ID and $REMOTE_AGENT_TERMINAL_ID env vars (set per-terminal
    // in terminals.routes.ts) so hooks always report the correct session, even when
    // multiple Claude instances share the same settings.json.
    // Default to the port the API actually listens on (13590 local, 5100 remote),
    // not a hardcoded 5100 — otherwise dev hooks POST to a dead port and silently drop.
    // The shell resolves $REMOTE_AGENT_API per terminal: this settings.json is shared
    // by the installed app and dev, so a baked-in URL sends one's hooks to the other.
    const baseUrl = `${process.env.RA_API_URL || `\${REMOTE_AGENT_API:-http://localhost:${getDefaultPort()}}`}/internal/hooks`;

    // Guard: skip hooks when spawned by the classifier (prevents infinite loop)
    // printf, not echo: macOS /bin/sh's echo expands the \n escapes inside the JSON
    // into raw newlines, jq rejects it, and the hook silently posts an empty body.
    const guard = '[ "$REMOTE_AGENT_CLASSIFIER" = "1" ] && exit 0;';

    const attentionCommand = `${guard} INPUT=$(cat); printf '%s' "$INPUT" | jq -c '. + {"sessionId": env.REMOTE_AGENT_SESSION_ID, "terminalId": env.REMOTE_AGENT_TERMINAL_ID}' | curl -s -X POST "${baseUrl}/attention" -H "Content-Type: application/json" -d @- &`;

    const completeCommand = `${guard} INPUT=$(cat); printf '%s' "$INPUT" | jq -c '. + {"sessionId": env.REMOTE_AGENT_SESSION_ID, "terminalId": env.REMOTE_AGENT_TERMINAL_ID}' | curl -s -X POST "${baseUrl}/complete" -H "Content-Type: application/json" -d @- &`;

    // Fired on UserPromptSubmit + PreToolUse → the agent is working again, so the
    // terminal flips to in-progress and any pending needs-you notification clears.
    const activeCommand = `${guard} INPUT=$(cat); printf '%s' "$INPUT" | jq -c '. + {"sessionId": env.REMOTE_AGENT_SESSION_ID, "terminalId": env.REMOTE_AGENT_TERMINAL_ID}' | curl -s -X POST "${baseUrl}/active" -H "Content-Type: application/json" -d @- &`;

    const defaultHooks: HookConfig = {
      hooks: {
        Notification: [{
          matcher: 'idle_prompt|permission_prompt',
          hooks: [{
            type: 'command',
            command: attentionCommand,
          }],
        }],
        UserPromptSubmit: [{
          hooks: [{
            type: 'command',
            command: activeCommand,
          }],
        }],
        PreToolUse: [{
          hooks: [{
            type: 'command',
            command: activeCommand,
          }],
        }],
        Stop: [{
          hooks: [{
            type: 'command',
            command: completeCommand,
          }],
        }],
        PostToolUse: [{
          matcher: 'mcp__agent-browser__screenshot',
          hooks: [{
            type: 'command',
            command: `${guard} INPUT=$(cat); printf '%s' "$INPUT" | jq -c '{sessionId: env.REMOTE_AGENT_SESSION_ID, terminalId: env.REMOTE_AGENT_TERMINAL_ID, tool_name: .tool_name, tool_input: (.tool_input | tostring), tool_result: (if .tool_result.content then (.tool_result.content | if type == "array" then (map(select(.type == "text")) | .[0].text // "") else tostring end) else (.tool_result | tostring) end)}' | curl -s -X POST "${baseUrl}/artifact" -H "Content-Type: application/json" -d @- &`,
          }],
        }],
      },
    };

    // Merge custom hooks
    const mergedHooks = this.mergeHooks(defaultHooks, customHooks);

    // Read existing settings if any
    let existingSettings: Record<string, unknown> = {};
    try {
      const content = await readFile(settingsPath, 'utf-8');
      existingSettings = JSON.parse(content);
    } catch {
      // File doesn't exist or invalid JSON, start fresh
    }

    // Merge hooks into settings
    const finalSettings = {
      ...existingSettings,
      hooks: mergedHooks.hooks,
    };

    await writeFile(settingsPath, JSON.stringify(finalSettings, null, 2));
  }

  async storeSettings(userId: string, settings: Record<string, unknown>): Promise<void> {
    const settingsPath = join(this.agentHome, '.claude', 'settings.json');

    // Read existing settings if any
    let existingSettings: Record<string, unknown> = {};
    try {
      const content = await readFile(settingsPath, 'utf-8');
      existingSettings = JSON.parse(content);
    } catch {
      // File doesn't exist or invalid JSON, start fresh
    }

    // Merge new settings (preserving hooks)
    const finalSettings = {
      ...existingSettings,
      ...settings,
    };

    await writeFile(settingsPath, JSON.stringify(finalSettings, null, 2));
  }

  async getProjectPath(userId: string, projectId: string): Promise<string | null> {
    const project = await db.query.projects.findFirst({
      where: eq(projects.id, projectId),
    });

    if (!project || project.userId !== userId) {
      return null;
    }

    return project.localPath;
  }

  async deleteProject(userId: string, projectId: string): Promise<void> {
    const project = await db.query.projects.findFirst({
      where: eq(projects.id, projectId),
    });

    if (!project || project.userId !== userId) {
      throw new Error('Project not found');
    }

    // Delete project files — but never touch in-place local folders, which live
    // outside the workspaces root and belong to the user.
    if (isInsideWorkspaces(this.workspacesRoot, project.localPath)) {
      await rm(project.localPath, { recursive: true, force: true });
    }

    // Delete from database
    await db.delete(projects).where(eq(projects.id, projectId));
  }

  async listUserProjects(userId: string) {
    return db.query.projects.findMany({
      where: eq(projects.userId, userId),
    });
  }

  private mergeHooks(base: HookConfig, custom?: HookConfig): HookConfig {
    if (!custom) return base;

    const merged: HookConfig = { hooks: {} };

    // Copy base hooks
    for (const [event, matchers] of Object.entries(base.hooks)) {
      merged.hooks[event] = [...matchers];
    }

    // Merge custom hooks
    for (const [event, matchers] of Object.entries(custom.hooks)) {
      if (merged.hooks[event]) {
        merged.hooks[event] = [...merged.hooks[event], ...matchers];
      } else {
        merged.hooks[event] = matchers;
      }
    }

    return merged;
  }
}

import { getWorkspacesRoot, getSSHKeysRoot, getConfigRoot, getTemplatesRoot, getAgentHome, getDefaultPort } from '../../config/paths';

// Singleton instance
export const workspaceService = new WorkspaceService({
  workspacesRoot: getWorkspacesRoot(),
  sshKeysRoot: getSSHKeysRoot(),
  configRoot: getConfigRoot(),
  templatesRoot: getTemplatesRoot(),
  agentHome: getAgentHome(),
});
