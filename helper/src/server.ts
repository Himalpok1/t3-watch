// The watch's only door. Fixed routes, no generic RPC or terminal or file access. But a device token
// can now start threads and message agents, and most threads run with full access, so holding one is
// close to holding a shell on this machine. Guard it like one, and see `revoke-all` in main.ts.
import http from "node:http";
import { basename, dirname } from "node:path/posix";
import { T3RpcError } from "./t3Client.ts";
import {
  MAX_MESSAGE_INPUT_CHARS,
  WATCH_RUNTIME_MODES,
  accessLabel,
  accessModeAllowed,
  answersFromSelections,
  approvalDetail,
  canStop,
  isAccessMode,
  isSubagent,
  mergeWatchThreads,
  modelGroups,
  parseRepository,
  projectRows,
  projectThreads,
  providerSwitchAllowed,
  questionDetail,
  resolveDefaultModel,
  selectionForChoice,
  sendBlockedReason,
  threadAccess,
  threadDetail,
  usageRows,
  watchProjects,
  watchSummary,
  watchThreads,
} from "./threads.ts";
import type { ShellState, WatchSummary } from "./threads.ts";
import type { Store } from "./store.ts";

const MAX_BODY_BYTES = 16 * 1024;
const CLONE_PROVIDER = "github";
// The same pace the phone refreshes limits at, and about what a refresh takes on a real server.
const USAGE_REFRESH_MS = 5 * 60_000;
const USAGE_REFRESH_WAIT_MS = 8_000;

export interface T3Port {
  connected: boolean;
  getThreadProjection(threadId: string): Promise<any>;
  respondToApproval(threadId: string, requestId: string, decision: "accept" | "decline"): Promise<any>;
  answerQuestion(threadId: string, requestId: string, answers: Record<string, string>): Promise<any>;
  stopThread(threadId: string): Promise<any>;
  getConfig(): Promise<any>;
  ensureScratchProject(): Promise<string>;
  sendMessage(threadId: string, key: string, text: string): Promise<any>;
  setModel(threadId: string, modelSelection: unknown): Promise<any>;
  setRuntimeMode(threadId: string, runtimeMode: string): Promise<any>;
  refreshProviders(): Promise<any>;
  launchThread(input: { key: string; projectId: string; text: string; modelSelection: unknown; runtimeMode: string }): Promise<any>;
  createNamedProject(name: string): Promise<{ projectId: string; workspaceRoot: string; commitError?: string }>;
  addProjectFolder(key: string, title: string, workspaceRoot: string): Promise<any>;
  browseFolders(partialPath: string): Promise<{ parentPath: string; entries: { name: string; fullPath: string }[] }>;
  lookupRepository(provider: string, repository: string): Promise<{ nameWithOwner: string }>;
  startClone(input: { key: string; title: string; provider: string; repository: string; destinationPath: string }): Promise<any>;
}

/** One T3 server the watch can reach. The first is this machine. */
export interface Device {
  id: string;
  label: string;
  t3: T3Port;
  shell: ShellState;
  clones?: ReadonlyMap<string, any>;
}

/** The whole picture across every server that's up. */
export function devicesSummary(devices: readonly Device[]): WatchSummary {
  const up = devices.filter((device) => device.t3.connected && device.shell.ready);
  return watchSummary(up.flatMap((device) => watchThreads(device.shell.threads.values())), up.length > 0);
}

export interface ServerDeps {
  store: Store;
  devices: Device[];
  log: (message: string) => void;
  pushEnabled: boolean;
}

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.status = status;
    this.code = code;
  }
}

async function readJson(request: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "body_too_large");
    chunks.push(chunk as Buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "invalid_json");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "invalid_json");
  return parsed;
}

/** Hidden folders are never browsable or addable, including `..` and anything inside a hidden folder. */
const hasHiddenSegment = (path: string) => path.split("/").some((segment) => segment.startsWith("."));

const KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Retry keys let a send survive a lost reply without being delivered twice. */
function requireKey(body: any): string {
  if (typeof body.key !== "string" || !KEY_PATTERN.test(body.key)) throw new HttpError(400, "invalid_key");
  return body.key;
}

function requirePrompt(body: any): string {
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) throw new HttpError(400, "empty_text", "Say or type something first");
  if (text.length > MAX_MESSAGE_INPUT_CHARS) throw new HttpError(413, "text_too_long", "That's too long for the watch");
  return text;
}

function requireModelChoice(value: any): { instanceId: string; model: string } {
  if (typeof value?.instanceId !== "string" || typeof value?.model !== "string") throw new HttpError(400, "invalid_model");
  return { instanceId: value.instanceId, model: value.model };
}

/** T3 explains its refusals, like a provider that can't switch mid-run. Show that, not "failed". */
function t3FailureMessage(error: Error): string {
  if (!(error instanceof T3RpcError)) return "T3 request failed";
  const causes = [...error.message.matchAll(/"(?:cause|message)":"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1]!);
  const useful = causes.findLast((cause) => cause.length > 0 && cause.length < 200);
  return useful ?? "T3 refused that";
}

function bearer(request: http.IncomingMessage): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? "");
  return match ? match[1]! : null;
}

export function createServer(deps: ServerDeps): http.Server {
  const { store, devices, log } = deps;
  const primary = devices[0]!;

  const isUp = (device: Device) => device.t3.connected && device.shell.ready;
  const deviceInfo = (device: Device) => ({ id: device.id, label: device.label, connected: isUp(device) });

  // Ids are unique across servers, so a thread or project says where it lives. Unknown ids go to the
  // first server, which answers them as stale.
  const deviceForThread = (threadId: string) => devices.find((device) => device.shell.threads.has(threadId)) ?? primary;
  const deviceForProject = (projectId: string) => devices.find((device) => device.shell.projects.has(projectId)) ?? null;
  const deviceById = (id: unknown): Device => {
    if (id === undefined || id === null) return primary;
    const device = devices.find((candidate) => candidate.id === id);
    if (!device) throw new HttpError(404, "device_gone", "That device isn't connected to the helper");
    return device;
  };

  // Only used for names and model lists, and the thread screen polls, so a short cache is plenty.
  const configCache = new Map<string, { at: number; value: any }>();
  const getConfig = async (device: Device): Promise<any> => {
    const cached = configCache.get(device.id);
    if (cached && Date.now() - cached.at < 60_000) return cached.value;
    const value = await device.t3.getConfig();
    configCache.set(device.id, { at: Date.now(), value });
    return value;
  };
  const getProviders = async (device: Device): Promise<any[]> => (await getConfig(device)).providers ?? [];

  // The limits in T3's snapshot can be minutes old, so opening the screen asks for a new reading, at
  // most every few minutes. A slow refresh keeps going, and the screen's next poll picks it up.
  const usageRefreshedAt = new Map<string, number>();
  const refreshUsageIfDue = async (device: Device): Promise<void> => {
    if (Date.now() - (usageRefreshedAt.get(device.id) ?? 0) < USAGE_REFRESH_MS) return;
    usageRefreshedAt.set(device.id, Date.now());
    const refresh = device.t3.refreshProviders().then(
      () => void configCache.delete(device.id),
      (error: Error) => log(`usage refresh failed on ${device.label}: ${error.message.slice(0, 200)}`),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([refresh, new Promise((resolve) => (timer = setTimeout(resolve, USAGE_REFRESH_WAIT_MS)))]);
    clearTimeout(timer);
  };

  // An open thread screen polls, and a thread can be hundreds of KB. Only re-read when it changed.
  let displayCache: { id: string; version: unknown; value: any } | null = null;
  const readThreadForDisplay = async (device: Device, thread: any): Promise<any> => {
    if (displayCache?.id === thread.id && displayCache.version === thread.updatedAt) return displayCache.value;
    const value = await device.t3.getThreadProjection(thread.id);
    displayCache = { id: thread.id, version: thread.updatedAt, value };
    return value;
  };

  const requireAuth = (request: http.IncomingMessage): string => {
    const token = bearer(request);
    if (!token || !store.isAuthorized(token)) throw new HttpError(401, "unauthorized");
    return token;
  };

  const requireT3 = (device: Device = primary) => {
    if (!device.t3.connected) throw new HttpError(503, "t3_offline", `${device.label} is unreachable`);
  };

  const route = async (request: http.IncomingMessage): Promise<{ status?: number; body: unknown }> => {
    let url: URL;
    try {
      url = new URL(request.url ?? "/", "http://helper");
    } catch {
      throw new HttpError(400, "invalid_url");
    }
    const path = url.pathname;
    const method = request.method ?? "GET";

    if (method === "GET" && path === "/v1/health") return { body: { ok: true } };

    if (method === "POST" && path === "/v1/pair") {
      const body = await readJson(request);
      if (typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) throw new HttpError(400, "invalid_code");
      const label = typeof body.label === "string" ? body.label : "Apple Watch";
      const hadCode = store.hasActivePairingCode();
      const token = store.redeemPairingCode(body.code, label);
      if (!token) {
        // A code that keeps getting cancelled means someone else is trying codes against this helper.
        if (hadCode) log(store.hasActivePairingCode() ? "wrong pairing code" : "pairing code cancelled after too many wrong tries");
        throw new HttpError(401, "invalid_code");
      }
      log(`paired device "${label.slice(0, 60)}"`);
      return { body: { token } };
    }

    const deviceToken = requireAuth(request);

    if (method === "GET" && path === "/v1/status") {
      const many = devices.length > 1;
      const up = devices.filter(isUp);
      const threads = up.flatMap((device) => {
        const label = many ? device.label : undefined;
        return watchThreads(device.shell.threads.values()).map((row) => (label ? { ...row, device: label } : row));
      });
      return {
        body: {
          connected: up.length > 0,
          pushEnabled: deps.pushEnabled,
          threads: mergeWatchThreads(threads),
          devices: devices.map(deviceInfo),
        },
      };
    }

    if (method === "GET" && path === "/v1/summary") {
      return { body: devicesSummary(devices) };
    }

    if (method === "POST" && path === "/v1/widget-push-token") {
      const body = await readJson(request);
      if (typeof body.token !== "string" || !/^[0-9a-fA-F]{32,200}$/.test(body.token)) {
        throw new HttpError(400, "invalid_push_token");
      }
      store.setWidgetPushToken(deviceToken, body.token);
      return { body: { ok: true } };
    }

    if (method === "POST" && path === "/v1/push-token") {
      const body = await readJson(request);
      if (typeof body.token !== "string" || !/^[0-9a-fA-F]{32,200}$/.test(body.token)) {
        throw new HttpError(400, "invalid_push_token");
      }
      store.setPushToken(deviceToken, body.token);
      return { body: { ok: true } };
    }

    const match = /^\/v1\/threads\/([^/]+)\/requests\/([^/]+)(\/respond)?$/.exec(path);
    if (match) {
      const threadId = decodeURIComponent(match[1]!);
      const requestId = decodeURIComponent(match[2]!);
      const responding = match[3] !== undefined;
      const device = deviceForThread(threadId);
      const { t3 } = device;
      if (method === "GET" && !responding) {
        requireT3(device);
        const detail = approvalDetail(await t3.getThreadProjection(threadId), threadId, requestId);
        if (!detail) throw new HttpError(409, "not_pending", "This request is no longer waiting");
        return { body: detail };
      }
      if (method === "POST" && responding) {
        const body = await readJson(request);
        // Session-wide and permanent grants stay on the phone on purpose.
        if (body.decision !== "accept" && body.decision !== "decline") throw new HttpError(400, "invalid_decision");
        requireT3(device);
        // Re-read at the moment of the tap: the request may have been answered elsewhere.
        const detail = approvalDetail(await t3.getThreadProjection(threadId), threadId, requestId);
        if (!detail) throw new HttpError(409, "not_pending", "This request is no longer waiting");
        if (body.decision === "accept" && !detail.canApprove) {
          throw new HttpError(403, "phone_required", detail.blockedReason ?? "Review on your phone");
        }
        await t3.respondToApproval(threadId, requestId, body.decision);
        log(`${body.decision} ${detail.kind} request ${requestId} on thread ${threadId}`);
        return { body: { ok: true } };
      }
    }

    if (method === "GET" && path === "/v1/devices") {
      return { body: { devices: devices.map(deviceInfo) } };
    }

    if (method === "GET" && path === "/v1/projects") {
      const groups = await Promise.all(
        devices.map(async (device) => {
          if (!isUp(device)) return { device: deviceInfo(device), projects: [] };
          const scratchId = await device.t3.ensureScratchProject().catch(() => null);
          return {
            device: deviceInfo(device),
            projects: projectRows(device.shell.projects.values(), [...device.shell.threads.values()], scratchId, device.clones),
          };
        }),
      );
      return { body: { groups } };
    }

    const projectThreadsMatch = /^\/v1\/projects\/([^/]+)\/threads$/.exec(path);
    if (projectThreadsMatch && method === "GET") {
      const projectId = decodeURIComponent(projectThreadsMatch[1]!);
      const device = deviceForProject(projectId);
      if (!device) throw new HttpError(404, "project_gone", "This project is gone");
      return { body: { deviceId: device.id, threads: projectThreads(device.shell.threads.values(), projectId) } };
    }

    if (method === "GET" && path === "/v1/usage") {
      const up = devices.filter(isUp);
      if (up.length === 0) throw new HttpError(503, "t3_offline", "T3 is unreachable");
      const many = devices.length > 1;
      const groups = await Promise.all(
        up.map(async (device) => {
          await refreshUsageIfDue(device);
          return usageRows(await getProviders(device)).map((row) => ({
            ...row,
            id: `${device.id}/${row.instanceId}`,
            device: many ? device.label : null,
          }));
        }),
      );
      return { body: { providers: groups.flat() } };
    }

    if (method === "GET" && path === "/v1/folders") {
      const device = deviceById(url.searchParams.get("device"));
      requireT3(device);
      const requested = url.searchParams.get("path") || "~";
      if (hasHiddenSegment(requested)) throw new HttpError(400, "invalid_folder");
      const partialPath = requested === "~" || requested.endsWith("/") ? requested : `${requested}/`;
      const result = await device.t3.browseFolders(partialPath);
      const parent = dirname(result.parentPath);
      return {
        body: {
          path: result.parentPath,
          parent: parent === result.parentPath ? null : parent,
          folders: result.entries.filter((entry) => !entry.name.startsWith(".")).slice(0, 100).map((entry) => ({ name: entry.name, path: entry.fullPath })),
        },
      };
    }

    if (method === "POST" && path === "/v1/repositories/lookup") {
      const body = await readJson(request);
      const device = deviceById(body.deviceId);
      requireT3(device);
      const repository = parseRepository(typeof body.repository === "string" ? body.repository : "");
      if (!repository) throw new HttpError(400, "invalid_repository", "Use the form owner/repo");
      // Checks it exists and that this device can see it, before anything lands on disk.
      const found = await device.t3.lookupRepository(CLONE_PROVIDER, repository);
      return { body: { repository: found.nameWithOwner } };
    }

    if (method === "POST" && path === "/v1/projects") {
      const body = await readJson(request);
      const device = deviceById(body.deviceId);
      requireT3(device);
      if (body.kind === "new") {
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name || name.length > 200) throw new HttpError(400, "invalid_name", "Give the project a name");
        const created = await device.t3.createNamedProject(name);
        log(`created project ${created.projectId} on ${device.label}`);
        // The project exists either way, so a failed first commit is a note, not a failure.
        return { body: { projectId: created.projectId, note: created.commitError ?? null } };
      }
      if (body.kind === "folder") {
        const key = requireKey(body);
        const folder = typeof body.path === "string" ? body.path.trim() : "";
        if (!folder.startsWith("/") || folder.includes("\0") || folder.length > 1024 || hasHiddenSegment(folder)) {
          throw new HttpError(400, "invalid_folder");
        }
        const title = basename(folder) || folder;
        await device.t3.addProjectFolder(key, title, folder);
        log(`added folder as project ${key} on ${device.label}`);
        return { body: { projectId: key, note: null } };
      }
      if (body.kind === "clone") {
        const key = requireKey(body);
        const repository = parseRepository(typeof body.repository === "string" ? body.repository : "");
        if (!repository) throw new HttpError(400, "invalid_repository", "Use the form owner/repo");
        const config = await getConfig(device);
        if (!config.newProjectsRoot) throw new HttpError(409, "no_projects_root", "This device has no projects folder");
        const name = repository.split("/")[1]!;
        await device.t3.startClone({
          key,
          title: name,
          provider: CLONE_PROVIDER,
          repository,
          destinationPath: `${String(config.newProjectsRoot).replace(/\/+$/, "")}/${name}`,
        });
        log(`started clone of ${repository} as project ${key} on ${device.label}`);
        return { body: { projectId: key, note: null } };
      }
      throw new HttpError(400, "invalid_kind");
    }

    const threadMatch = /^\/v1\/threads\/([^/]+)$/.exec(path);
    if (threadMatch && method === "GET") {
      const threadId = decodeURIComponent(threadMatch[1]!);
      const device = deviceForThread(threadId);
      const thread = device.shell.threads.get(threadId);
      if (!thread) throw new HttpError(404, "thread_gone", "This thread is gone");
      // Names and text are niceties: a hiccup reading them shouldn't stop the thread from opening.
      const [providers, projection] = await Promise.all([
        getProviders(device).catch(() => []),
        readThreadForDisplay(device, thread).catch(() => null),
      ]);
      return { body: threadDetail(thread, providers, projection) };
    }

    if (method === "POST" && path === "/v1/threads") {
      const body = await readJson(request);
      const key = requireKey(body);
      const text = requirePrompt(body);
      if (typeof body.projectId !== "string") throw new HttpError(400, "invalid_project");
      if (!WATCH_RUNTIME_MODES.includes(body.runtimeMode)) throw new HttpError(400, "invalid_runtime_mode");
      const choice = requireModelChoice(body.model);
      const device = deviceById(body.deviceId);
      requireT3(device);
      const { t3, shell } = device;
      const config = await getConfig(device);
      const scratchId = await t3.ensureScratchProject();
      const project = shell.projects.get(body.projectId);
      if (body.projectId !== scratchId && !project) throw new HttpError(404, "project_gone", "This project is gone");
      if (project && (project.defaultThreadEnvMode ?? config.settings?.defaultThreadEnvMode) === "worktree") {
        throw new HttpError(409, "needs_worktree", "This project starts threads in worktrees. Use your phone.");
      }
      const modelSelection = selectionForChoice(choice, null, config.providers ?? []);
      if (!modelSelection) throw new HttpError(409, "model_unavailable", "That model isn't available right now");
      const result = await t3.launchThread({ key, projectId: body.projectId, text, modelSelection, runtimeMode: body.runtimeMode });
      log(`started thread ${result?.threadId} in project ${body.projectId} (${body.runtimeMode}, ${choice.model}, ${text.length} chars)`);
      return { body: { threadId: result?.threadId } };
    }

    if (method === "GET" && path === "/v1/new-thread/options") {
      const device = deviceById(url.searchParams.get("device"));
      requireT3(device);
      const { t3, shell } = device;
      const config = await getConfig(device);
      const providers: any[] = config.providers ?? [];
      const scratchId = await t3.ensureScratchProject();
      const threads = [...shell.threads.values()];
      const defaultModelFor = (project: any | null) => {
        const model = resolveDefaultModel({
          projectDefault: project?.defaultModelSelection,
          settingsDefault: config.settings?.defaultModelSelection,
          threads,
          // Scratch threads are unrelated one-offs, so their last model says nothing about the next.
          projectId: project?.id,
          providers,
        });
        return model ? { instanceId: model.instanceId, model: model.model } : null;
      };
      const configured = config.settings?.defaultRuntimeMode;
      return {
        body: {
          projects: watchProjects(shell.projects.values(), threads, scratchId, defaultModelFor),
          groups: modelGroups(providers),
          defaultRuntimeMode: WATCH_RUNTIME_MODES.includes(configured) ? configured : "approval-required",
        },
      };
    }

    const messageMatch = /^\/v1\/threads\/([^/]+)\/messages$/.exec(path);
    if (messageMatch && method === "POST") {
      const threadId = decodeURIComponent(messageMatch[1]!);
      const body = await readJson(request);
      const key = requireKey(body);
      const text = requirePrompt(body);
      const device = deviceForThread(threadId);
      requireT3(device);
      const thread = device.shell.threads.get(threadId);
      if (!thread) throw new HttpError(404, "thread_gone", "This thread is gone");
      const blocked = sendBlockedReason(thread);
      if (blocked) throw new HttpError(409, "cannot_send", blocked);
      await device.t3.sendMessage(threadId, key, text);
      // Lengths and ids only: prompts don't belong in a log.
      log(`sent message to thread ${threadId} (${thread.runtimeMode}, ${text.length} chars)`);
      return { body: { ok: true } };
    }

    const modelMatch = /^\/v1\/threads\/([^/]+)\/model(s)?$/.exec(path);
    if (modelMatch) {
      const threadId = decodeURIComponent(modelMatch[1]!);
      const wantsList = modelMatch[2] !== undefined;
      const device = deviceForThread(threadId);
      const { t3, shell } = device;
      if (wantsList && method === "GET") {
        requireT3(device);
        const thread = shell.threads.get(threadId);
        if (!thread) throw new HttpError(404, "thread_gone", "This thread is gone");
        const canSwitch = providerSwitchAllowed(await t3.getThreadProjection(threadId));
        const current = thread.modelSelection;
        return {
          body: {
            current: { instanceId: current?.instanceId, model: current?.model },
            canSwitchProvider: canSwitch,
            groups: modelGroups(await getProviders(device), canSwitch ? undefined : current?.instanceId),
          },
        };
      }
      if (!wantsList && method === "POST") {
        const body = await readJson(request);
        const choice = requireModelChoice(body);
        requireT3(device);
        const thread = shell.threads.get(threadId);
        if (!thread) throw new HttpError(404, "thread_gone", "This thread is gone");
        if (isSubagent(thread)) throw new HttpError(409, "subagent_model", "Change a subagent's model on your phone");
        const current = thread.modelSelection;
        if (choice.instanceId !== current?.instanceId && !providerSwitchAllowed(await t3.getThreadProjection(threadId))) {
          throw new HttpError(409, "provider_locked", "This thread can't change provider right now");
        }
        const selection = selectionForChoice(choice, current, await getProviders(device));
        if (!selection) throw new HttpError(409, "model_unavailable", "That model isn't available right now");
        await t3.setModel(threadId, selection);
        log(`changed model on thread ${threadId} to ${choice.instanceId}/${choice.model}`);
        return { body: { ok: true } };
      }
    }

    const accessMatch = /^\/v1\/threads\/([^/]+)\/access$/.exec(path);
    if (accessMatch) {
      const threadId = decodeURIComponent(accessMatch[1]!);
      const device = deviceForThread(threadId);
      const thread = () => {
        const found = device.shell.threads.get(threadId);
        if (!found) throw new HttpError(404, "thread_gone", "This thread is gone");
        if (isSubagent(found)) throw new HttpError(409, "subagent_access", "Change a subagent's access on your phone");
        return found;
      };
      if (method === "GET") {
        requireT3(device);
        const found = thread();
        return { body: threadAccess(found, await getProviders(device)) };
      }
      if (method === "POST") {
        const body = await readJson(request);
        if (!isAccessMode(body.mode)) throw new HttpError(400, "invalid_mode");
        requireT3(device);
        const found = thread();
        if (found.runtimeMode === body.mode) return { body: { ok: true } };
        if (!accessModeAllowed(found, await getProviders(device), body.mode)) {
          throw new HttpError(409, "mode_unsupported", `This model can't use ${accessLabel(body.mode)}`);
        }
        await device.t3.setRuntimeMode(threadId, body.mode);
        log(`changed access on thread ${threadId} from ${found.runtimeMode} to ${body.mode}`);
        return { body: { ok: true } };
      }
    }

    const questionMatch = /^\/v1\/threads\/([^/]+)\/questions\/([^/]+)(\/answer)?$/.exec(path);
    if (questionMatch) {
      const threadId = decodeURIComponent(questionMatch[1]!);
      const requestId = decodeURIComponent(questionMatch[2]!);
      const answering = questionMatch[3] !== undefined;
      const device = deviceForThread(threadId);
      const { t3 } = device;
      if (method === "GET" && !answering) {
        requireT3(device);
        const detail = questionDetail(await t3.getThreadProjection(threadId), threadId, requestId);
        if (!detail) throw new HttpError(409, "not_pending", "This question is no longer waiting");
        return { body: detail };
      }
      if (method === "POST" && answering) {
        const body = await readJson(request);
        requireT3(device);
        // Re-read at the moment of the tap: the question may have been answered elsewhere.
        const projection = await t3.getThreadProjection(threadId);
        const detail = questionDetail(projection, threadId, requestId);
        if (!detail) throw new HttpError(409, "not_pending", "This question is no longer waiting");
        if (!detail.canAnswer) throw new HttpError(403, "phone_required", detail.blockedReason ?? "Answer on your phone");
        const answers = answersFromSelections(projection, requestId, body.selections);
        if (!answers) throw new HttpError(400, "invalid_selections", "Choose one option for each question");
        await t3.answerQuestion(threadId, requestId, answers);
        log(`answered question ${requestId} on thread ${threadId}`);
        return { body: { ok: true } };
      }
    }

    const stopMatch = /^\/v1\/threads\/([^/]+)\/stop$/.exec(path);
    if (stopMatch && method === "POST") {
      const threadId = decodeURIComponent(stopMatch[1]!);
      const device = deviceForThread(threadId);
      requireT3(device);
      if (!canStop(device.shell.threads.get(threadId))) {
        throw new HttpError(409, "not_running", "This thread isn't running");
      }
      await device.t3.stopThread(threadId);
      log(`stopped thread ${threadId}`);
      return { body: { ok: true } };
    }

    throw new HttpError(404, "not_found");
  };

  return http.createServer((request, response) => {
    route(request).then(
      ({ status, body }) => {
        response.writeHead(status ?? 200, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(JSON.stringify(body));
      },
      (error) => {
        const known = error instanceof HttpError;
        if (!known) log(`request failed: ${request.method} ${(request.url ?? "").split("?")[0]!.slice(0, 200)}: ${error.message}`);
        response.writeHead(known ? error.status : 502, { "content-type": "application/json" });
        response.end(
          JSON.stringify(
            known ? { error: error.code, message: error.message } : { error: "upstream_failed", message: t3FailureMessage(error) },
          ),
        );
      },
    );
  });
}
