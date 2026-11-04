// Minimal client for T3 Code's Effect RPC WebSocket (JSON frames). Only the calls the watch needs.
import { randomUUID } from "node:crypto";

export const ORCHESTRATION_PROTOCOL = 2;
const PING_MS = 15_000;
const PING_TIMEOUT_MS = 45_000;
const CALL_TIMEOUT_MS = 20_000;
const MAX_BACKOFF_MS = 30_000;

export type ShellItem = { kind: string; [key: string]: any };

export interface SocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: any) => void): void;
}

export interface T3ClientOptions {
  baseUrl: string;
  token: string;
  onShellItem: (item: ShellItem) => void;
  /** Latest state of every clone, for showing progress and failures next to the project. */
  onCloneSnapshots?: (snapshots: any[]) => void;
  onConnectionChange?: (connected: boolean, detail?: string) => void;
  log?: (message: string) => void;
  fetchFn?: typeof fetch;
  socketFactory?: (url: string) => SocketLike;
}

interface Pending {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class T3RpcError extends Error {}

export class T3Client {
  private options: T3ClientOptions;
  private socket: SocketLike | null = null;
  private nextId = 1;
  private pending = new Map<string, Pending>();
  private shellRequestId: string | null = null;
  private cloneRequestId: string | null = null;
  private lastInboundAt = 0;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffMs = 1_000;
  private stopped = false;
  connected = false;

  constructor(options: T3ClientOptions) {
    this.options = options;
  }

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.teardown("stopped");
  }

  getThreadProjection(threadId: string): Promise<any> {
    return this.call("orchestration.getThreadProjection", { threadId });
  }

  respondToApproval(threadId: string, requestId: string, decision: "accept" | "decline"): Promise<any> {
    return this.call("orchestration.dispatchCommand", {
      type: "runtime-request.respond",
      commandId: randomUUID(),
      threadId,
      requestId,
      decision,
    });
  }

  answerQuestion(threadId: string, requestId: string, answers: Record<string, string>): Promise<any> {
    return this.call("orchestration.dispatchCommand", {
      type: "runtime-request.respond",
      commandId: randomUUID(),
      threadId,
      requestId,
      answers,
    });
  }

  /** Also stops any delegated tasks under the thread: that's the server's default. */
  stopThread(threadId: string): Promise<any> {
    return this.call("orchestration.dispatchCommand", {
      type: "thread.stop",
      commandId: randomUUID(),
      threadId,
    });
  }

  getConfig(): Promise<any> {
    return this.call("server.getConfig", {});
  }

  /** The always-available project for work with no repo. Idempotent on the server. */
  async ensureScratchProject(): Promise<string> {
    return (await this.call("projects.ensureScratch", {})).projectId;
  }

  /**
   * Same command the phone sends. "auto" lets the server steer or queue if a run is active. The key
   * doubles as the command id, so retrying a send after a lost reply can't deliver it twice.
   */
  sendMessage(threadId: string, key: string, text: string): Promise<any> {
    return this.call("orchestration.dispatchCommand", {
      type: "message.dispatch",
      commandId: key,
      createdBy: "user",
      creationSource: "mobile",
      threadId,
      messageId: key,
      text,
      attachments: [],
      deliveryIntent: "auto",
      dispatchMode: { type: "start_immediately" },
    });
  }

  setModel(threadId: string, modelSelection: unknown): Promise<any> {
    return this.call("orchestration.dispatchCommand", {
      type: "thread.model-selection.set",
      commandId: randomUUID(),
      threadId,
      modelSelection,
    });
  }

  /** Saved on the thread and read when a turn starts, so a run in progress isn't affected. */
  setRuntimeMode(threadId: string, runtimeMode: string): Promise<any> {
    return this.call("orchestration.dispatchCommand", {
      type: "thread.runtime-mode.set",
      commandId: randomUUID(),
      threadId,
      runtimeMode,
    });
  }

  /** Re-reads each provider, usage limits included. Takes seconds, so callers shouldn't wait long. */
  refreshProviders(): Promise<any> {
    return this.call("server.refreshProviders", {});
  }

  launchThread(input: { key: string; projectId: string; text: string; modelSelection: unknown; runtimeMode: string }): Promise<any> {
    return this.call("orchestration.launchThread", {
      commandId: input.key,
      creationSource: "mobile",
      projectId: input.projectId,
      title: titleFromPrompt(input.text),
      generateTitle: true,
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimeMode,
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      initialMessage: { messageId: input.key, text: input.text, attachments: [] },
    });
  }

  /** Makes a folder under the server's projects root, with a git repo and first commit. */
  createNamedProject(name: string): Promise<{ projectId: string; workspaceRoot: string; commitError?: string }> {
    return this.call("projects.createNew", { name });
  }

  /** The key doubles as the ids, so retrying after a lost reply can't add the folder twice. */
  addProjectFolder(key: string, title: string, workspaceRoot: string): Promise<any> {
    return this.call("projects.mutate", { type: "project.create", commandId: key, projectId: key, title, workspaceRoot });
  }

  browseFolders(partialPath: string): Promise<{ parentPath: string; entries: { name: string; fullPath: string }[] }> {
    return this.call("filesystem.browse", { partialPath });
  }

  lookupRepository(provider: string, repository: string): Promise<{ provider: string; nameWithOwner: string; url: string; sshUrl: string }> {
    return this.call("sourceControl.lookupRepository", { provider, repository });
  }

  /** Returns once the project exists. The clone carries on in the background. */
  startClone(input: { key: string; title: string; provider: string; repository: string; destinationPath: string }): Promise<any> {
    return this.call("projectClone.start", {
      projectId: input.key,
      title: input.title,
      createdAt: new Date().toISOString(),
      provider: input.provider,
      repository: input.repository,
      destinationPath: input.destinationPath,
    });
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    try {
      const ticket = await this.issueTicket();
      if (this.stopped) return;
      const url = new URL("/ws", this.options.baseUrl);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("orchestrationProtocol", String(ORCHESTRATION_PROTOCOL));
      url.searchParams.set("wsTicket", ticket);
      const factory = this.options.socketFactory ?? ((u: string) => new WebSocket(u) as unknown as SocketLike);
      const socket = factory(url.toString());
      this.socket = socket;
      socket.addEventListener("open", () => {
        if (socket !== this.socket) return;
        this.onOpen();
      });
      socket.addEventListener("message", (event) => {
        if (socket !== this.socket) return;
        this.onFrame(String(event.data));
      });
      socket.addEventListener("close", (event) => {
        if (socket !== this.socket) return;
        this.onLost(`socket closed (${event?.code ?? "?"})`);
      });
      socket.addEventListener("error", () => {
        if (socket !== this.socket) return;
        this.onLost("socket error");
      });
    } catch (error) {
      this.onLost((error as Error).message);
    }
  }

  private async issueTicket(): Promise<string> {
    const fetchFn = this.options.fetchFn ?? fetch;
    const response = await fetchFn(new URL("/api/auth/websocket-ticket/rpc", this.options.baseUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${this.options.token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`websocket ticket request failed (HTTP ${response.status})`);
    const body = (await response.json()) as { ticket?: string };
    if (!body.ticket) throw new Error("websocket ticket response had no ticket");
    return body.ticket;
  }

  private onOpen(): void {
    this.connected = true;
    this.backoffMs = 1_000;
    this.lastInboundAt = Date.now();
    this.options.onConnectionChange?.(true);
    this.pingTimer = setInterval(() => {
      if (Date.now() - this.lastInboundAt > PING_TIMEOUT_MS) {
        this.onLost("ping timeout");
        return;
      }
      this.sendRaw({ _tag: "Ping" });
    }, PING_MS);
    this.pingTimer.unref?.();
    this.shellRequestId = this.sendRequest("orchestration.subscribeShell", {});
    if (this.options.onCloneSnapshots) this.cloneRequestId = this.sendRequest("subscribeProjectClones", {});
  }

  private onFrame(text: string): void {
    this.lastInboundAt = Date.now();
    let decoded: unknown;
    try {
      decoded = JSON.parse(text);
    } catch {
      this.options.log?.("ignored a non-JSON frame");
      return;
    }
    for (const message of Array.isArray(decoded) ? decoded : [decoded]) this.onMessage(message as any);
  }

  private onMessage(message: any): void {
    switch (message?._tag) {
      case "Chunk": {
        // Streams stall until acknowledged.
        this.sendRaw({ _tag: "Ack", requestId: message.requestId });
        if (message.requestId === this.shellRequestId) {
          for (const item of message.values ?? []) this.options.onShellItem(item);
        } else if (message.requestId === this.cloneRequestId) {
          for (const snapshots of message.values ?? []) this.options.onCloneSnapshots?.(snapshots);
        }
        return;
      }
      case "Exit": {
        if (message.requestId === this.shellRequestId) {
          this.onLost(`shell subscription ended: ${describeExit(message.exit)}`);
          return;
        }
        // Progress is a nicety. Losing it (say, an older server) shouldn't drop the connection.
        if (message.requestId === this.cloneRequestId) {
          this.cloneRequestId = null;
          return;
        }
        const pending = this.pending.get(message.requestId);
        if (!pending) return;
        this.pending.delete(message.requestId);
        clearTimeout(pending.timer);
        if (message.exit?._tag === "Success") pending.resolve(message.exit.value);
        else pending.reject(new T3RpcError(describeExit(message.exit)));
        return;
      }
      case "Defect":
        this.onLost(`server defect: ${JSON.stringify(message.defect)?.slice(0, 300)}`);
        return;
      case "ClientProtocolError":
        this.onLost("client protocol error");
        return;
      default:
        return; // Pong and anything newer.
    }
  }

  private call(tag: string, payload: unknown): Promise<any> {
    if (!this.connected) return Promise.reject(new T3RpcError("not connected to T3 server"));
    return new Promise((resolve, reject) => {
      const id = this.sendRequest(tag, payload);
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new T3RpcError(`${tag} timed out`));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  private sendRequest(tag: string, payload: unknown): string {
    const id = String(this.nextId++);
    this.sendRaw({ _tag: "Request", id, tag, payload, headers: [] });
    return id;
  }

  private sendRaw(message: unknown): void {
    try {
      this.socket?.send(JSON.stringify(message));
    } catch (error) {
      this.onLost(`send failed: ${(error as Error).message}`);
    }
  }

  private onLost(detail: string): void {
    this.teardown(detail);
    if (this.stopped) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    this.options.log?.(`T3 connection lost (${detail}); retrying in ${delay} ms`);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.connect(), delay);
    this.reconnectTimer.unref?.();
  }

  private teardown(detail: string): void {
    const wasConnected = this.connected;
    this.connected = false;
    this.shellRequestId = null;
    this.cloneRequestId = null;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close();
    } catch {
      // Already closed.
    }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new T3RpcError(`connection lost: ${detail}`));
    }
    this.pending.clear();
    if (wasConnected) this.options.onConnectionChange?.(false, detail);
  }
}

function titleFromPrompt(text: string): string {
  const line = text.trim().split("\n")[0]!.trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function describeExit(exit: any): string {
  const text = JSON.stringify(exit?.cause ?? exit) ?? "unknown failure";
  return text.slice(0, 500);
}
