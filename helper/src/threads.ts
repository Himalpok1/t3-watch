// Pure logic: shell state, what the watch sees, what may be approved from a wrist.
export const MAX_PROMPT_CHARS = 4_000;
const MAX_REASON_CHARS = 600;
export const MAX_PUSH_PROMPT_CHARS = 1_000;
const MAX_THREADS = 30;
const MAX_MESSAGE_CHARS = 160;
const WATCH_APPROVABLE_KINDS = new Set(["command", "file-read", "file-change", "permission"]);
const ACTIVE_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

export type WatchState = "approval" | "question" | "running" | "failed" | "stopped" | "completed" | "idle";

export interface WatchThread {
  id: string;
  title: string;
  state: WatchState;
  status: string;
  updatedAt: string | null;
  lastMessage: string | null;
  pendingRequest: { id: string; kind: string } | null;
  canStop: boolean;
  stopping: boolean;
  /** Which T3 server this is on. Only set when more than one is connected. */
  device?: string;
}

export interface ApprovalDetail {
  threadId: string;
  threadTitle: string;
  requestId: string;
  kind: string;
  prompt: string | null;
  truncated: boolean;
  reason: string | null;
  appName: string | null;
  canApprove: boolean;
  /** Why this request must be approved on the phone instead. Decline is always allowed. */
  blockedReason: string | null;
}

export function isListed(thread: any): boolean {
  const lineage = thread?.lineage;
  return !lineage || (lineage.relationshipToParent !== "subagent" && lineage.sideChat !== true);
}

export function isSubagent(thread: any): boolean {
  return thread?.lineage?.relationshipToParent === "subagent";
}

/**
 * What the thread is really doing. `status` follows the latest run, which can be cancelled (a message
 * sent mid-run does this) while an earlier run is still working, so the active run wins.
 */
export function effectiveStatus(thread: any): string {
  if (thread.activityRunStatus) return thread.activityRunStatus;
  if (thread.activeRunId) return "running";
  return thread.status;
}

export function watchStateOf(thread: any): WatchState {
  const pending = thread.pendingRuntimeRequest;
  if (pending && pending.kind === "user_input") return "question";
  if (pending && pending.kind !== "auth_refresh" && pending.kind !== "dynamic_tool_call") return "approval";
  const status = effectiveStatus(thread);
  if (ACTIVE_STATUSES.has(status)) return "running";
  if (status === "failed") return "failed";
  if (status === "interrupted" || status === "cancelled") return "stopped";
  if (status === "completed") return "completed";
  return "idle";
}

const STATE_ORDER: Record<WatchState, number> = { approval: 0, question: 1, failed: 2, running: 3, stopped: 4, completed: 5, idle: 6 };

function clip(text: string | null | undefined, max: number): string | null {
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Real servers leave latestVisibleMessage empty on shell threads, and many threads have no run times
// either, so this has to reach `updatedAt` to be useful.
function activityTime(thread: any): string | null {
  return (
    thread.latestVisibleMessage?.updatedAt ??
    thread.latestRunCompletedAt ??
    thread.latestRunStartedAt ??
    thread.latestUserMessageAt ??
    thread.updatedAt ??
    null
  );
}

/** The latest thing said in a thread. Comes from the thread itself: the shell doesn't carry it. */
export function latestMessage(projection: any): { role: string; text: string } | null {
  const message = (projection?.messages ?? []).findLast((candidate: any) => candidate.text?.trim());
  return message ? { role: message.role, text: message.text } : null;
}

export function canStop(thread: any): boolean {
  return Boolean(thread) && ACTIVE_STATUSES.has(effectiveStatus(thread)) && thread.latestRunStopRequested !== true;
}

export function summarize(thread: any): WatchThread {
  const pending = thread.pendingRuntimeRequest;
  return {
    id: thread.id,
    title: clip(thread.title, 80) ?? "Untitled",
    state: watchStateOf(thread),
    status: effectiveStatus(thread),
    updatedAt: activityTime(thread),
    lastMessage: clip(thread.latestVisibleMessage?.text, MAX_MESSAGE_CHARS),
    pendingRequest: pending ? { id: pending.id, kind: pending.kind } : null,
    canStop: canStop(thread),
    stopping: ACTIVE_STATUSES.has(effectiveStatus(thread)) && thread.latestRunStopRequested === true,
  };
}

/**
 * A thread is only worth wrist space if it needs attention or moved recently. Pending requests are
 * always kept, including a subagent's, because they block the parent.
 */
export function watchThreads(threads: Iterable<any>, now = Date.now()): WatchThread[] {
  const recentCutoff = now - 24 * 60 * 60 * 1000;
  const rows: WatchThread[] = [];
  for (const thread of threads) {
    const row = summarize(thread);
    const needsYou = row.state === "approval" || row.state === "question";
    if (!needsYou && !isListed(thread)) continue;
    if (!needsYou && thread.settledAt) continue;
    if (!needsYou && row.state !== "running") {
      const time = row.updatedAt ? Date.parse(row.updatedAt) : NaN;
      if (!(time >= recentCutoff)) continue;
    }
    rows.push(row);
  }
  rows.sort(
    (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
  );
  return rows.slice(0, MAX_THREADS);
}

export interface ThreadDetail extends WatchThread {
  /** The latest message in full, up to the limit, unlike the list's short preview. */
  message: string | null;
  messageRole: string | null;
  truncated: boolean;
  runtimeMode: string | null;
  fullAccess: boolean;
  accessLabel: string;
  canChangeAccess: boolean;
  modelName: string | null;
  canChangeModel: boolean;
  canSend: boolean;
  /** Why this thread can't take a message from the watch right now. */
  sendBlockedReason: string | null;
}

export function sendBlockedReason(thread: any): string | null {
  if (isSubagent(thread)) return "Subagents take messages from their parent thread.";
  const pending = thread.pendingRuntimeRequest;
  if (pending && pending.blocking !== false) return "Answer the waiting request first.";
  return null;
}

export function threadDetail(thread: any, providers: readonly any[] = [], projection: any = null): ThreadDetail {
  const latest = latestMessage(projection);
  const text: string | null = latest?.text ?? thread.latestVisibleMessage?.text ?? null;
  const blocked = sendBlockedReason(thread);
  const selection = thread.modelSelection;
  const model = providers
    .find((provider) => provider.instanceId === selection?.instanceId)
    ?.models?.find((candidate: any) => candidate.slug === selection?.model);
  return {
    ...summarize(thread),
    message: text ? text.slice(0, MAX_PROMPT_CHARS) : null,
    messageRole: latest?.role ?? thread.latestVisibleMessage?.role ?? null,
    truncated: text !== null && text.length > MAX_PROMPT_CHARS,
    runtimeMode: thread.runtimeMode ?? null,
    fullAccess: thread.runtimeMode === "full-access",
    accessLabel: accessLabel(thread.runtimeMode),
    canChangeAccess: !isSubagent(thread),
    modelName: model?.name ?? selection?.model ?? null,
    canChangeModel: !isSubagent(thread),
    canSend: blocked === null,
    sendBlockedReason: blocked,
  };
}

export const MAX_MESSAGE_INPUT_CHARS = 4_000;
export const WATCH_RUNTIME_MODES = ["full-access", "approval-required"];

/** Least access to most, with the phone's names and wording. */
const ACCESS_MODES = [
  { mode: "approval-required", label: "Supervised", description: "Ask before commands and file changes." },
  { mode: "auto-accept-edits", label: "Auto-accept edits", description: "Auto-approve edits, ask before other actions." },
  { mode: "auto", label: "Auto", description: "Supported providers approve routine actions; others still ask." },
  { mode: "full-access", label: "Full access", description: "Allow commands and edits without prompts." },
];
const accessRank = (mode: unknown) => ACCESS_MODES.findIndex((entry) => entry.mode === mode);

export function accessLabel(mode: unknown): string {
  return ACCESS_MODES.find((entry) => entry.mode === mode)?.label ?? (typeof mode === "string" ? mode : "Unknown");
}

export function isAccessMode(mode: unknown): boolean {
  return accessRank(mode) >= 0;
}

/** A model can limit its modes. T3 quietly runs anything else as supervised, so don't offer it. */
function modesForModel(thread: any, providers: readonly any[]): typeof ACCESS_MODES {
  const selection = thread.modelSelection;
  const supported: unknown = providers
    .find((provider) => provider.instanceId === selection?.instanceId)
    ?.models?.find((model: any) => model.slug === selection?.model)?.supportedRuntimeModes;
  if (!Array.isArray(supported) || supported.length === 0) return ACCESS_MODES;
  return ACCESS_MODES.filter((entry) => supported.includes(entry.mode) || entry.mode === thread.runtimeMode);
}

export function accessModeAllowed(thread: any, providers: readonly any[], mode: unknown): boolean {
  return modesForModel(thread, providers).some((entry) => entry.mode === mode);
}

/**
 * T3 only reads a thread's mode when a turn starts, so a run in progress keeps the access it began
 * with. That matters most when lowering access, so the screen says so.
 */
export function threadAccess(thread: any, providers: readonly any[]) {
  const currentRank = accessRank(thread.runtimeMode);
  return {
    current: thread.runtimeMode ?? null,
    note: canStop(thread)
      ? "This run keeps its current access. A change applies from your next message. Stop it to end that access now."
      : "A change applies from your next message.",
    modes: modesForModel(thread, providers).map((entry) => ({
      ...entry,
      // An unknown current mode ranks lowest, so every change asks first.
      raises: accessRank(entry.mode) > currentRank,
    })),
  };
}

function formatDuration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return `${minutes}m`;
}

/** Past this, T3's last reading is old enough that the watch should say how old. */
const USAGE_STALE_MS = 30 * 60_000;

function usageNote(limits: any, now: number): string | null {
  if (!limits) return "No limits reported.";
  const unavailable = limits.unavailable;
  if (unavailable?.reason === "unsupported") return unavailable.message ?? "This account has no subscription limits.";
  if (unavailable?.reason === "probeFailed") return unavailable.message ?? "Couldn't read limits.";
  if (!limits.windows?.length) return "No limits reported.";
  const age = now - Date.parse(limits.checkedAt);
  return age > USAGE_STALE_MS ? `Checked ${formatDuration(age)} ago.` : null;
}

/**
 * Enabled providers' limits as T3 last read them, from a list of fields rather than the whole
 * snapshot: account identifiers and reset credits stay off the watch.
 */
export function usageRows(providers: readonly any[], now = Date.now()) {
  const rows = providers
    .filter((provider) => provider.enabled)
    .map((provider) => ({
      instanceId: provider.instanceId as string,
      name: (provider.displayName ?? provider.instanceId) as string,
      note: usageNote(provider.usageLimits, now),
      windows: (provider.usageLimits?.windows ?? []).map((window: any) => {
        const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
        return {
          id: window.id as string,
          label: window.label as string,
          usedPercent: Math.round(Math.min(100, Math.max(0, window.usedPercent))),
          resets: Number.isNaN(resetsAt) ? null : resetsAt <= now ? "Resets now" : `Resets in ${formatDuration(resetsAt - now)}`,
        };
      }),
    }));
  // Stable, so T3's order holds within each group: providers with bars above those with only a note.
  return rows.sort((a, b) => Number(b.windows.length > 0) - Number(a.windows.length > 0));
}

export interface ModelChoice {
  instanceId: string;
  model: string;
}

export interface ModelGroup {
  instanceId: string;
  name: string;
  models: { slug: string; name: string }[];
}

/** A provider the server could actually run right now. */
export function isProviderUsable(provider: any): boolean {
  return (
    provider?.enabled === true &&
    provider?.installed === true &&
    provider?.status !== "error" &&
    provider?.status !== "disabled" &&
    provider?.auth?.status !== "unauthenticated"
  );
}

export function modelGroups(providers: readonly any[], onlyInstanceId?: string): ModelGroup[] {
  return providers
    .filter((provider) => isProviderUsable(provider) && provider.models?.length)
    .filter((provider) => onlyInstanceId === undefined || provider.instanceId === onlyInstanceId)
    .map((provider) => ({
      instanceId: provider.instanceId,
      name: clip(provider.displayName, 40) ?? provider.instanceId,
      models: provider.models.map((model: any) => ({ slug: model.slug, name: clip(model.name, 60) ?? model.slug })),
    }));
}

function isSelectionUsable(selection: any, providers: readonly any[]): boolean {
  if (!selection) return false;
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return isProviderUsable(provider) && provider.models?.some((model: any) => model.slug === selection.model);
}

/**
 * T3's configured default can point at a provider that has since been disabled, and starting a
 * thread on it would just fail. Falls back to what this project last ran, then to whatever the user
 * runs most, which is steadier than the last thread that happened to finish.
 */
export function resolveDefaultModel(input: {
  projectDefault?: any;
  settingsDefault?: any;
  threads: Iterable<any>;
  projectId?: string;
  providers: readonly any[];
}): any | null {
  const { providers } = input;
  const threads = [...input.threads];
  const inProject = threads
    .filter((thread) => input.projectId !== undefined && thread.projectId === input.projectId)
    .sort((a, b) => (activityTime(b) ?? "").localeCompare(activityTime(a) ?? ""));
  const uses = new Map<string, { selection: any; count: number }>();
  for (const thread of threads) {
    const selection = thread.modelSelection;
    if (!selection) continue;
    const key = `${selection.instanceId}/${selection.model}`;
    uses.set(key, { selection: uses.get(key)?.selection ?? selection, count: (uses.get(key)?.count ?? 0) + 1 });
  }
  const mostUsed = [...uses.values()].sort((a, b) => b.count - a.count).map((use) => use.selection);
  const candidates = [
    input.projectDefault,
    input.settingsDefault,
    ...inProject.map((thread) => thread.modelSelection),
    ...mostUsed,
  ];
  const found = candidates.find((candidate) => isSelectionUsable(candidate, providers));
  if (found) return found;
  const provider = providers.find((candidate) => isProviderUsable(candidate) && candidate.models?.length);
  if (!provider) return null;
  const model = provider.models.find((candidate: any) => candidate.isDefault) ?? provider.models[0];
  return { instanceId: provider.instanceId, model: model.slug };
}

/**
 * The selection to send for a chosen model. Settings like effort carry over only where the new model
 * offers that exact value, so switching can't send a setting the model would reject.
 */
export function selectionForChoice(choice: ModelChoice, current: any, providers: readonly any[]): any | null {
  const provider = providers.find((candidate) => candidate.instanceId === choice.instanceId);
  if (!isProviderUsable(provider)) return null;
  const model = provider.models?.find((candidate: any) => candidate.slug === choice.model);
  if (!model) return null;
  const sameModel = current?.instanceId === choice.instanceId && current?.model === choice.model;
  const descriptors: any[] = model.capabilities?.optionDescriptors ?? [];
  const options = (current?.options ?? []).filter((option: any) => {
    if (sameModel) return true;
    const descriptor = descriptors.find((candidate) => candidate.id === option.id);
    if (!descriptor) return false;
    return descriptor.type !== "select" || descriptor.options?.some((candidate: any) => candidate.id === option.value);
  });
  return { instanceId: choice.instanceId, model: choice.model, ...(options.length ? { options } : {}) };
}

/** Matches T3's own rule for when a thread can hand off to a different provider. */
export function providerSwitchAllowed(projection: any): boolean {
  if (!projection) return false;
  const runs: any[] = projection.runs ?? [];
  const sessions: any[] = projection.providerSessions ?? [];
  const providerThreads: any[] = projection.providerThreads ?? [];
  const thread = projection.thread ?? {};
  const activeRun = runs.findLast((run) => ACTIVE_STATUSES.has(run.status)) ?? null;
  const providerThreadId = activeRun?.providerThreadId ?? thread.activeProviderThreadId ?? null;
  const attached =
    (providerThreadId === null ? null : providerThreads.find((candidate) => candidate.id === providerThreadId)) ??
    providerThreads.find((candidate) => candidate.appThreadId === thread.id && candidate.providerSessionId !== null) ??
    null;
  const session = attached?.providerSessionId
    ? sessions.find((candidate) => candidate.id === attached.providerSessionId)
    : sessions.findLast((candidate) => candidate.status !== "stopped" && candidate.status !== "error");
  if (session) return session.capabilities?.sessions?.supportsProviderSwitchingViaHandoff === true;
  if (activeRun) return false;
  if (thread.historyOrigin === "v1_import" || runs.length === 0) return true;
  return providerThreads.some(
    (candidate) =>
      candidate.id === thread.activeProviderThreadId &&
      candidate.appThreadId === thread.id &&
      candidate.providerInstanceId === thread.modelSelection?.instanceId &&
      candidate.nativeThreadRef !== null,
  );
}

/** Puts rows from several servers in one list, in the same order a single server's would be. */
export function mergeWatchThreads(rows: WatchThread[]): WatchThread[] {
  return [...rows]
    .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    .slice(0, MAX_THREADS);
}

export interface WatchSummary {
  connected: boolean;
  needsYou: number;
  running: number;
  failed: number;
  /** The thread most worth naming on a watch face. */
  top: { title: string; state: WatchState } | null;
}

/** All a complication shows. Counts come from the same rows as the list, so the two always agree. */
export function watchSummary(rows: readonly WatchThread[], connected: boolean): WatchSummary {
  const count = (...states: WatchState[]) => rows.filter((row) => states.includes(row.state)).length;
  const sorted = mergeWatchThreads([...rows]);
  const first = sorted.find((row) => row.state === "approval" || row.state === "question" || row.state === "failed" || row.state === "running");
  return {
    connected,
    needsYou: count("approval", "question"),
    running: count("running"),
    failed: count("failed"),
    top: first ? { title: first.title, state: first.state } : null,
  };
}

/** Every thread in a project, unlike the main list, which only shows what's current. */
export function projectThreads(threads: Iterable<any>, projectId: string): WatchThread[] {
  const rows: WatchThread[] = [];
  for (const thread of threads) {
    if (thread.projectId !== projectId || thread.archivedAt) continue;
    const row = summarize(thread);
    const needsYou = row.state === "approval" || row.state === "question";
    if (needsYou || isListed(thread)) rows.push(row);
  }
  rows.sort(
    (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
  );
  return rows.slice(0, 40);
}

/** Null when the request is no longer pending, so a stale tap can never reach the agent. */
export function approvalDetail(projection: any, threadId: string, requestId: string): ApprovalDetail | null {
  const request = projection?.runtimeRequests?.find((candidate: any) => candidate.id === requestId);
  if (!request || request.status !== "pending") return null;
  if (request.kind === "user_input" || request.kind === "auth_refresh" || request.kind === "dynamic_tool_call") {
    return null;
  }
  const item = (projection.turnItems ?? []).findLast(
    (candidate: any) => candidate.type === "approval_request" && candidate.requestId === requestId,
  );
  const prompt: string | null = item?.prompt?.trim() ? item.prompt : null;
  const truncated = prompt !== null && prompt.length > MAX_PROMPT_CHARS;
  let blockedReason: string | null = null;
  if (request.responseCapability?.type !== "live") blockedReason = "The agent can no longer receive this answer.";
  else if (!WATCH_APPROVABLE_KINDS.has(request.kind)) blockedReason = "This request type needs the phone.";
  else if (item?.fullAccessOverride === "provider_check") blockedReason = "Provider safety check. Review on your phone.";
  else if (prompt === null) blockedReason = "No details to review. Use your phone.";
  else if (truncated || (item?.reason?.length ?? 0) > MAX_REASON_CHARS) blockedReason = "Too long to review here. Use your phone.";
  return {
    threadId,
    threadTitle: clip(projection.thread?.title, 80) ?? "Untitled",
    requestId,
    kind: request.kind,
    prompt: truncated ? prompt!.slice(0, MAX_PROMPT_CHARS) : prompt,
    truncated,
    reason: clip(item?.reason, MAX_REASON_CHARS),
    appName: clip(item?.appName, 80),
    canApprove: blockedReason === null,
    blockedReason,
  };
}

export interface WatchQuestion {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string | null }[];
}

export interface QuestionDetail {
  threadId: string;
  threadTitle: string;
  requestId: string;
  questions: WatchQuestion[];
  canAnswer: boolean;
  /** Why these questions need the phone. */
  blockedReason: string | null;
}

const MAX_OPTION_LABEL_CHARS = 200;

function pendingQuestionItem(projection: any, requestId: string): { request: any; item: any } | null {
  const request = projection?.runtimeRequests?.find((candidate: any) => candidate.id === requestId);
  if (!request || request.status !== "pending" || request.kind !== "user_input") return null;
  const item = (projection.turnItems ?? []).findLast(
    (candidate: any) => candidate.type === "user_input_request" && candidate.requestId === requestId,
  );
  return item ? { request, item } : null;
}

function questionBlockedReason(request: any, questions: any[]): string | null {
  if (request.responseCapability?.type === "not_resumable") return "The agent can no longer receive this answer.";
  if (questions.length === 0) return "No question to show. Use your phone.";
  for (const question of questions) {
    if (question.multiSelect) return "Multiple choice. Answer on your phone.";
    if (!question.options?.length) return "Needs a typed answer. Use your phone.";
    if (question.options.some((option: any) => option.preview)) return "Has previews to compare. Use your phone.";
    const tooLong =
      question.question.length > MAX_PROMPT_CHARS ||
      question.options.some((option: any) => option.label.length > MAX_OPTION_LABEL_CHARS);
    if (tooLong) return "Too long to review here. Use your phone.";
  }
  return null;
}

/** Null when the request is no longer pending. */
export function questionDetail(projection: any, threadId: string, requestId: string): QuestionDetail | null {
  const found = pendingQuestionItem(projection, requestId);
  if (!found) return null;
  const questions: any[] = found.item.questions ?? [];
  const blockedReason = questionBlockedReason(found.request, questions);
  return {
    threadId,
    threadTitle: clip(projection.thread?.title, 80) ?? "Untitled",
    requestId,
    questions: questions.map((question) => ({
      id: question.id,
      header: clip(question.header, 60) ?? "",
      question: clip(question.question, MAX_PROMPT_CHARS) ?? "",
      options: (question.options ?? []).map((option: any) => ({
        label: clip(option.label, MAX_OPTION_LABEL_CHARS) ?? "",
        description: clip(option.description, 300),
      })),
    })),
    canAnswer: blockedReason === null,
    blockedReason,
  };
}

/**
 * Turns tapped option positions into T3 answers, so an answer is always one the agent offered.
 * Null means not valid: every question needs exactly one in-range choice.
 */
export function answersFromSelections(projection: any, requestId: string, selections: unknown): Record<string, string> | null {
  const found = pendingQuestionItem(projection, requestId);
  if (!found || questionBlockedReason(found.request, found.item.questions ?? [])) return null;
  if (typeof selections !== "object" || selections === null) return null;
  const entries: [string, string][] = [];
  for (const question of found.item.questions) {
    if (!Object.hasOwn(selections, question.id)) return null;
    const index = (selections as Record<string, unknown>)[question.id];
    const option = Number.isInteger(index) ? question.options[index as number] : undefined;
    if (!option) return null;
    // Provider values stay exact. Options without one are answered by trimmed label, as T3's clients do.
    entries.push([question.id, option.value ?? option.label.trim()]);
  }
  return Object.fromEntries(entries);
}

export interface WatchProject {
  id: string;
  title: string;
  scratch: boolean;
  defaultModel: ModelChoice | null;
}

/** Most recently used first, because scrolling 30 projects on a watch is no fun. */
export function watchProjects(
  projects: Iterable<any>,
  threads: readonly any[],
  scratchProjectId: string | null,
  defaultModelFor: (project: any | null) => ModelChoice | null = () => null,
): WatchProject[] {
  const lastUsed = new Map<string, string>();
  for (const thread of threads) {
    const time = activityTime(thread) ?? "";
    if (time > (lastUsed.get(thread.projectId) ?? "")) lastUsed.set(thread.projectId, time);
  }
  const rows = [...projects]
    .filter((project) => !project.archivedAt && project.id !== scratchProjectId)
    .sort((a, b) => (lastUsed.get(b.id) ?? "").localeCompare(lastUsed.get(a.id) ?? "") || String(a.title).localeCompare(String(b.title)))
    .slice(0, 20)
    .map((project) => ({ id: project.id, title: clip(project.title, 60) ?? "Untitled", scratch: false, defaultModel: defaultModelFor(project) }));
  return scratchProjectId
    ? [{ id: scratchProjectId, title: "No project (Scratch)", scratch: true, defaultModel: defaultModelFor(null) }, ...rows]
    : rows;
}

export interface CloneStatus {
  phase: string;
  percent: number | null;
  error: string | null;
}

export interface ProjectRow {
  id: string;
  title: string;
  threadCount: number;
  needsYou: number;
  running: number;
  clone: CloneStatus | null;
}

/** Every project, most recently used first, with what's going on in it. */
export function projectRows(
  projects: Iterable<any>,
  threads: readonly any[],
  scratchProjectId: string | null,
  clones: ReadonlyMap<string, any> = new Map(),
): ProjectRow[] {
  const lastUsed = new Map<string, string>();
  const counts = new Map<string, { threadCount: number; needsYou: number; running: number }>();
  for (const thread of threads) {
    const time = activityTime(thread) ?? "";
    if (time > (lastUsed.get(thread.projectId) ?? "")) lastUsed.set(thread.projectId, time);
    const count = counts.get(thread.projectId) ?? { threadCount: 0, needsYou: 0, running: 0 };
    const state = watchStateOf(thread);
    if (isListed(thread)) count.threadCount += 1;
    if (state === "approval" || state === "question") count.needsYou += 1;
    else if (state === "running" && isListed(thread)) count.running += 1;
    counts.set(thread.projectId, count);
  }
  return [...projects]
    .filter((project) => !project.archivedAt && project.id !== scratchProjectId)
    .sort((a, b) => (lastUsed.get(b.id) ?? "").localeCompare(lastUsed.get(a.id) ?? "") || String(a.title).localeCompare(String(b.title)))
    .map((project) => {
      const clone = clones.get(project.id);
      return {
        id: project.id,
        title: clip(project.title, 60) ?? "Untitled",
        ...(counts.get(project.id) ?? { threadCount: 0, needsYou: 0, running: 0 }),
        // A finished clone is just a project, so only running and failed ones are worth showing.
        clone:
          clone && clone.phase !== "done"
            ? { phase: clone.phase, percent: clone.percent ?? null, error: clip(clone.error, 200) }
            : null,
      };
    });
}

/**
 * What the watch sends for a repository: an owner/repo, however dictation spelled the slash. Null
 * when it isn't one. The server checks the repository exists before anything is cloned.
 */
export function parseRepository(input: string): string | null {
  const url = /^https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(input.trim());
  const spoken = input.trim().replace(/\s+slash\s+/gi, "/").replace(/\s*\/\s*/g, "/").replace(/\s+/g, "");
  const parts = url ? [url[1]!, url[2]!] : /^[\w.-]+\/[\w.-]+$/.test(spoken) ? spoken.split("/") : null;
  if (!parts || parts.some((part) => part === "." || part === ".." || part.startsWith("-"))) return null;
  return parts.join("/");
}

/** Holds the live shell and reports events worth a notification. */
export type ShellEvent =
  | { type: "request"; threadId: string; requestId: string; kind: string; title: string }
  | { type: "finished"; threadId: string; status: "completed" | "failed"; title: string; message: string | null };

export class ShellState {
  threads = new Map<string, any>();
  projects = new Map<string, any>();
  ready = false;
  private seenRequests = new Set<string>();

  apply(item: any): ShellEvent[] {
    switch (item?.kind) {
      case "snapshot": {
        // These only refresh project metadata and always carry an empty thread list, as T3's own
        // shell reducer treats them. Replacing state with one would wipe every thread.
        if (this.ready && item.resolvedRepositoryIdentityRoots !== undefined) return [];
        const previous = this.threads;
        const firstEver = !this.ready;
        this.projects = new Map((item.snapshot?.projects ?? []).map((project: any) => [project.id, project]));
        this.threads = new Map((item.snapshot?.threads ?? []).map((thread: any) => [thread.id, thread]));
        this.ready = true;
        if (firstEver) {
          // Requests already waiting at startup were announced by T3's own notifications.
          for (const thread of this.threads.values()) {
            if (thread.pendingRuntimeRequest) this.seenRequests.add(thread.pendingRuntimeRequest.id);
          }
          return [];
        }
        return [...this.threads.values()].flatMap((thread) => this.eventsFor(previous.get(thread.id), thread));
      }
      case "thread.updated": {
        if (item.location !== "active") {
          this.threads.delete(item.thread?.id);
          return [];
        }
        const previous = this.threads.get(item.thread.id);
        this.threads.set(item.thread.id, item.thread);
        return this.ready ? this.eventsFor(previous, item.thread) : [];
      }
      case "thread.removed":
        if (item.location === "active") this.threads.delete(item.threadId);
        return [];
      case "project.updated":
        this.projects.set(item.project.id, item.project);
        return [];
      case "project.removed":
        this.projects.delete(item.projectId);
        return [];
      default:
        return [];
    }
  }

  private eventsFor(previous: any, thread: any): ShellEvent[] {
    const events: ShellEvent[] = [];
    const pending = thread.pendingRuntimeRequest;
    if (pending && !this.seenRequests.has(pending.id)) {
      this.seenRequests.add(pending.id);
      if (pending.kind !== "auth_refresh" && pending.kind !== "dynamic_tool_call") {
        events.push({
          type: "request",
          threadId: thread.id,
          requestId: pending.id,
          kind: pending.kind,
          title: clip(thread.title, 80) ?? "Untitled",
        });
      }
    }
    const wasActive = previous && ACTIVE_STATUSES.has(effectiveStatus(previous));
    const status = effectiveStatus(thread);
    if (wasActive && !isSubagent(thread) && (status === "completed" || status === "failed")) {
      events.push({
        type: "finished",
        threadId: thread.id,
        status,
        title: clip(thread.title, 80) ?? "Untitled",
        message: clip(status === "failed" ? thread.lastError : thread.latestVisibleMessage?.text, 300),
      });
    }
    return events;
  }
}
