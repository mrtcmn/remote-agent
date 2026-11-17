import { getApiBase } from './api-config';
import { getActiveMachineId, shouldProxyEndpoint } from './active-machine';

function getApiBaseUrl(): string {
  const base = getApiBase();
  return base ? `${base}/api` : '/api';
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(status: number, data: Record<string, unknown>) {
    super(typeof data.error === 'string' ? data.error : 'Request failed');
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

async function request<T>(
  endpoint: string,
  options: RequestInit & { machineId?: string } = {}
): Promise<T> {
  const { machineId: machineIdOverride, ...init } = options;
  const url = `${getApiBaseUrl()}${endpoint}`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {}),
  };

  // An explicit machineId targets that machine for this single call (used by
  // session-scoped actions and the New Session / Projects pickers); otherwise
  // fall back to the globally-active machine.
  const activeId = machineIdOverride ?? getActiveMachineId();
  if (activeId && activeId !== 'self' && shouldProxyEndpoint(endpoint)) {
    headers['X-Machine-Id'] = activeId;
  }

  const response = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({ error: 'Request failed' }));
    throw new ApiError(response.status, data);
  }

  return response.json();
}

export const api = {
  // Auth
  getMe: () => request<{ user: User | null }>('/auth/me'),
  setPin: (data: { pin: string; password: string }) => request('/auth/pin/set', { method: 'POST', body: JSON.stringify(data) }),
  changePassword: (data: { currentPassword: string; newPassword: string; revokeOtherSessions?: boolean }) =>
    request('/auth/change-password', { method: 'POST', body: JSON.stringify(data) }),
  verifyPin: (pin: string) => request<{ valid: boolean }>('/auth/pin/verify', { method: 'POST', body: JSON.stringify({ pin }) }),

  // Sessions (container for terminals)
  getSessions: () => request<Session[]>('/sessions'),
  getSession: (id: string, machineId?: string) => request<Session>(`/sessions/${id}`, { machineId }),
  createSession: (projectId?: string, worktreeId?: string, machineId?: string) =>
    request<Session>('/sessions', { method: 'POST', body: JSON.stringify({ projectId, worktreeId }), machineId }),
  // Sent to the machine that owns the session. `to` is a machine id, 'self', or 'caller' (the machine serving this UI).
  handoffSession: (sessionId: string, data: { to: string; note?: string; closeSource?: boolean }, machineId?: string) =>
    request<{ sessionId: string; machineId: string; branch: string }>(`/sessions/${sessionId}/handoff`, { method: 'POST', body: JSON.stringify(data), machineId }),
  terminateSession: (id: string) => request(`/sessions/${id}`, { method: 'DELETE' }),
  getSessionGitStatus: (sessionId: string, projectId?: string, recent?: boolean) => {
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    if (recent) params.set('recent', '1');
    const query = params.toString();
    return request<GitStatus>(`/sessions/${sessionId}/git/status${query ? `?${query}` : ''}`);
  },
  getSessionGitDiff: (sessionId: string, cached = false, projectId?: string) => {
    const params = new URLSearchParams();
    if (cached) params.set('cached', 'true');
    if (projectId) params.set('projectId', projectId);
    const query = params.toString();
    return request<{ diff: string }>(`/sessions/${sessionId}/git/diff${query ? `?${query}` : ''}`);
  },
  getSessionFileDiff: (sessionId: string, file: string, projectId?: string, from?: string) => {
    const params = new URLSearchParams({ file });
    if (from) params.set('from', from);
    if (projectId) params.set('projectId', projectId);
    return request<{ diff: string; file: string }>(`/sessions/${sessionId}/git/file-diff?${params.toString()}`);
  },
  // Whole old (HEAD) and new (working tree) files, for the editable diff.
  getSessionFileDiffContents: (sessionId: string, file: string, projectId?: string, from?: string) => {
    const params = new URLSearchParams({ file, contents: '1' });
    if (from) params.set('from', from);
    if (projectId) params.set('projectId', projectId);
    return request<{ diff: string; file: string; oldContent: string; newContent: string | null }>(
      `/sessions/${sessionId}/git/file-diff?${params.toString()}`
    );
  },
  saveSessionGitFile: (sessionId: string, file: string, content: string, projectId?: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/git/file`, {
      method: 'PUT',
      body: JSON.stringify({ file, content, projectId }),
    }),

  // Git operations (session-level)
  gitStage: (sessionId: string, files: string[], projectId?: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/git/stage`, {
      method: 'POST',
      body: JSON.stringify({ files, projectId }),
    }),
  gitUnstage: (sessionId: string, files: string[], projectId?: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/git/unstage`, {
      method: 'POST',
      body: JSON.stringify({ files, projectId }),
    }),
  gitCommit: (sessionId: string, message: string, projectId?: string) =>
    request<{ success: boolean; hash: string }>(`/sessions/${sessionId}/git/commit`, {
      method: 'POST',
      body: JSON.stringify({ message, projectId }),
    }),
  gitCheckout: (sessionId: string, branch: string, create?: boolean, projectId?: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/git/checkout`, {
      method: 'POST',
      body: JSON.stringify({ branch, create, projectId }),
    }),
  gitSessionPull: (sessionId: string, projectId?: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/git/pull`, {
      method: 'POST',
      body: JSON.stringify({ projectId }),
    }),
  gitSessionPush: (sessionId: string, projectId?: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/git/push`, {
      method: 'POST',
      body: JSON.stringify({ projectId }),
    }),
  gitSessionFetch: (sessionId: string, projectId?: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/git/fetch`, {
      method: 'POST',
      body: JSON.stringify({ projectId }),
    }),
  getSessionGitLog: (sessionId: string, limit?: number, projectId?: string) => {
    const params = new URLSearchParams();
    if (limit !== undefined) params.set('limit', String(limit));
    if (projectId) params.set('projectId', projectId);
    const query = params.toString();
    return request<{ commits: GitLogEntry[] }>(`/sessions/${sessionId}/git/log${query ? `?${query}` : ''}`);
  },
  getSessionGitBranches: (sessionId: string, projectId?: string) => {
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    const query = params.toString();
    return request<GitBranches>(`/sessions/${sessionId}/git/branches${query ? `?${query}` : ''}`);
  },

  // Files
  getSessionFiles: (sessionId: string, path = '.') =>
    request<DirectoryListing>(`/sessions/${sessionId}/files?path=${encodeURIComponent(path)}`),
  getSessionFileContent: (sessionId: string, path: string) =>
    request<FileContent>(`/sessions/${sessionId}/files/content?path=${encodeURIComponent(path)}`),
  saveSessionFileContent: (sessionId: string, path: string, content: string) =>
    request<{ success: boolean; size: number }>(`/sessions/${sessionId}/files/content`, {
      method: 'PUT',
      body: JSON.stringify({ path, content }),
    }),
  uploadFiles: async (sessionId: string, files: File[], directory = '.') => {
    const formData = new FormData();
    files.forEach(f => formData.append('files', f));
    formData.append('directory', directory);

    const response = await fetch(`${getApiBaseUrl()}/sessions/${sessionId}/files/upload`, {
      method: 'POST',
      body: formData,
      credentials: 'include',
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Upload failed' }));
      throw new Error(error.error || 'Upload failed');
    }
    return response.json() as Promise<{ success: boolean; uploaded: string[] }>;
  },
  deleteFile: (sessionId: string, path: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/files`, {
      method: 'DELETE',
      body: JSON.stringify({ path }),
    }),
  copyFile: (sessionId: string, source: string, destination: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/files/copy`, {
      method: 'POST',
      body: JSON.stringify({ source, destination }),
    }),
  moveFile: (sessionId: string, source: string, destination: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/files/move`, {
      method: 'POST',
      body: JSON.stringify({ source, destination }),
    }),

  // Projects
  getProjects: (machineId?: string) => request<Project[]>('/projects', { machineId }),
  getProject: (id: string) => request<Project>(`/projects/${id}`),
  browseFolders: (path?: string) =>
    request<FolderListing>(`/projects/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  createProject: (data: CreateProjectInput) => request<Project>('/projects', { method: 'POST', body: JSON.stringify(data) }),
  deleteProject: (id: string, pin: string) =>
    request(`/projects/${id}`, { method: 'DELETE', headers: { 'X-Pin': pin } }),
  getProjectEnv: (projectId: string) =>
    request<{ env: Record<string, string> }>(`/projects/${projectId}/env`),
  updateProjectEnv: (projectId: string, env: Record<string, string>) =>
    request<{ success: boolean }>(`/projects/${projectId}/env`, {
      method: 'PUT',
      body: JSON.stringify({ env }),
    }),
  gitFetch: (projectId: string) => request(`/projects/${projectId}/fetch`, { method: 'POST' }),
  gitPull: (projectId: string, branch?: string) =>
    request(`/projects/${projectId}/pull`, { method: 'POST', body: JSON.stringify({ branch }) }),
  gitPush: (projectId: string, branch?: string) =>
    request(`/projects/${projectId}/push`, { method: 'POST', body: JSON.stringify({ branch }) }),

  // Notifications
  registerFCM: (token: string, deviceName?: string) =>
    request('/notifications/fcm/register', { method: 'POST', body: JSON.stringify({ token, deviceName }) }),
  getDevices: () => request<Device[]>('/notifications/devices'),
  getPreferences: () => request<NotificationPrefs>('/notifications/preferences'),
  updatePreferences: (prefs: Partial<NotificationPrefs>) =>
    request('/notifications/preferences', { method: 'PUT', body: JSON.stringify(prefs) }),
  testNotification: () => request<{ success: boolean }>('/notifications/test', { method: 'POST' }),
  getNotifications: (params?: { status?: string; sessionId?: string; limit?: number; offset?: number }) => {
    const searchParams = new URLSearchParams();
    if (params?.status) searchParams.set('status', params.status);
    if (params?.sessionId) searchParams.set('sessionId', params.sessionId);
    if (params?.limit) searchParams.set('limit', String(params.limit));
    if (params?.offset) searchParams.set('offset', String(params.offset));
    const query = searchParams.toString();
    return request<{ notifications: NotificationRecord[] }>(`/notifications${query ? `?${query}` : ''}`);
  },
  // Notifications merged across this machine + every paired machine.
  getAggregatedNotifications: (params?: { status?: string; limit?: number }) => {
    const searchParams = new URLSearchParams();
    if (params?.status) searchParams.set('status', params.status);
    if (params?.limit) searchParams.set('limit', String(params.limit));
    const query = searchParams.toString();
    return request<AggregatedNotifications>(`/notifications/aggregate${query ? `?${query}` : ''}`);
  },
  getUnreadCount: () => request<{ count: number }>('/notifications/unread-count'),
  // machineId targets the machine that owns the notification (notifications live
  // on the machine that created them); omit / 'self' for the local machine.
  markNotificationRead: (id: string, machineId?: string) =>
    request(`/notifications/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'read' }),
      machineId,
    }),
  markNotificationsRead: (ids: string[], machineId?: string) =>
    request('/notifications/mark-read', {
      method: 'POST',
      body: JSON.stringify({ ids }),
      machineId,
    }),
  dismissNotifications: (params: { sessionId?: string; terminalId?: string }) =>
    request('/notifications/dismiss', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  // answers = one selected option value per question, in question order (for
  // multi-question AskUserQuestion prompts); the server replays keystrokes.
  respondToNotification: (id: string, action: string, text?: string, machineId?: string, answers?: string[]) =>
    request<{ success: boolean }>(`/notifications/${id}/respond`, {
      method: 'POST',
      body: JSON.stringify({ action, ...(text ? { text } : {}), ...(answers && answers.length ? { answers } : {}) }),
      machineId,
    }),

  // Presence
  sendHeartbeat: (terminalId?: string, machineId?: string) =>
    request('/presence/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ terminalId }),
      machineId,
    }),

  // Split views — always on this machine (see LOCAL_ONLY_PREFIXES)
  listViews: () => request<{ views: ViewSummary[] }>('/views'),
  getView: (id: string) => request<ViewDetail>(`/views/${id}`),
  createView: (data: { name?: string; layout?: unknown; panels: ViewPanelInput[] }) =>
    request<ViewDetail>('/views', { method: 'POST', body: JSON.stringify(data) }),
  updateView: (id: string, data: { name?: string; layout?: unknown; position?: number }) =>
    request<{ ok: true }>(`/views/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteView: (id: string) => request<{ ok: true }>(`/views/${id}`, { method: 'DELETE' }),
  addViewPanel: (id: string, panel: ViewPanelInput) =>
    request<ViewPanel>(`/views/${id}/panels`, { method: 'POST', body: JSON.stringify(panel) }),
  setViewPanelTerminal: (id: string, panelId: string, terminalId: string) =>
    request<{ ok: true }>(`/views/${id}/panels/${panelId}`, { method: 'PATCH', body: JSON.stringify({ terminalId }) }),
  removeViewPanel: (id: string, panelId: string) =>
    request<{ ok: true }>(`/views/${id}/panels/${panelId}`, { method: 'DELETE' }),

  // Version
  getVersion: (force = false) =>
    request<VersionInfo>(`/version${force ? '?force=true' : ''}`),

  // Workspace
  pairWorkspace: (data: PairWorkspaceInput) =>
    request('/workspace/pair', { method: 'POST', body: JSON.stringify(data) }),
  getSSHKeys: () => request<SSHKey[]>('/workspace/ssh-keys'),
  addSSHKey: (data: { name?: string; privateKey: string; publicKey?: string }) =>
    request('/workspace/ssh-keys', { method: 'POST', body: JSON.stringify(data) }),
  deleteSSHKey: (id: string, pin: string) =>
    request(`/workspace/ssh-keys/${id}`, { method: 'DELETE', headers: { 'X-Pin': pin } }),

  // Terminals
  getSessionTerminals: (sessionId: string, machineId?: string) =>
    request<TerminalInfo[]>(`/terminals/session/${sessionId}`, { machineId }),
  getTerminal: (id: string) =>
    request<TerminalInfo>(`/terminals/${id}`),
  createTerminal: (data: CreateTerminalInput, machineId?: string) =>
    request<TerminalInfo>('/terminals', { method: 'POST', body: JSON.stringify(data), machineId }),
  // Plain-text tail of a terminal's output, for readers that don't want an xterm.
  getTerminalOutput: (id: string, lines = 200) =>
    request<{ output: string; truncated: boolean }>(`/terminals/${id}/output?lines=${lines}`),
  sendTerminalInput: (id: string, data: string) =>
    request<{ success: boolean }>(`/terminals/${id}/input`, { method: 'POST', body: JSON.stringify({ data }) }),
  resizeTerminal: (id: string, cols: number, rows: number) =>
    request(`/terminals/${id}/resize`, { method: 'POST', body: JSON.stringify({ cols, rows }) }),
  closeTerminal: (id: string) =>
    request(`/terminals/${id}`, { method: 'DELETE' }),
  removeExitedTerminals: (sessionId: string) =>
    request<{ success: boolean; removed: number }>(`/terminals/session/${sessionId}/exited`, { method: 'DELETE' }),

  // Review Comments
  getReviewComments: (sessionId: string, status?: ReviewCommentStatus, batchId?: string) => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (batchId) params.set('batchId', batchId);
    const query = params.toString();
    return request<ReviewComment[]>(`/sessions/${sessionId}/review-comments${query ? '?' + query : ''}`);
  },
  createReviewComment: (sessionId: string, data: CreateReviewCommentInput) =>
    request<ReviewComment>(`/sessions/${sessionId}/review-comments`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateReviewComment: (sessionId: string, id: string, comment: string) =>
    request<ReviewComment>(`/sessions/${sessionId}/review-comments/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ comment }),
    }),
  deleteReviewComment: (sessionId: string, id: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/review-comments/${id}`, {
      method: 'DELETE',
    }),
  proceedReviewComments: (sessionId: string) =>
    request<ProceedResponse>(`/sessions/${sessionId}/review-comments/proceed`, {
      method: 'POST',
    }),
  getReviewBatches: (sessionId: string) =>
    request<ReviewBatch[]>(`/sessions/${sessionId}/review-comments/batches`),
  resolveReviewBatch: (sessionId: string, batchId: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/review-comments/batches/${batchId}/resolve`, {
      method: 'POST',
    }),
  rerunReviewBatch: (sessionId: string, batchId: string) =>
    request<{ success: boolean; count: number }>(`/sessions/${sessionId}/review-comments/batches/${batchId}/rerun`, {
      method: 'POST',
    }),

  // ─── Kanban ──────────────────────────────────────────────────────────────

  // Board
  getKanbanBoard: (projectId?: string) => {
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    const query = params.toString();
    return request<KanbanBoardData>(`/kanban/board${query ? `?${query}` : ''}`);
  },
  getKanbanStatuses: () => request<{ id: string; title: string }[]>('/kanban/statuses'),
  getActiveProject: () => request<ActiveProject>('/kanban/active-project'),

  // Tasks
  getKanbanTasks: (filters?: TaskFiltersInput) => {
    const params = new URLSearchParams();
    if (filters) {
      Object.entries(filters).forEach(([key, value]) => {
        if (value !== undefined) params.set(key, value);
      });
    }
    const query = params.toString();
    return request<KanbanTask[]>(`/kanban/tasks${query ? `?${query}` : ''}`);
  },
  getKanbanTask: (id: string) => request<KanbanTask>(`/kanban/tasks/${id}`),
  createKanbanTask: (data: CreateTaskInput) =>
    request<KanbanTask>('/kanban/tasks', { method: 'POST', body: JSON.stringify(data) }),
  updateKanbanTask: (id: string, data: UpdateTaskInput) =>
    request<KanbanTask>(`/kanban/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  moveKanbanTask: (id: string, status: KanbanStatus, position: number) =>
    request<KanbanTask>(`/kanban/tasks/${id}/move`, {
      method: 'POST',
      body: JSON.stringify({ status, position }),
    }),
  deleteKanbanTask: (id: string) =>
    request<{ success: boolean }>(`/kanban/tasks/${id}`, { method: 'DELETE' }),

  // Agent — the same background agent plans, then executes its own plan
  planKanbanTask: (id: string) =>
    request<KanbanTask>(`/kanban/tasks/${id}/plan`, { method: 'POST' }),
  executeKanbanTask: (id: string) =>
    request<KanbanTask>(`/kanban/tasks/${id}/execute`, { method: 'POST' }),

  // Task loop — review comments back to the agent, and the verify gate
  sendKanbanTaskBack: (id: string, note?: string) =>
    request<KanbanTask>(`/kanban/tasks/${id}/send-back`, { method: 'POST', body: JSON.stringify({ note }) }),
  verifyKanbanTask: (id: string, goal?: string) =>
    request<KanbanTask>(`/kanban/tasks/${id}/verify`, { method: 'POST', body: JSON.stringify({ goal }) }),
  draftKanbanTaskGoal: (id: string) =>
    request<{ drafting: boolean }>(`/kanban/tasks/${id}/draft-goal`, { method: 'POST' }),

  // Checklist
  setTaskChecklist: (id: string, items: ChecklistItem[]) =>
    request<KanbanTask>(`/kanban/tasks/${id}/checklist`, {
      method: 'PUT',
      body: JSON.stringify({ items }),
    }),
  toggleTaskChecklistItem: (id: string, index: number, done: boolean) =>
    request<KanbanTask>(`/kanban/tasks/${id}/checklist/toggle`, {
      method: 'POST',
      body: JSON.stringify({ index, done }),
    }),

  // Dependencies
  addTaskDependency: (taskId: string, dependsOnTaskId: string) =>
    request<TaskDependency>(`/kanban/tasks/${taskId}/dependencies`, {
      method: 'POST',
      body: JSON.stringify({ dependsOnTaskId }),
    }),
  removeTaskDependency: (id: string) =>
    request<{ success: boolean }>(`/kanban/dependencies/${id}`, { method: 'DELETE' }),

  // Comments
  getTaskComments: (taskId: string) => request<TaskComment[]>(`/kanban/tasks/${taskId}/comments`),
  addTaskComment: (taskId: string, content: string, parentCommentId?: string) =>
    request<TaskComment>(`/kanban/tasks/${taskId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ content, parentCommentId }),
    }),
  resolveTaskComment: (commentId: string) =>
    request<TaskComment>(`/kanban/comments/${commentId}/resolve`, { method: 'POST' }),
  rejectTaskComment: (commentId: string) =>
    request<TaskComment>(`/kanban/comments/${commentId}/reject`, { method: 'POST' }),
  reopenTaskComment: (commentId: string) =>
    request<TaskComment>(`/kanban/comments/${commentId}/reopen`, { method: 'POST' }),
  deleteTaskComment: (commentId: string) =>
    request<{ success: boolean }>(`/kanban/comments/${commentId}`, { method: 'DELETE' }),

  // Attachments
  uploadTaskAttachment: async (taskId: string, file: File, commentId?: string) => {
    const formData = new FormData();
    formData.append('file', file);
    if (commentId) formData.append('commentId', commentId);

    const response = await fetch(`${getApiBaseUrl()}/kanban/tasks/${taskId}/attachments`, {
      method: 'POST',
      body: formData,
      credentials: 'include',
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Upload failed' }));
      throw new Error(error.error || 'Upload failed');
    }
    return response.json() as Promise<TaskAttachment>;
  },
  deleteTaskAttachment: (id: string) =>
    request<{ success: boolean }>(`/kanban/attachments/${id}`, { method: 'DELETE' }),
  getAttachmentUrl: (id: string) => `${getApiBaseUrl()}/kanban/attachments/${id}/file`,

  // Auto-Flows
  getAutoFlows: (projectId?: string) => {
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    const query = params.toString();
    return request<AutoFlow[]>(`/kanban/flows${query ? `?${query}` : ''}`);
  },
  getAutoFlow: (id: string) => request<AutoFlow>(`/kanban/flows/${id}`),
  createAutoFlow: (data: {
    projectId: string;
    name: string;
    description?: string;
    triggerType?: string;
    cronExpression?: string;
    adapterType?: string;
    adapterConfig?: Record<string, any>;
    taskIds?: string[];
  }) => request<AutoFlow>('/kanban/flows', { method: 'POST', body: JSON.stringify(data) }),
  updateAutoFlow: (id: string, data: Record<string, any>) =>
    request<AutoFlow>(`/kanban/flows/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteAutoFlow: (id: string) =>
    request<{ success: boolean }>(`/kanban/flows/${id}`, { method: 'DELETE' }),

  // CLI Adapters
  getCLIAdapters: () => request<CLIAdapterInfo[]>('/kanban/adapters'),

  // Settings
  getMachineName: () => request<{ name: string }>('/settings/machine-name'),
  updateMachineName: (name: string) =>
    request<{ name: string }>('/settings/machine-name', {
      method: 'PUT',
      body: JSON.stringify({ name }),
    }),
  getOrigins: () => request<{ origins: string[] }>('/settings/origins'),
  updateOrigins: (origins: string[]) =>
    request<{ origins: string[] }>('/settings/origins', {
      method: 'PUT',
      body: JSON.stringify({ origins }),
    }),
  getLLMSettings: () =>
    request<LLMSettings>('/settings/llm'),
  updateLLMSettings: (body: LLMSettingsInput) =>
    request<LLMSettings>('/settings/llm', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  getSonioxSettings: () =>
    request<{ hasApiKey: boolean }>('/settings/soniox'),
  updateSonioxSettings: (apiKey: string) =>
    request<{ hasApiKey: boolean }>('/settings/soniox', {
      method: 'PUT',
      body: JSON.stringify({ apiKey }),
    }),

  // ─── Run Configs ──────────────────────────────────────────────────────────

  getRunConfigs: (projectId: string) =>
    request<RunConfig[]>(`/run-configs/project/${projectId}`),
  discoverScripts: (projectId: string) =>
    request<{ scripts: PackageJsonScript[] }>(`/run-configs/project/${projectId}/scripts`),
  createRunConfig: (data: CreateRunConfigInput) =>
    request<RunConfig>('/run-configs', { method: 'POST', body: JSON.stringify(data) }),
  updateRunConfig: (id: string, data: UpdateRunConfigInput) =>
    request<RunConfig>(`/run-configs/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteRunConfig: (id: string) =>
    request<{ success: boolean }>(`/run-configs/${id}`, { method: 'DELETE' }),
  startRunConfig: (id: string, sessionId: string) =>
    request<{ success: boolean; instanceId: string; terminalId: string }>(
      `/run-configs/${id}/start`,
      { method: 'POST', body: JSON.stringify({ sessionId }) },
    ),
  stopRunConfig: (id: string) =>
    request<{ success: boolean }>(`/run-configs/${id}/stop`, { method: 'POST' }),
  restartRunConfig: (id: string, sessionId: string) =>
    request<{ success: boolean; instanceId: string; terminalId: string }>(
      `/run-configs/${id}/restart`,
      { method: 'POST', body: JSON.stringify({ sessionId }) },
    ),

  // ─── Run Flows ─────────────────────────────────────────────────────────────

  listRunFlows: (projectId: string) =>
    request<RunFlow[]>(`/run-flows/project/${projectId}`),
  getRunFlow: (id: string) =>
    request<RunFlowDetail>(`/run-flows/${id}`),
  createRunFlow: (data: { projectId: string; name: string }) =>
    request<RunFlow>('/run-flows', { method: 'POST', body: JSON.stringify(data) }),
  updateRunFlow: (id: string, data: UpdateRunFlowInput) =>
    request<RunFlowDetail>(`/run-flows/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteRunFlow: (id: string) =>
    request<{ success: boolean }>(`/run-flows/${id}`, { method: 'DELETE' }),
  runFlow: (id: string, sessionId: string) =>
    request<{ success: boolean; started: Array<{ nodeId: string; terminalId: string }> }>(
      `/run-flows/${id}/run`,
      { method: 'POST', body: JSON.stringify({ sessionId }) },
    ),
  runFlowFromNode: (id: string, nodeId: string, sessionId: string) =>
    request<{ success: boolean; started: Array<{ nodeId: string; terminalId: string }> }>(
      `/run-flows/${id}/nodes/${nodeId}/run`,
      { method: 'POST', body: JSON.stringify({ sessionId }) },
    ),
  stopFlow: (id: string) =>
    request<{ success: boolean }>(`/run-flows/${id}/stop`, { method: 'POST' }),
  getFlowStatus: (id: string) =>
    request<RunFlowNodeStatus[]>(`/run-flows/${id}/status`),

  // ─── Browser Preview ────────────────────────────────────────────────────────

  startPreview: (url: string, sessionId: string, viewport?: ViewportPreset) =>
    request<{ previewId: string; viewport: ViewportPreset; url: string; status: string; cdpPort: number }>(
      '/preview/start',
      { method: 'POST', body: JSON.stringify({ url, sessionId, viewport }) },
    ),
  stopPreview: (id: string) =>
    request<{ success: boolean }>(`/preview/${id}/stop`, { method: 'POST' }),
  getActivePreviews: () =>
    request<{ previews: BrowserPreview[] }>('/preview/active'),
  // The agent's browser panel (desktop app): a URL per session, drawn as a CEF webview.
  openBrowser: (sessionId: string, url: string) =>
    request<{ url: string; cdpPort: number }>('/preview/open', { method: 'POST', body: JSON.stringify({ sessionId, url }) }),
  /** `viewing`: the session whose panel this desktop shows now, so its machine can reach the panel. */
  getOpenBrowsers: (viewing?: string) =>
    request<{ browsers: { sessionId: string; url: string; at: number; agentUntil?: number; viewer?: 'local' | 'remote' | 'none' }[] }>(
      `/preview/open${viewing ? `?viewing=${encodeURIComponent(viewing)}` : ''}`),
  closeBrowser: (sessionId: string) =>
    request<{ closed: boolean }>(`/preview/open/${sessionId}`, { method: 'DELETE' }),
  /** Whose network the desktop app's panel uses: a machine id, or null for this machine. */
  setPanelNetwork: (machineId: string | null) =>
    request<{ machineId: string | null }>('/preview/network', { method: 'PUT', body: JSON.stringify({ machineId }) }),
  getInspectorUrl: (pageUrl: string) =>
    request<{ url: string }>(`/preview/inspector?url=${encodeURIComponent(pageUrl)}`),

  // ─── Code Editor ──────────────────────────────────────────────────────────

  openEditor: (folder: string, machineId?: string) =>
    // `path` from 1.3.1 on (the /code proxy); `url` from an older machine (its own port).
    request<{ path?: string; url?: string; status: string }>('/editor/open', {
      method: 'POST',
      body: JSON.stringify({ folder }),
      machineId,
    }),
  editorStatus: (machineId?: string) =>
    request<{ status: string; configured: boolean }>('/editor/status', { machineId }),
  editorHeartbeat: () =>
    request<{ status: string }>('/editor/heartbeat', { method: 'POST' }),

  // ─── Sidebar ──────────────────────────────────────────────────────────────

  getSidebarData: () => request<SidebarData>('/sessions/sidebar'),
  // Sessions from THIS machine + every paired machine, grouped per machine.
  getAggregatedSidebar: () => request<AggregatedSidebar>('/sessions/sidebar/aggregate'),
  reorderProjects: (projectIds: string[]) =>
    request<{ success: boolean }>('/projects/reorder', { method: 'PUT', body: JSON.stringify({ projectIds }) }),

  // ─── Worktrees ────────────────────────────────────────────────────────────

  getWorktrees: (projectId: string) =>
    request<Worktree[]>(`/worktrees/project/${projectId}`),
  createWorktree: (data: { projectId: string; branch: string; name: string; createBranch?: boolean }, machineId?: string) =>
    request<{ worktree: Worktree; session: Session }>('/worktrees', { method: 'POST', body: JSON.stringify(data), machineId }),
  deleteWorktree: (id: string) =>
    request<{ success: boolean }>(`/worktrees/${id}`, { method: 'DELETE' }),

  // ─── Multi-Project ────────────────────────────────────────────────────────

  createMultiProject: (data: CreateMultiProjectInput) =>
    request<Project>('/projects/multi', { method: 'POST', body: JSON.stringify(data) }),
  getProjectLinks: (projectId: string) =>
    request<ProjectLink[]>(`/projects/${projectId}/links`),
  addProjectLink: (projectId: string, data: { projectId: string; alias: string }) =>
    request<ProjectLink>(`/projects/${projectId}/links`, { method: 'POST', body: JSON.stringify(data) }),
  removeProjectLink: (projectId: string, linkId: string) =>
    request<{ success: boolean }>(`/projects/${projectId}/links/${linkId}`, { method: 'DELETE' }),

  // ─── Docker ──────────────────────────────────────────────────────────────

  getDockerContainers: () =>
    request<{ containers: DockerContainer[] }>('/docker/containers'),
  startDockerContainer: (id: string) =>
    request<{ success: boolean }>(`/docker/containers/${id}/start`, { method: 'POST' }),
  stopDockerContainer: (id: string) =>
    request<{ success: boolean }>(`/docker/containers/${id}/stop`, { method: 'POST' }),
  restartDockerContainer: (id: string) =>
    request<{ success: boolean }>(`/docker/containers/${id}/restart`, { method: 'POST' }),
  removeDockerContainer: (id: string, force = false) =>
    request<{ success: boolean }>(`/docker/containers/${id}${force ? '?force=true' : ''}`, { method: 'DELETE' }),
  viewContainerLogs: (containerId: string, sessionId: string, machineId?: string) =>
    request<{ success: boolean; terminalId: string }>(`/docker/containers/${containerId}/logs`, {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
      machineId,
    }),
  getDockerAttachments: (sessionId: string) =>
    request<{ attachments: string[] }>(`/docker/attachments?sessionId=${encodeURIComponent(sessionId)}`),
  attachDockerContainer: (sessionId: string, containerName: string) =>
    request<{ success: boolean }>('/docker/attachments', {
      method: 'POST',
      body: JSON.stringify({ sessionId, containerName }),
    }),
  detachDockerContainer: (sessionId: string, containerName: string) =>
    request<{ success: boolean }>('/docker/attachments', {
      method: 'DELETE',
      body: JSON.stringify({ sessionId, containerName }),
    }),
  dockerBuild: (dockerfilePath: string, contextDir: string, tag?: string, sessionId?: string) =>
    request<{ success: boolean; output: string }>('/docker/build', {
      method: 'POST',
      body: JSON.stringify({ dockerfilePath, contextDir, tag, sessionId }),
    }),
  dockerRun: (data: { image: string; name?: string; ports?: string[]; env?: Record<string, string>; sessionId?: string }) =>
    request<{ success: boolean; containerId: string }>('/docker/run', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  dockerComposeUp: (composePath: string, sessionId?: string) =>
    request<{ success: boolean; output: string }>('/docker/compose/up', {
      method: 'POST',
      body: JSON.stringify({ composePath, sessionId }),
    }),
  dockerComposeDown: (composePath: string, sessionId?: string) =>
    request<{ success: boolean; output: string }>('/docker/compose/down', {
      method: 'POST',
      body: JSON.stringify({ composePath, sessionId }),
    }),
  dockerComposePs: (composePath: string) =>
    request<{ containers: DockerContainer[] }>(`/docker/compose/ps?composePath=${encodeURIComponent(composePath)}`),
  detectDockerFiles: (projectId: string) =>
    request<{ files: DockerFile[] }>(`/docker/detect/${projectId}`),
  getDockerStatus: () =>
    request<{ available: boolean }>('/docker/status'),
  getSystemStats: () =>
    request<SystemStats>('/docker/stats'),

  // ─── Skills ──────────────────────────────────────────────────────────────

  getInstalledSkills: () =>
    request<{ skills: InstalledSkill[] }>('/skills'),
  searchSkills: (query: string) =>
    request<{ skills: RegistrySkill[]; source: string }>(`/skills/search?q=${encodeURIComponent(query)}`),
  getTrendingSkills: () =>
    request<{ skills: RegistrySkill[] }>('/skills/trending'),
  installSkill: (repo: string, skillName?: string, useCLI?: boolean) =>
    request<{ success: boolean; installed?: string[]; output?: string }>('/skills/install', {
      method: 'POST',
      body: JSON.stringify({ repo, skillName, useCLI }),
    }),
  uninstallSkill: (name: string) =>
    request<{ success: boolean }>(`/skills/${encodeURIComponent(name)}`, { method: 'DELETE' }),

  // ─── MCP Servers ────────────────────────────────────────────────────────────

  searchMcpServers: (query: string, cursor?: string) => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (cursor) params.set('cursor', cursor);
    return request<{ servers: McpRegistryServer[]; nextCursor?: string }>(`/mcp/search?${params}`);
  },
  getMcpServer: (name: string) =>
    request<{ server: McpRegistryServer }>(`/mcp/servers/${encodeURIComponent(name)}`),
  getInstalledMcpServers: () =>
    request<{ servers: McpInstalledServer[] }>('/mcp/installed'),
  installMcpServer: (server: McpRegistryServer, configName: string, envVars?: Record<string, string>, extraArgs?: string[]) =>
    request<{ success: boolean }>('/mcp/install', {
      method: 'POST',
      body: JSON.stringify({ server, configName, envVars, extraArgs }),
    }),
  addCustomMcpServer: (name: string, command: string, args?: string[], env?: Record<string, string>) =>
    request<{ success: boolean }>('/mcp/custom', {
      method: 'POST',
      body: JSON.stringify({ name, command, args, env }),
    }),
  updateMcpServer: (name: string, config: { command?: string; args?: string[]; env?: Record<string, string> }) =>
    request<{ success: boolean }>(`/mcp/installed/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: JSON.stringify(config),
    }),
  uninstallMcpServer: (name: string) =>
    request<{ success: boolean }>(`/mcp/installed/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  getMcpRawConfig: () =>
    request<{ config: Record<string, McpServerConfig> }>('/mcp/config'),
  setMcpRawConfig: (config: Record<string, McpServerConfig>) =>
    request<{ success: boolean }>('/mcp/config', {
      method: 'PUT',
      body: JSON.stringify({ config }),
    }),

  // ─── GitHub Apps ──────────────────────────────────────────────────────────

  getGitHubApps: () => request<GitHubAppInfo[]>('/github-app'),
  getGitHubApp: (id: string) => request<GitHubAppInfo>(`/github-app/${id}`),
  getGitHubAppManifest: (org?: string) => {
    const params = new URLSearchParams();
    if (org) params.set('org', org);
    const query = params.toString();
    return request<{ manifest: object; actionUrl: string }>(`/github-app/manifest${query ? `?${query}` : ''}`);
  },
  deleteGitHubApp: (id: string, pin?: string) =>
    request<{ success: boolean }>(`/github-app/${id}`, {
      method: 'DELETE',
      headers: pin ? { 'x-pin': pin } : {},
    }),
  setDefaultGitHubApp: (id: string) =>
    request<{ success: boolean }>(`/github-app/${id}/default`, { method: 'PUT' }),
  getGitHubAppInstallations: (appId: string) =>
    request<GitHubAppInstallationInfo[]>(`/github-app/${appId}/installations`),
  syncGitHubAppInstallations: (appId: string) =>
    request<GitHubAppInstallationInfo[]>(`/github-app/${appId}/installations/sync`, { method: 'POST' }),
  getInstallationRepos: (installationId: string) =>
    request<GitHubRepo[]>(`/github-app/installations/${installationId}/repos`),
  getGitHubOAuthStatus: () =>
    request<{ enabled: boolean; legacyOAuth: boolean }>('/github-app/oauth/status'),

  // Presentation
  addPresentationAnnotation: (sessionId: string, slideId: string, text: string) =>
    request<SlideAnnotation>(`/sessions/${sessionId}/presentation/annotations`, {
      method: 'POST',
      body: JSON.stringify({ slideId, text }),
    }),
  deletePresentationAnnotation: (sessionId: string, annotationId: string) =>
    request<{ success: boolean }>(`/sessions/${sessionId}/presentation/annotations/${annotationId}`, {
      method: 'DELETE',
    }),
  getPresentationAnnotations: (sessionId: string, slideId?: string) => {
    const params = new URLSearchParams();
    if (slideId) params.set('slideId', slideId);
    const query = params.toString();
    return request<SlideAnnotation[]>(`/sessions/${sessionId}/presentation/annotations${query ? `?${query}` : ''}`);
  },

  // ── Machines (pairing tokens + paired secondaries) ─────────────────────────
  /** Update state of one machine; omit the id for the machine the UI runs on. */
  getUpdateStatus: (machineId = 'self') => request<UpdateStatus>('/update', { machineId }),
  startUpdate: (machineId = 'self') => request<{ ok: true; target: string }>('/update', { method: 'POST', machineId }),
  getDirectAddress: () => request<DirectAddressInfo>('/settings/direct-address'),
  setDirectAddress: (url: string | null) =>
    request<DirectAddressInfo>('/settings/direct-address', { method: 'PUT', body: JSON.stringify({ url }) }),
  getNetworkMap: () => request<NetworkMapData>('/machines/network'),
  createPairingToken: () =>
    request<{ token: string; expiresAt: string; masterUrl: string }>('/machines/pairing-token', {
      method: 'POST',
    }),
  listMachines: () => request<{ machines: MachineSummary[] }>('/machines'),
  renameMachine: (id: string, name: string) =>
    request<{ ok: true }>(`/machines/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  revokeMachine: (id: string) =>
    request<{ ok: true }>(`/machines/${id}`, { method: 'DELETE' }),

  // ── Paired masters (what this machine talks to) ────────────────────────────
  listPairedMasters: () =>
    request<{ masters: PairedMasterSummary[] }>('/paired-masters'),
  pairMaster: (data: { url: string; token: string; name: string }) =>
    request<{ master: PairedMasterSummary }>('/paired-masters', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  unpairMaster: (id: string) =>
    request<{ ok: true }>(`/paired-masters/${id}`, { method: 'DELETE' }),
  renamePairedMaster: (id: string, name: string) =>
    request<{ ok: true }>(`/paired-masters/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  renamePeer: (masterId: string, peerId: string, name: string) =>
    request<{ ok: true }>(`/paired-masters/${masterId}/peers/${peerId}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  getPairedMasterPeers: (id: string) =>
    request<{ peers: MachineSummary[] }>(`/paired-masters/${id}/peers`),

  // ── SSH session manager ────────────────────────────────────────────────
  getSshHosts: () => request<SshHost[]>('/ssh/hosts'),
  createSshHost: (data: SshHostInput) => request<SshHost>('/ssh/hosts', { method: 'POST', body: JSON.stringify(data) }),
  updateSshHost: (id: string, data: Partial<SshHostInput>) => request<SshHost>(`/ssh/hosts/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteSshHost: (id: string) => request<{ ok: true }>(`/ssh/hosts/${id}`, { method: 'DELETE' }),
  getSshHostLogs: (id: string) => request<SshLogEvent[]>(`/ssh/hosts/${id}/logs`),
  resetSshHostTrust: (id: string) => request<{ ok: true }>(`/ssh/hosts/${id}/trust-reset`, { method: 'POST' }),
  /** Without sessionId the connection gets a session of its own; with it, a tab there. */
  connectSshHost: (id: string, opts?: { sessionId?: string; cols?: number; rows?: number }) =>
    request<{ sessionId: string; terminalId: string }>(`/ssh/hosts/${id}/connect`, { method: 'POST', body: JSON.stringify(opts ?? {}) }),
  stopSshTerminal: (terminalId: string) => request<{ ok: true }>(`/ssh/terminals/${terminalId}/stop`, { method: 'POST' }),
  reconnectSshTerminal: (terminalId: string) =>
    request<{ sessionId: string; terminalId: string }>(`/ssh/terminals/${terminalId}/reconnect`, { method: 'POST' }),
  getSshSessions: () => request<SshActiveSession[]>('/ssh/sessions'),
  getSshGroups: () => request<SshGroup[]>('/ssh/groups'),
  createSshGroup: (data: { name: string; parentId?: string; sortOrder?: number }) => request<SshGroup>('/ssh/groups', { method: 'POST', body: JSON.stringify(data) }),
  deleteSshGroup: (id: string) => request<{ ok: true }>(`/ssh/groups/${id}`, { method: 'DELETE' }),
  getSshCredentials: () => request<SshCredential[]>('/ssh/credentials'),
  createSshCredential: (data: SshCredentialInput) => request<SshCredential>('/ssh/credentials', { method: 'POST', body: JSON.stringify(data) }),
  deleteSshCredential: (id: string) => request<{ ok: true }>(`/ssh/credentials/${id}`, { method: 'DELETE' }),
  generateSshKey: (name: string) => request<SshCredential>('/ssh/credentials/generate', { method: 'POST', body: JSON.stringify({ name }) }),
  getLocalSshKeys: () => request<SshLocalKey[]>('/ssh/credentials/local'),
  importSshKey: (data: { file: string; name?: string; passphrase?: string }) =>
    request<SshCredential>('/ssh/credentials/import', { method: 'POST', body: JSON.stringify(data) }),
};

export interface LLMSettings {
  provider: 'claude-code' | 'openai';
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
}
export interface LLMSettingsInput {
  provider: 'claude-code' | 'openai';
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

// ── SSH types ──────────────────────────────────────────────────────────────
export interface SshHost {
  id: string; label: string; host: string; port: number; username: string;
  authType: 'password' | 'key' | 'agent';
  credentialId: string | null; groupId: string | null; tags: string | null;
  knownHostFp: string | null; color: string | null; createdAt: string;
}
export interface SshHostInput {
  label: string; host: string; port?: number; username: string;
  authType: 'password' | 'key' | 'agent';
  credentialId?: string | null; groupId?: string | null; tags?: string[]; color?: string;
}
export interface SshGroup { id: string; name: string; parentId: string | null; sortOrder: number; }
export interface SshCredential {
  id: string; name: string; type: 'password' | 'key'; createdAt: string;
  /** Key credentials: the authorized_keys line and its SHA256 fingerprint. */
  publicKey?: string; fingerprint?: string;
}
export interface SshLocalKey { file: string; encrypted: boolean; publicKey: string | null; }
export interface SshCredentialInput { name: string; type: 'password' | 'key'; password?: string; privateKey?: string; passphrase?: string; }
export interface SshActiveSession {
  sessionId: string; terminalId: string; hostId: string; status: 'connecting' | 'running' | 'exited';
  /** The session exists only for this connection (opened from the SSH sidebar). */
  standalone: boolean;
}
export interface SshLogEvent {
  id: string; hostId: string; sessionId: string | null;
  type: 'connect' | 'disconnect' | 'auth_fail' | 'retry' | 'error';
  message: string | null; createdAt: string;
}

// Types
export interface User {
  id: string;
  email: string;
  name: string;
  image?: string;
  hasPin: boolean;
}

export interface Session {
  id: string;
  userId: string;
  projectId?: string;
  worktreeId?: string;
  worktree?: Worktree;
  status: 'active' | 'waiting_input' | 'paused' | 'terminated';
  liveStatus?: string;
  lastMessage?: string;
  createdAt: string;
  lastActiveAt: string;
  project?: Project;
}

export interface Project {
  id: string;
  name: string;
  description?: string;
  repoUrl?: string;
  localPath: string;
  defaultBranch: string;
  isMultiProject: boolean;
  env?: Record<string, string> | null;
  createdAt: string;
  updatedAt: string;
  git?: GitStatus;
  childLinks?: ProjectLink[];
}

export interface RecentChange {
  path: string;
  status: 'staged' | 'modified' | 'untracked';
  mtimeMs: number;
}

export interface GitStatus {
  branch: string;
  ahead: number;
  behind: number;
  staged: string[];
  modified: string[];
  untracked: string[];
  renamed?: Record<string, string>;
  /** Added/deleted line counts per tracked path. Untracked files are absent. */
  stats?: Record<string, { added: number; deleted: number }>;
  recent?: RecentChange[];
}

export interface GitLogEntry {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  date: string;
  refs: string[];
  parents: string[];
}

export interface GitBranches {
  local: string[];
  remote: string[];
  current: string;
}

export interface Device {
  id: string;
  deviceName?: string;
  platform: 'web' | 'android' | 'ios';
  createdAt: string;
}

export interface NotificationPrefs {
  enabledAdapters: string[];
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  notifyOnInput: boolean;
  notifyOnError: boolean;
  notifyOnComplete: boolean;
}

export interface NotificationAction {
  label: string;
  action: string;
  data?: Record<string, unknown>;
}

export interface NotificationOption {
  label: string;
  value: string;
  isDefault?: boolean;
}

export interface NotificationQuestion {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: Array<{ label: string; value: string }>;
}

export interface NotificationRecord {
  id: string;
  sessionId: string;
  terminalId?: string | null;
  type: string;
  title: string;
  body: string;
  metadata?: {
    projectName?: string;
    stopReason?: string;
    classifications?: string[];
    options?: NotificationOption[];
    freeformAllowed?: boolean;
    // Present only when the prompt came from an AskUserQuestion tool_use block.
    questions?: NotificationQuestion[];
    [key: string]: unknown;
  } | null;
  actions?: NotificationAction[] | null;
  priority: 'low' | 'normal' | 'high';
  status: 'pending' | 'sent' | 'read' | 'resolved' | 'dismissed';
  resolvedAction?: string | null;
  createdAt: string;
}

export interface SSHKey {
  id: string;
  name: string;
  publicKey: string;
  createdAt: string;
}


export interface FolderListing {
  path: string;
  parent: string | null;
  entries: { name: string; path: string; isRepo: boolean }[];
}

export interface CreateProjectInput {
  name: string;
  description?: string;
  repoUrl?: string;
  branch?: string;
  sshKeyId?: string;
  githubAppInstallationId?: string;
  githubRepoFullName?: string;
  sourcePath?: string;
  allowDirty?: boolean;
  inPlace?: boolean;
}

// ─── GitHub App Types ────────────────────────────────────────────────────────

export interface GitHubAppInfo {
  id: string;
  userId: string;
  appId: number;
  appSlug: string;
  name: string;
  clientId: string;
  htmlUrl: string;
  permissions: string | null;
  events: string | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubAppInstallationInfo {
  id: string;
  githubAppId: string;
  installationId: number;
  accountLogin: string;
  accountType: string;
  repositorySelection: string | null;
  createdAt: string;
}

export interface GitHubRepo {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  default_branch: string;
  html_url: string;
}

export interface PairWorkspaceInput {
  sshPrivateKey?: string;
  sshPublicKey?: string;
  skills?: { name: string; content: string }[];
  hooks?: {
    hooks: Record<string, Array<{
      matcher?: string;
      hooks: Array<{ type: 'command'; command: string; timeout?: number }>;
    }>>;
  };
  claudeSettings?: Record<string, unknown>;
}

export type TerminalType = 'shell' | 'claude' | 'opencode' | 'kimi' | 'process' | 'ssh';

export interface TerminalInfo {
  id: string;
  sessionId: string;
  name: string;
  type: TerminalType;
  command: string[];
  cols: number;
  rows: number;
  persist: boolean;
  status: 'running' | 'exited';
  liveStatus?: string;
  exitCode?: number;
  scrollback?: string;
  createdAt: string;
}

export interface CreateTerminalInput {
  sessionId: string;
  name?: string;
  type?: TerminalType;
  command?: string[];
  cols?: number;
  rows?: number;
  persist?: boolean;
  initialPrompt?: string;
  cwd?: string;
}

export interface VersionInfo {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  releaseUrl?: string;
  releaseNotes?: string;
  publishedAt?: string;
  lastChecked: string | null;
  error?: string;
  mode?: 'local' | 'remote';
}

export type LineSide = 'additions' | 'deletions';
export type ReviewCommentStatus = 'pending' | 'running' | 'resolved';

export interface ReviewComment {
  id: string;
  sessionId: string;
  batchId: string | null;
  filePath: string;
  lineNumber: number;
  lineSide: LineSide;
  lineContent: string;
  fileSha: string | null;
  comment: string;
  status: ReviewCommentStatus;
  createdAt: string;
  resolvedAt: string | null;
}

export interface CreateReviewCommentInput {
  filePath: string;
  lineNumber: number;
  lineSide: LineSide;
  lineContent: string;
  fileSha?: string;
  comment: string;
}

export interface ReviewBatch {
  batchId: string;
  status: ReviewCommentStatus;
  count: number;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ProceedResponse {
  batchId: string;
  message: string;
  commentCount: number;
}

// ─── Kanban Types ────────────────────────────────────────────────────────────

export type KanbanStatus = 'backlog' | 'todo' | 'in_progress' | 'manual_testing' | 'review_needed' | 'completed';
export type KanbanPriority = 'low' | 'medium' | 'high' | 'critical';
export type VerifyStatus = 'none' | 'drafting' | 'running' | 'passed' | 'failed' | 'stuck';
export type AssigneeType = 'user' | 'agent' | 'unassigned';
export type TaskCommentStatus = 'open' | 'resolved' | 'rejected';
export type TaskCommentKind = 'user' | 'result';
export type PlanStatus = 'none' | 'planning' | 'ready' | 'executing' | 'done' | 'failed';

export interface ChecklistItem {
  text: string;
  done: boolean;
}

export interface RunningProject {
  projectId: string;
  projectName: string;
  sessions: number;
}

/** Resolved only when exactly one project has live sessions. */
export type ActiveProject =
  | { resolved: true; projectId: string; projectName: string; sessions: number }
  | { resolved: false; reason: 'none' | 'ambiguous'; candidates: RunningProject[] };
export type CLIAdapterType = 'claude_code' | 'gemini_cli' | 'custom';

export interface KanbanTask {
  id: string;
  projectId: string;
  parentTaskId: string | null;
  userId: string;
  title: string;
  description: string | null;
  status: KanbanStatus;
  priority: KanbanPriority;
  position: number;
  assigneeType: AssigneeType;
  assigneeId: string | null;
  sessionId: string | null;
  githubIssueNumber: number | null;
  githubIssueUrl: string | null;
  branch: string | null;
  autoFlow: boolean;
  adapterType: CLIAdapterType | null;
  adapterConfig: string | null;
  labels: string | null; // JSON array
  estimatedEffort: string | null;
  planDoc: string | null; // markdown + mermaid, written by the background agent
  planStatus: PlanStatus;
  checklist: string | null; // JSON ChecklistItem[]
  goal: string | null; // judged by a referee agent before the task leaves In Progress
  verifyStatus: VerifyStatus;
  verifyAttempts: number;
  verifyOutput: string | null; // the referee's last verdict
  prUrl: string | null;
  createdAt: string;
  updatedAt: string;
  project?: Project;
  subtasks?: KanbanTask[];
  comments?: TaskComment[];
  attachments?: TaskAttachment[];
  dependencies?: TaskDependency[];
  dependents?: TaskDependency[];
  session?: Session;
}

export interface TaskComment {
  id: string;
  taskId: string;
  userId: string;
  parentCommentId: string | null;
  content: string;
  kind: TaskCommentKind;
  status: TaskCommentStatus;
  resolvedBy: string | null;
  createdAt: string;
  updatedAt: string;
  user?: { id: string; name: string; email: string; image?: string };
  replies?: TaskComment[];
  attachments?: TaskAttachment[];
}

export interface TaskAttachment {
  id: string;
  taskId: string;
  commentId: string | null;
  userId: string;
  filename: string;
  filepath: string;
  mimetype: string;
  size: number;
  createdAt: string;
}

export interface TaskDependency {
  id: string;
  taskId: string;
  dependsOnTaskId: string;
  dependsOn?: KanbanTask;
  task?: KanbanTask;
}

export interface KanbanColumn {
  id: KanbanStatus;
  title: string;
  tasks: KanbanTask[];
  count: number;
}

export interface KanbanBoardData {
  columns: KanbanColumn[];
}

export interface CreateTaskInput {
  projectId: string;
  title: string;
  description?: string;
  status?: KanbanStatus;
  priority?: KanbanPriority;
  parentTaskId?: string;
  assigneeType?: AssigneeType;
  assigneeId?: string;
  autoFlow?: boolean;
  adapterType?: CLIAdapterType;
  labels?: string[];
  branch?: string;
  githubIssueNumber?: number;
  githubIssueUrl?: string;
  goal?: string;
}

export interface UpdateTaskInput {
  projectId?: string;
  title?: string;
  description?: string;
  status?: KanbanStatus;
  priority?: KanbanPriority;
  position?: number;
  parentTaskId?: string | null;
  assigneeType?: AssigneeType;
  assigneeId?: string | null;
  sessionId?: string | null;
  autoFlow?: boolean;
  adapterType?: CLIAdapterType;
  labels?: string[];
  branch?: string;
  githubIssueNumber?: number;
  githubIssueUrl?: string;
  estimatedEffort?: string;
  goal?: string | null;
  prUrl?: string | null;
}

export interface TaskFiltersInput {
  projectId?: string;
  status?: string;
  priority?: string;
  assigneeType?: string;
  assigneeId?: string;
  sessionId?: string;
  search?: string;
  parentTaskId?: string;
  topLevel?: string;
  limit?: string;
  offset?: string;
}

export interface AutoFlow {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  description: string | null;
  triggerType: 'on_complete' | 'manual' | 'cron';
  cronExpression: string | null;
  adapterType: CLIAdapterType;
  adapterConfig: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  steps?: FlowStep[];
  project?: Project;
}

export interface FlowStep {
  id: string;
  flowId: string;
  taskId: string;
  stepOrder: number;
  adapterType: CLIAdapterType;
  config: string | null;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  sessionId: string | null;
  startedAt: string | null;
  completedAt: string | null;
  output: string | null;
  createdAt: string;
  updatedAt: string;
  task?: KanbanTask;
}

export interface CLIAdapterInfo {
  name: string;
  type: CLIAdapterType;
  available: boolean;
}

export interface FileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
}

export interface DirectoryListing {
  path: string;
  entries: FileEntry[];
}

export interface FileContent {
  path: string;
  name: string;
  content: string;
  size: number;
}

// ─── Run Config Types ─────────────────────────────────────────────────────────

export type RunConfigAdapterType = 'npm_script' | 'custom_command' | 'browser_preview';

export interface RunConfig {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  adapterType: RunConfigAdapterType;
  command: Record<string, unknown>;
  cwd: string | null;
  env: Record<string, string> | null;
  autoRestart: boolean;
  position: number;
  isRunning: boolean;
  activeTerminalId: string | null;
  /** Newest instance start; null until the run has been started once. */
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PackageJsonScript {
  name: string;
  command: string;
}

export interface CreateRunConfigInput {
  projectId: string;
  name: string;
  adapterType: RunConfigAdapterType;
  command: Record<string, unknown>;
  cwd?: string;
  env?: Record<string, string>;
  autoRestart?: boolean;
}

export interface UpdateRunConfigInput {
  name?: string;
  adapterType?: RunConfigAdapterType;
  command?: Record<string, unknown>;
  cwd?: string | null;
  env?: Record<string, string> | null;
  autoRestart?: boolean;
  position?: number;
}

// ─── Run Flow Types ───────────────────────────────────────────────────────────

export interface RunFlowViewport {
  x: number;
  y: number;
  zoom: number;
}

export interface RunFlow {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  viewport: RunFlowViewport | null;
  createdAt: string;
  updatedAt: string;
}

export interface RunFlowNodeData {
  id: string;
  flowId: string;
  runConfigId: string;
  x: number;
  y: number;
  runConfig?: RunConfig;
}

export interface RunFlowEdgeData {
  id: string;
  flowId: string;
  sourceNodeId: string;
  targetNodeId: string;
  readyDelayMs: number;
}

export interface RunFlowDetail extends RunFlow {
  nodes: RunFlowNodeData[];
  edges: RunFlowEdgeData[];
}

export interface RunFlowNodeStatus {
  nodeId: string;
  runConfigId: string;
  isRunning: boolean;
  activeTerminalId: string | null;
}

export interface UpdateRunFlowInput {
  name?: string;
  viewport?: RunFlowViewport | null;
  nodes?: Array<{
    id?: string;
    runConfigId: string;
    x: number;
    y: number;
  }>;
  edges?: Array<{
    id?: string;
    sourceNodeId: string;
    targetNodeId: string;
    readyDelayMs?: number;
  }>;
}

// ─── Browser Preview Types ────────────────────────────────────────────────────

export type ViewportPreset = 'mobile' | 'tablet' | 'desktop' | 'desktop_hd';

export interface BrowserPreview {
  id: string;
  /** The session that owns it (the server field keeps its old name). */
  terminalId: string;
  targetUrl: string;
  viewport: ViewportPreset;
  status: 'starting' | 'running' | 'stopped' | 'error';
}

// ─── Multi-Project & Sidebar Types ──────────────────────────────────────────

export interface ProjectLink {
  id: string;
  parentProjectId: string;
  childProjectId: string;
  alias: string;
  position: number;
  createdAt: string;
  childProject?: Project;
}

export interface Worktree {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  branch: string;
  path: string;
  createdAt: string;
}

export interface CreateMultiProjectInput {
  name: string;
  links: Array<{ projectId: string; alias: string }>;
}

export interface SessionService {
  type: 'claude' | 'opencode' | 'kimi' | 'shell' | 'docker' | 'codeServer' | 'process';
  id: string;
  label: string;
  status: 'running' | 'idle' | 'exited';
  count?: number;
  url?: string;
  /** Docker rows carry the image they run, shown as the row's trailing meta. */
  image?: string;
}

export interface SidebarSession {
  id: string;
  status: string;
  liveStatus: string;
  branchName: string;
  diffStats: { additions: number; deletions: number } | null;
  commentCount: number;
  worktreeId: string | null;
  worktreeName: string | null;
  sessionType: 'git' | 'worktree';
  services: SessionService[];
  lastActiveAt: string;
}

export interface SidebarProject {
  id: string;
  name: string;
  isMultiProject: boolean;
  linkedProjects?: Array<{ id: string; alias: string; name: string }>;
  sessions: SidebarSession[];
}

export interface SidebarData {
  projects: SidebarProject[];
  unassignedSessions: SidebarSession[];
}

// ─── Cross-machine aggregation ───────────────────────────────────────────────

export interface AggregateMachine {
  machineId: string;   // 'self' or a paired master id
  machineName: string;
  online: boolean;
  error?: string;
}

export interface MachineSidebar extends AggregateMachine {
  data: SidebarData;
}

export type ViewTool = 'files' | 'git' | 'run' | 'docker' | 'env' | 'flow';

export interface ViewPanelInput {
  id?: string;
  machineId?: string | null;
  sessionId: string;
  kind: 'terminal' | 'tool';
  terminalId?: string | null;
  tool?: ViewTool | null;
}

export interface ViewPanel {
  id: string;
  viewId: string;
  machineId: string | null; // null = this machine
  sessionId: string;
  kind: 'terminal' | 'tool';
  terminalId: string | null;
  tool: ViewTool | null;
}

export interface ViewSummary {
  id: string;
  name: string;
  position: number;
  sessions: { machineId: string | null; sessionId: string }[];
}

export interface ViewDetail {
  id: string;
  name: string;
  position: number;
  layout: unknown | null;
  panels: ViewPanel[];
}

export interface AggregatedSidebar {
  machines: MachineSidebar[];
}

export type AggregatedNotification = NotificationRecord & {
  machineId: string;
  machineName: string;
};

export interface AggregatedNotifications {
  notifications: AggregatedNotification[];
  machines: AggregateMachine[];
}

// ─── Docker Types ────────────────────────────────────────────────────────────

export interface DockerContainer {
  id: string;
  names: string;
  image: string;
  status: string;
  state: string;
  ports: string;
  createdAt: string;
}

export interface DockerFile {
  path: string;
  type: 'dockerfile' | 'compose';
  name: string;
}

export interface SystemStats {
  cpu: number;
  memUsed: number;
  memTotal: number;
  diskUsed: number;
  diskTotal: number;
}

// ─── MCP Server Types ─────────────────────────────────────────────────────────

export interface McpServerConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface McpInstalledServer {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface McpRegistryServer {
  name: string;
  title?: string;
  description: string;
  registryType?: string;
  packageId?: string;
  version?: string;
  repoUrl?: string;
  envVars?: McpEnvVar[];
  args?: McpArg[];
}

export interface McpEnvVar {
  name: string;
  description?: string;
  isRequired?: boolean;
  isSecret?: boolean;
  default?: string;
  placeholder?: string;
}

export interface McpArg {
  name: string;
  description?: string;
  type: string;
  isRequired?: boolean;
  default?: string;
  value?: string;
  valueHint?: string;
}

// ─── Skills Types ────────────────────────────────────────────────────────────

export interface InstalledSkill {
  name: string;
  description: string;
  license?: string;
  mode?: boolean;
  allowedTools?: string[];
  path: string;
  isSymlink: boolean;
  installedAt: string;
  source?: string;
}

export interface RegistrySkill {
  name: string;
  description: string;
  repo: string;
  installs: number;
  trending?: number;
}

// ─── Presentation Types ──────────────────────────────────────────────────────

export interface PresentationRequest {
  unstaged?: boolean;
  staged?: boolean;
  commitHashes?: string[];
  projectId?: string;
}

export interface SlidePlanEntry {
  title: string;
  files: string[];
  importance: 'high' | 'medium' | 'low';
  hunkSelectors: Array<{
    filePath: string;
    hunkIndices: number[];
  }>;
}

export interface SlidePlan {
  slides: SlidePlanEntry[];
  summary: string;
}

export interface DiffExcerpt {
  filePath: string;
  patch: string;
  explanation: string;
}

export interface SlideAnnotation {
  id: string;
  slideId: string;
  text: string;
  createdAt: string;
}

export interface PresentationSlide {
  id: string;
  index: number;
  title: string;
  narrative: string;
  importance: 'high' | 'medium' | 'low';
  files: string[];
  excerpts: DiffExcerpt[];
  fullDiff: string;
  /** Optional mermaid diagram source explaining the change; empty when none. */
  diagram?: string;
  annotations: SlideAnnotation[];
}

// ── Machines types ─────────────────────────────────────────────────────────

export interface UpdateStatus {
  /** none: the desktop app or a dev checkout, which cannot replace itself. */
  kind: 'docker' | 'host' | 'none';
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  state: 'idle' | 'running' | 'ok' | 'failed' | 'rolled-back';
  detail: string | null;
  log: string[];
}

export interface DirectAddressInfo {
  url: string | null;
  source: 'auto' | 'user';
  detected: string | null;
}

export type NetworkPath = 'address' | 'url' | 'tunnel' | 'relay';
export interface NetworkNode {
  id: string;
  name: string;
  path: NetworkPath;
  fallback: NetworkPath | null;
  via: string | null;
  host: string | null;
  online: boolean;
  ms: number | null;
  version: string | null;
  directUrl: string | null;
}
export interface NetworkMapData {
  self: { name: string; version: string; directUrl: string | null };
  nodes: NetworkNode[];
}

export interface MachineSummary {
  id: string;
  name: string;
  role: 'master' | 'secondary';
  online: boolean;
  sessionCount: number;
  lastSeenAt: string | null;
  version: string | null;
  ownerUserId: string;
  createdAt: string;
}

export interface PairedMasterSummary {
  id: string;
  name: string;
  url: string;
  ownerUserId: string;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  createdAt: string;
}
