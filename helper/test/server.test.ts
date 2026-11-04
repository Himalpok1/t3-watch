import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createServer } from "../src/server.ts";
import { T3RpcError } from "../src/t3Client.ts";
import { Store } from "../src/store.ts";
import { ShellState } from "../src/threads.ts";

function pendingProjection(item: any = {}) {
  return {
    thread: { title: "T" },
    runtimeRequests: [{ id: "r1", kind: "command", status: "pending", responseCapability: { type: "live" } }],
    turnItems: [{ type: "approval_request", requestId: "r1", prompt: "ls", ...item }],
  };
}

const CONFIG = {
  newProjectsRoot: "/projects/",
  settings: { defaultRuntimeMode: "full-access", defaultModelSelection: { instanceId: "off", model: "gone" } },
  providers: [
    { instanceId: "off", displayName: "Off", enabled: false, installed: false, status: "disabled", auth: { status: "unknown" }, models: [{ slug: "gone", name: "Gone" }] },
    {
      instanceId: "claude",
      displayName: "Claude",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      models: [
        { slug: "opus", name: "Opus", capabilities: { optionDescriptors: [{ id: "effort", type: "select", options: [{ id: "high" }] }] } },
        { slug: "haiku", name: "Haiku", capabilities: { optionDescriptors: [] } },
      ],
    },
    { instanceId: "codex", displayName: "Codex", enabled: true, installed: true, status: "ready", auth: { status: "authenticated" }, models: [{ slug: "sol", name: "Sol" }] },
  ],
};

async function setup(projection: any = pendingProjection()) {
  const store = new Store(mkdtempSync(join(tmpdir(), "t3watch-")));
  const responses: any[] = [];
  const t3 = {
    connected: true,
    getThreadProjection: async () => projection,
    respondToApproval: async (...args: any[]) => void responses.push(args),
    answerQuestion: async (...args: any[]) => void responses.push(["answer", ...args]),
    stopThread: async (...args: any[]) => void responses.push(["stop", ...args]),
    getConfig: async () => CONFIG,
    ensureScratchProject: async () => "p-scratch",
    sendMessage: async (...args: any[]) => void responses.push(["message", ...args]),
    setModel: async (...args: any[]) => void responses.push(["model", ...args]),
    setRuntimeMode: async (...args: any[]) => void responses.push(["access", ...args]),
    refreshProviders: async () => void responses.push(["refresh"]),
    launchThread: async (input: any) => {
      responses.push(["launch", input]);
      return { threadId: "new-thread" };
    },
    createNamedProject: async (name: string) => {
      responses.push(["new-project", name]);
      return { projectId: "new-project", workspaceRoot: `/projects/${name}` };
    },
    addProjectFolder: async (...args: any[]) => void responses.push(["add-folder", ...args]),
    browseFolders: async (partialPath: string) => {
      responses.push(["browse", partialPath]);
      return {
        parentPath: partialPath === "~" ? "/home/me" : partialPath.replace(/\/$/, "") || "/",
        entries: [{ name: "code", fullPath: "/home/me/code" }, { name: ".cache", fullPath: "/home/me/.cache" }],
      };
    },
    lookupRepository: async (provider: string, repository: string) => {
      responses.push(["lookup", provider, repository]);
      if (repository === "ghost/none") throw new T3RpcError('[{"error":{"message":"Repository not found."}}]');
      return { nameWithOwner: repository };
    },
    startClone: async (input: any) => void responses.push(["clone", input]),
  };
  const shell = new ShellState();
  shell.apply({
    kind: "snapshot",
    snapshot: {
      projects: [
        { id: "p1", title: "Site" },
        { id: "p-archived", title: "Old", archivedAt: "2026-01-01T00:00:00Z" },
        { id: "p-worktree", title: "Worktrees", defaultThreadEnvMode: "worktree" },
      ],
      threads: [
        {
          id: "running",
          projectId: "p1",
          status: "running",
          runtimeMode: "full-access",
          modelSelection: { instanceId: "claude", model: "opus", options: [{ id: "effort", value: "high" }] },
          pendingRuntimeRequest: null,
        },
        { id: "idle", projectId: "p1", status: "completed", runtimeMode: "approval-required", modelSelection: { instanceId: "claude", model: "haiku" }, pendingRuntimeRequest: null },
        { id: "blocked", projectId: "p1", status: "running", runtimeMode: "full-access", pendingRuntimeRequest: { id: "r", kind: "command" } },
        { id: "sub", projectId: "p1", status: "running", runtimeMode: "full-access", lineage: { relationshipToParent: "subagent" }, pendingRuntimeRequest: null },
        { id: "stopping", status: "running", latestRunStopRequested: true, pendingRuntimeRequest: null },
        {
          id: "done",
          title: "Finished",
          status: "completed",
          pendingRuntimeRequest: null,
          latestVisibleMessage: { role: "assistant", text: "x".repeat(4500), updatedAt: "2026-11-04T00:00:00Z" },
        },
      ],
    },
  });
  const server = createServer({ store, devices: [{ id: "local", label: "Linux", shell, t3 }], log: () => {}, pushEnabled: false });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, init: { method?: string; body?: unknown; rawBody?: string; token?: string } = {}) =>
    fetch(base + path, {
      method: init.method ?? (init.body ? "POST" : "GET"),
      ...(init.rawBody ? { body: init.rawBody } : init.body ? { body: JSON.stringify(init.body) } : {}),
      headers: init.token ? { authorization: `Bearer ${init.token}` } : {},
    });
  const pair = async () => {
    const { code } = store.createPairingCode();
    return ((await (await call("/v1/pair", { body: { code } })).json()) as any).token as string;
  };
  return { store, responses, call, pair, t3, close: () => server.close() };
}

const RESPOND = "/v1/threads/t1/requests/r1/respond";

test("every route but health and pair needs a device token", async (t) => {
  const { call, close } = await setup();
  t.after(close);
  assert.equal((await call("/v1/health")).status, 200);
  assert.equal((await call("/v1/status")).status, 401);
  assert.equal((await call("/v1/status", { token: "wrong" })).status, 401);
  assert.equal((await call(RESPOND, { body: { decision: "accept" } })).status, 401);
});

test("pairing codes are one-time and lock after five wrong tries", async (t) => {
  const { store, call, close } = await setup();
  t.after(close);
  const { code } = store.createPairingCode();
  const wrong = code === "000000" ? "000001" : "000000";
  for (let i = 0; i < 5; i++) assert.equal((await call("/v1/pair", { body: { code: wrong } })).status, 401);
  assert.equal((await call("/v1/pair", { body: { code } })).status, 401);

  const second = store.createPairingCode().code;
  assert.equal((await call("/v1/pair", { body: { code: second } })).status, 200);
  assert.equal((await call("/v1/pair", { body: { code: second } })).status, 401);
});

test("approving a pending request reaches T3", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  const token = await pair();
  assert.equal((await call(RESPOND, { token, body: { decision: "accept" } })).status, 200);
  assert.deepEqual(responses, [["t1", "r1", "accept"]]);
});

test("broader grants are refused", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  const token = await pair();
  for (const decision of ["acceptAlways", "acceptForSession", "cancel"]) {
    assert.equal((await call(RESPOND, { token, body: { decision } })).status, 400);
  }
  assert.deepEqual(responses, []);
});

test("a blocked request can be declined but not approved", async (t) => {
  const { pair, call, responses, close } = await setup(pendingProjection({ fullAccessOverride: "provider_check" }));
  t.after(close);
  const token = await pair();
  assert.equal((await call(RESPOND, { token, body: { decision: "accept" } })).status, 403);
  assert.equal((await call(RESPOND, { token, body: { decision: "decline" } })).status, 200);
  assert.deepEqual(responses, [["t1", "r1", "decline"]]);
});

test("a stale tap gets 409 and sends nothing", async (t) => {
  const { pair, call, responses, close } = await setup({ ...pendingProjection(), runtimeRequests: [] });
  t.after(close);
  const token = await pair();
  assert.equal((await call(RESPOND, { token, body: { decision: "accept" } })).status, 409);
  assert.deepEqual(responses, []);
});

test("T3 being offline is a clear 503", async (t) => {
  const { pair, call, t3, close } = await setup();
  t.after(close);
  const token = await pair();
  t3.connected = false;
  assert.equal((await call(RESPOND, { token, body: { decision: "accept" } })).status, 503);
});

function questionProjection(question: any = {}, request: any = {}) {
  return {
    thread: { title: "T" },
    runtimeRequests: [{ id: "q1", kind: "user_input", status: "pending", responseCapability: { type: "live" }, ...request }],
    turnItems: [
      {
        type: "user_input_request",
        requestId: "q1",
        questions: [
          {
            id: "db",
            header: "DB",
            question: "Which?",
            options: [
              { label: "Postgres", description: "a", value: " pg " },
              { label: " SQLite ", description: "b" },
            ],
            ...question,
          },
        ],
      },
    ],
  };
}

const ANSWER = "/v1/threads/t1/questions/q1/answer";

test("question answers are built from the agent's options", async (t) => {
  const { pair, call, responses, close } = await setup(questionProjection());
  t.after(close);
  const token = await pair();
  const detail = (await (await call("/v1/threads/t1/questions/q1", { token })).json()) as any;
  assert.equal(detail.canAnswer, true);
  assert.equal(detail.questions[0].options.length, 2);
  assert.equal(JSON.stringify(detail).includes(" pg "), false, "the watch never needs answer values");

  assert.equal((await call(ANSWER, { token, body: { selections: { db: 0 } } })).status, 200);
  assert.equal((await call(ANSWER, { token, body: { selections: { db: 1 } } })).status, 200);
  assert.deepEqual(responses, [
    ["answer", "t1", "q1", { db: " pg " }],
    ["answer", "t1", "q1", { db: "SQLite" }],
  ]);
});

test("free text and out-of-range choices never reach the agent", async (t) => {
  const { pair, call, responses, close } = await setup(questionProjection());
  t.after(close);
  const token = await pair();
  for (const selections of [{ db: "rm -rf /" }, { db: 2 }, { db: -1 }, { db: 0.5 }, {}, null, "db"]) {
    assert.equal((await call(ANSWER, { token, body: { selections } })).status, 400, JSON.stringify(selections));
  }
  assert.deepEqual(responses, []);
});

for (const [name, question] of [
  ["multi-select", { multiSelect: true }],
  ["typed answers", { options: [] }],
  ["option previews", { options: [{ label: "A", description: "a", preview: "<code>" }] }],
  ["unreviewably long questions", { question: "x".repeat(4001) }],
] as const) {
  test(`${name} stay on the phone`, async (t) => {
    const { pair, call, responses, close } = await setup(questionProjection(question));
    t.after(close);
    const token = await pair();
    const detail = (await (await call("/v1/threads/t1/questions/q1", { token })).json()) as any;
    assert.equal(detail.canAnswer, false);
    assert.ok(detail.blockedReason);
    assert.equal((await call(ANSWER, { token, body: { selections: { db: 0 } } })).status, 403);
    assert.deepEqual(responses, []);
  });
}

test("an answered question gets 409 and an approval can't be answered as a question", async (t) => {
  const { pair, call, responses, close } = await setup(questionProjection({}, { status: "resolved" }));
  t.after(close);
  const token = await pair();
  assert.equal((await call(ANSWER, { token, body: { selections: { db: 0 } } })).status, 409);
  assert.deepEqual(responses, []);

  const approval = await setup();
  t.after(approval.close);
  const approvalToken = await approval.pair();
  assert.equal(
    (await approval.call("/v1/threads/t1/questions/r1/answer", { token: approvalToken, body: { selections: {} } })).status,
    409,
  );
});

test("only running threads can be stopped, and it needs a device token", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  assert.equal((await call("/v1/threads/running/stop", { method: "POST" })).status, 401);
  const token = await pair();
  assert.equal((await call("/v1/threads/done/stop", { token, method: "POST" })).status, 409);
  assert.equal((await call("/v1/threads/stopping/stop", { token, method: "POST" })).status, 409);
  assert.equal((await call("/v1/threads/missing/stop", { token, method: "POST" })).status, 409);
  assert.deepEqual(responses, []);
  assert.equal((await call("/v1/threads/running/stop", { token, method: "POST" })).status, 200);
  assert.deepEqual(responses, [["stop", "running"]]);
});

test("a thread opens to its full latest message, with a device token", async (t) => {
  const { pair, call, close } = await setup();
  t.after(close);
  assert.equal((await call("/v1/threads/done")).status, 401);
  const token = await pair();
  const detail = (await (await call("/v1/threads/done", { token })).json()) as any;
  assert.equal(detail.title, "Finished");
  assert.equal(detail.message.length, 4000);
  assert.equal(detail.truncated, true);
  assert.equal(detail.canStop, false);
  assert.equal((await call("/v1/threads/running", { token })).status, 200);
  assert.equal((await call("/v1/threads/missing", { token })).status, 404);
});

const KEY = "11111111-2222-4333-8444-555555555555";

test("a message reaches T3 with its retry key, and every new route needs a token", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  for (const [path, method] of [
    ["/v1/threads/idle/messages", "POST"],
    ["/v1/threads", "POST"],
    ["/v1/new-thread/options", "GET"],
    ["/v1/threads/idle/models", "GET"],
    ["/v1/threads/idle/model", "POST"],
    ["/v1/threads/idle/access", "GET"],
    ["/v1/threads/idle/access", "POST"],
    ["/v1/usage", "GET"],
  ] as const) {
    assert.equal((await call(path, { method })).status, 401, path);
  }
  const token = await pair();
  assert.equal((await call("/v1/threads/idle/messages", { token, body: { key: KEY, text: "  ship it  " } })).status, 200);
  assert.deepEqual(responses, [["message", "idle", KEY, "ship it"]]);
});

test("messages need a key and real text, and only go where T3 would take them", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  const token = await pair();
  const send = async (thread: string, body: unknown) => (await call(`/v1/threads/${thread}/messages`, { token, body })).status;
  assert.equal(await send("idle", { text: "no key" }), 400);
  assert.equal(await send("idle", { key: "not-a-uuid", text: "x" }), 400);
  assert.equal(await send("idle", { key: KEY, text: "   " }), 400);
  assert.equal(await send("idle", { key: KEY, text: "x".repeat(4001) }), 413);
  assert.equal(await send("missing", { key: KEY, text: "x" }), 404);
  assert.equal(await send("blocked", { key: KEY, text: "x" }), 409, "waiting on an approval");
  assert.equal(await send("sub", { key: KEY, text: "x" }), 409, "subagents take messages from their parent");
  assert.deepEqual(responses, []);
});

test("the thread screen reports mode, model and whether it can take a message", async (t) => {
  const { pair, call, close } = await setup();
  t.after(close);
  const token = await pair();
  const read = async (id: string) => (await (await call(`/v1/threads/${id}`, { token })).json()) as any;
  const running = await read("running");
  assert.equal(running.fullAccess, true);
  assert.equal(running.modelName, "Opus");
  assert.equal(running.canSend, true);
  const blocked = await read("blocked");
  assert.equal(blocked.canSend, false);
  assert.ok(blocked.sendBlockedReason);
  assert.equal((await read("idle")).fullAccess, false);
});

test("changing access goes to T3 once, and only for modes the thread can use", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  const token = await pair();
  const change = async (thread: string, mode: unknown) => (await call(`/v1/threads/${thread}/access`, { token, body: { mode } })).status;
  assert.equal(await change("idle", "root"), 400);
  assert.equal(await change("missing", "auto"), 404);
  assert.equal(await change("sub", "auto"), 409, "subagents stay on the phone");
  assert.equal(await change("idle", "approval-required"), 200, "already there");
  assert.deepEqual(responses, [], "nothing to send");
  assert.equal(await change("idle", "full-access"), 200);
  assert.deepEqual(responses, [["access", "idle", "full-access"]]);
});

test("the access screen says what stepping up means and when a change applies", async (t) => {
  const { pair, call, close } = await setup();
  t.after(close);
  const token = await pair();
  const read = async (id: string) => (await (await call(`/v1/threads/${id}/access`, { token })).json()) as any;
  const idle = await read("idle");
  assert.equal(idle.current, "approval-required");
  assert.deepEqual(
    idle.modes.map((mode: any) => [mode.mode, mode.raises]),
    [["approval-required", false], ["auto-accept-edits", true], ["auto", true], ["full-access", true]],
  );
  assert.doesNotMatch(idle.note, /keeps/);
  const running = await read("running");
  assert.equal(running.modes.some((mode: any) => mode.raises), false, "already at the most access");
  assert.match(running.note, /keeps its current access/);
  const detail = (await (await call("/v1/threads/idle", { token })).json()) as any;
  assert.equal(detail.accessLabel, "Supervised");
  assert.equal(detail.canChangeAccess, true);
  assert.equal(((await (await call("/v1/threads/sub", { token })).json()) as any).canChangeAccess, false);
});

test("usage refreshes at most every few minutes and lists enabled providers", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  const token = await pair();
  const read = async () => (await (await call("/v1/usage", { token })).json()) as any;
  const first = await read();
  await read();
  assert.deepEqual(responses, [["refresh"]]);
  assert.deepEqual(first.providers.map((row: any) => row.id), ["local/claude", "local/codex"], "enabled only");
});

test("new thread options skip disabled providers and archived projects", async (t) => {
  const { pair, call, close } = await setup();
  t.after(close);
  const token = await pair();
  const options = (await (await call("/v1/new-thread/options", { token })).json()) as any;
  assert.deepEqual(options.groups.map((group: any) => group.instanceId), ["claude", "codex"]);
  assert.equal(options.projects[0].scratch, true);
  assert.equal(options.projects.some((project: any) => project.id === "p-archived"), false);
  // T3's configured default is on a disabled provider, so a usable model is chosen instead.
  assert.equal(options.projects[0].defaultModel.instanceId, "claude");
  assert.equal(options.defaultRuntimeMode, "full-access");
});

test("starting a thread validates everything before launching", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  const token = await pair();
  const start = async (over: any) =>
    (await call("/v1/threads", {
      token,
      body: { key: KEY, projectId: "p1", text: "fix it", runtimeMode: "approval-required", model: { instanceId: "claude", model: "haiku" }, ...over },
    })).status;
  assert.equal(await start({ key: undefined }), 400);
  assert.equal(await start({ text: "" }), 400);
  assert.equal(await start({ runtimeMode: "auto" }), 400);
  assert.equal(await start({ projectId: "nope" }), 404);
  assert.equal(await start({ projectId: "p-worktree" }), 409);
  assert.equal(await start({ model: { instanceId: "off", model: "gone" } }), 409);
  assert.equal(await start({ model: { instanceId: "claude", model: "made-up" } }), 409);
  assert.deepEqual(responses, []);

  assert.equal(await start({}), 200);
  assert.equal(await start({ projectId: "p-scratch", runtimeMode: "full-access" }), 200);
  assert.equal(responses[0][1].projectId, "p1");
  assert.deepEqual(responses[0][1].modelSelection, { instanceId: "claude", model: "haiku" });
  assert.equal(responses[1][1].projectId, "p-scratch");
});

test("changing model keeps valid settings, drops the rest, and respects the provider lock", async (t) => {
  // No session and past runs with no resumable provider thread: T3 wouldn't allow a handoff.
  const { pair, call, responses, close } = await setup({ thread: { id: "running" }, runs: [{ status: "completed" }], providerThreads: [], providerSessions: [] });
  t.after(close);
  const token = await pair();
  const change = async (body: any) => (await call("/v1/threads/running/model", { token, body })).status;
  assert.equal(await change({ instanceId: "claude", model: "made-up" }), 409);
  assert.equal(await change({ instanceId: "codex", model: "sol" }), 409, "locked to its provider");
  assert.equal(await change({ instanceId: "claude", model: "haiku" }), 200);
  assert.deepEqual(responses, [["model", "running", { instanceId: "claude", model: "haiku" }]], "effort isn't offered by haiku");

  const list = (await (await call("/v1/threads/running/models", { token })).json()) as any;
  assert.equal(list.canSwitchProvider, false);
  assert.deepEqual(list.groups.map((group: any) => group.instanceId), ["claude"]);
});

test("a fresh thread can switch provider, and T3's refusal reasons reach the watch", async (t) => {
  const { pair, call, responses, t3, close } = await setup({ thread: { id: "running" }, runs: [], providerThreads: [], providerSessions: [] });
  t.after(close);
  const token = await pair();
  assert.equal((await call("/v1/threads/running/model", { token, body: { instanceId: "codex", model: "sol" } })).status, 200);
  assert.deepEqual(responses[0], ["model", "running", { instanceId: "codex", model: "sol" }]);

  (t3 as any).setModel = async () => {
    throw new T3RpcError('[{"_tag":"Fail","error":{"cause":"Stop the run before switching provider."}}]');
  };
  const refused = await call("/v1/threads/running/model", { token, body: { instanceId: "codex", model: "sol" } });
  assert.equal(refused.status, 502);
  assert.equal(((await refused.json()) as any).message, "Stop the run before switching provider.");
});

test("thread text comes from the thread, since real shell threads carry none", async (t) => {
  const projection = {
    thread: { id: "idle" },
    messages: [
      { role: "user", text: "do it" },
      { role: "assistant", text: "Done, the tests pass." },
      { role: "assistant", text: "   " },
    ],
  };
  let reads = 0;
  const { pair, call, t3, close } = await setup(projection);
  t.after(close);
  (t3 as any).getThreadProjection = async () => {
    reads += 1;
    return projection;
  };
  const token = await pair();
  const detail = (await (await call("/v1/threads/idle", { token })).json()) as any;
  assert.equal(detail.message, "Done, the tests pass.");
  assert.equal(detail.messageRole, "assistant");
  await call("/v1/threads/idle", { token });
  assert.equal(reads, 1, "an open screen polls, so an unchanged thread isn't re-read");
});

test("a thread still opens if reading its text fails", async (t) => {
  const { pair, call, t3, close } = await setup();
  t.after(close);
  (t3 as any).getThreadProjection = async () => {
    throw new T3RpcError("boom");
  };
  const token = await pair();
  const response = await call("/v1/threads/idle", { token });
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as any).message, null);
});

test("each project gets a default model that can actually run", async (t) => {
  const { pair, call, close } = await setup();
  t.after(close);
  const token = await pair();
  const options = (await (await call("/v1/new-thread/options", { token })).json()) as any;
  const site = options.projects.find((project: any) => project.id === "p1");
  // "running" and "idle" are both in p1 and the settings default is on a disabled provider.
  assert.equal(site.defaultModel.instanceId, "claude");
  assert.equal(options.projects[0].scratch, true);
  assert.ok(options.projects[0].defaultModel);
});

test("project routes need a token, and list what's going on in each project", async (t) => {
  const { pair, call, close } = await setup();
  t.after(close);
  for (const [path, method] of [
    ["/v1/projects", "GET"],
    ["/v1/projects", "POST"],
    ["/v1/devices", "GET"],
    ["/v1/folders", "GET"],
    ["/v1/repositories/lookup", "POST"],
    ["/v1/projects/p1/threads", "GET"],
  ] as const) {
    assert.equal((await call(path, { method })).status, 401, path);
  }
  const token = await pair();
  const { groups } = (await (await call("/v1/projects", { token })).json()) as any;
  assert.equal(groups.length, 1);
  const site = groups[0].projects.find((project: any) => project.id === "p1");
  assert.equal(site.threadCount, 3, "subagents don't count as threads");
  assert.equal(site.needsYou, 1);
  assert.equal(site.running, 1);
  assert.equal(groups[0].projects.some((project: any) => project.id === "p-archived"), false);
  assert.equal(groups[0].projects.some((project: any) => project.id === "p-scratch"), false);

  const threads = (await (await call("/v1/projects/p1/threads", { token })).json()) as any;
  assert.deepEqual(threads.threads.map((row: any) => row.id), ["blocked", "running", "idle"]);
  assert.equal((await call("/v1/projects/nope/threads", { token })).status, 404);
});

test("a new project needs a name and reports a failed first commit without failing", async (t) => {
  const { pair, call, responses, t3, close } = await setup();
  t.after(close);
  const token = await pair();
  assert.equal((await call("/v1/projects", { token, body: { kind: "new", name: "  " } })).status, 400);
  assert.equal((await call("/v1/projects", { token, body: { kind: "nonsense" } })).status, 400);
  assert.deepEqual(responses, []);
  assert.equal((await call("/v1/projects", { token, body: { kind: "new", name: " Site redo " } })).status, 200);
  assert.deepEqual(responses, [["new-project", "Site redo"]]);

  (t3 as any).createNamedProject = async () => ({ projectId: "x", workspaceRoot: "/x", commitError: "git is missing" });
  const created = await call("/v1/projects", { token, body: { kind: "new", name: "Other" } });
  assert.equal(created.status, 200);
  assert.equal(((await created.json()) as any).note, "git is missing");
});

test("folders list without hidden ones, and adding one needs an absolute path and a key", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  const token = await pair();
  const home = (await (await call("/v1/folders", { token })).json()) as any;
  assert.deepEqual(responses[0], ["browse", "~"]);
  assert.equal(home.path, "/home/me");
  assert.equal(home.parent, "/home");
  assert.deepEqual(home.folders, [{ name: "code", path: "/home/me/code" }]);
  await call(`/v1/folders?path=${encodeURIComponent("/home/me/code")}`, { token });
  assert.deepEqual(responses[1], ["browse", "/home/me/code/"], "a trailing slash lists inside it");
  const root = (await (await call(`/v1/folders?path=${encodeURIComponent("/")}`, { token })).json()) as any;
  assert.equal(root.parent, null, "nothing above the root");

  responses.length = 0;
  const add = async (body: any) => (await call("/v1/projects", { token, body: { kind: "folder", ...body } })).status;
  assert.equal(await add({ key: KEY, path: "relative/path" }), 400);
  assert.equal(await add({ path: "/home/me/code" }), 400);
  assert.deepEqual(responses, []);
  assert.equal(await add({ key: KEY, path: "/home/me/code" }), 200);
  assert.deepEqual(responses, [["add-folder", KEY, "code", "/home/me/code"]]);
});

test("cloning checks the repository first and lands in the device's projects folder", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  const token = await pair();
  const lookup = async (repository: string) => call("/v1/repositories/lookup", { token, body: { repository } });
  assert.equal((await lookup("not a repo")).status, 400);
  assert.deepEqual(responses, []);
  const found = await lookup("pingdotgg slash t3code");
  assert.equal(((await found.json()) as any).repository, "pingdotgg/t3code", "dictated slashes count");
  const missing = await lookup("ghost/none");
  assert.equal(missing.status, 502);
  assert.equal(((await missing.json()) as any).message, "Repository not found.");

  responses.length = 0;
  assert.equal((await call("/v1/projects", { token, body: { kind: "clone", repository: "pingdotgg/t3code" } })).status, 400, "needs a key");
  assert.equal((await call("/v1/projects", { token, body: { kind: "clone", key: KEY, repository: "pingdotgg/t3code" } })).status, 200);
  assert.deepEqual(responses, [
    ["clone", { key: KEY, title: "t3code", provider: "github", repository: "pingdotgg/t3code", destinationPath: "/projects/t3code" }],
  ]);
});

async function twoDevices() {
  const store = new Store(mkdtempSync(join(tmpdir(), "t3watch-")));
  const calls: any[] = [];
  const fake = (name: string, connected = true) => ({
    connected,
    getThreadProjection: async () => ({ thread: { id: "x" }, messages: [{ role: "assistant", text: `from ${name}` }] }),
    respondToApproval: async () => {},
    answerQuestion: async () => {},
    stopThread: async (id: string) => void calls.push([name, "stop", id]),
    getConfig: async () => ({ ...CONFIG, newProjectsRoot: `/${name}` }),
    ensureScratchProject: async () => `${name}-scratch`,
    sendMessage: async (id: string) => void calls.push([name, "message", id]),
    setModel: async () => {},
    launchThread: async (input: any) => {
      calls.push([name, "launch", input.projectId]);
      return { threadId: "new" };
    },
    createNamedProject: async (project: string) => {
      calls.push([name, "new-project", project]);
      return { projectId: "new", workspaceRoot: `/${name}/${project}` };
    },
    addProjectFolder: async () => {},
    browseFolders: async () => ({ parentPath: `/${name}`, entries: [] }),
    lookupRepository: async (_provider: string, repository: string) => ({ nameWithOwner: repository }),
    startClone: async (input: any) => void calls.push([name, "clone", input.destinationPath]),
  });
  const shellWith = (threadId: string, projectId: string, status: string, updatedAt: string) => {
    const shell = new ShellState();
    shell.apply({
      kind: "snapshot",
      snapshot: {
        threads: [{ id: threadId, title: threadId, projectId, status, updatedAt, runtimeMode: "approval-required", pendingRuntimeRequest: null, modelSelection: { instanceId: "claude", model: "opus" } }],
        projects: [{ id: projectId, title: projectId }],
      },
    });
    return shell;
  };
  const down = shellWith("t-down", "p-down", "running", "2026-11-04T00:00:00Z");
  const server = createServer({
    store,
    devices: [
      { id: "local", label: "Linux", shell: shellWith("t-linux", "p-linux", "running", "2026-11-04T00:00:00Z"), t3: fake("linux") as any },
      { id: "mac", label: "Mac", shell: shellWith("t-mac", "p-mac", "running", "2026-11-04T01:00:00Z"), t3: fake("mac") as any },
      { id: "off", label: "Laptop", shell: down, t3: fake("laptop", false) as any },
    ],
    log: () => {},
    pushEnabled: false,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { code } = store.createPairingCode();
  const token = ((await (await fetch(`${base}/v1/pair`, { method: "POST", body: JSON.stringify({ code }) })).json()) as any).token;
  const call = (path: string, body?: unknown) =>
    fetch(base + path, { method: body ? "POST" : "GET", ...(body ? { body: JSON.stringify(body) } : {}), headers: { authorization: `Bearer ${token}` } });
  return { call, calls, close: () => server.close() };
}

test("several servers show as one list, and an offline one doesn't hide the rest", async (t) => {
  const { call, close } = await twoDevices();
  t.after(close);
  const status = (await (await call("/v1/status")).json()) as any;
  assert.equal(status.connected, true);
  assert.deepEqual(status.threads.map((row: any) => [row.id, row.device]), [["t-mac", "Mac"], ["t-linux", "Linux"]], "newest first, offline left out");
  assert.deepEqual(status.devices.map((device: any) => [device.label, device.connected]), [["Linux", true], ["Mac", true], ["Laptop", false]]);

  const { groups } = (await (await call("/v1/projects")).json()) as any;
  assert.deepEqual(groups.map((group: any) => [group.device.label, group.projects.length]), [["Linux", 1], ["Mac", 1], ["Laptop", 0]]);
});

test("each action goes to the server its thread, project or device is on", async (t) => {
  const { call, calls, close } = await twoDevices();
  t.after(close);
  assert.equal((await call("/v1/threads/t-mac/stop", {})).status, 200);
  assert.equal((await call("/v1/threads/t-linux/messages", { key: KEY, text: "hi" })).status, 200);
  assert.equal((await call("/v1/projects", { deviceId: "mac", kind: "new", name: "Fresh" })).status, 200);
  assert.equal((await call("/v1/projects", { deviceId: "mac", kind: "clone", key: KEY, repository: "a/b" })).status, 200);
  assert.equal((await call("/v1/threads", { deviceId: "mac", key: KEY, projectId: "p-mac", text: "go", runtimeMode: "approval-required", model: { instanceId: "claude", model: "opus" } })).status, 200);
  assert.deepEqual(calls, [
    ["mac", "stop", "t-mac"],
    ["linux", "message", "t-linux"],
    ["mac", "new-project", "Fresh"],
    ["mac", "clone", "/mac/b"],
    ["mac", "launch", "p-mac"],
  ]);
  const detail = (await (await call("/v1/threads/t-mac")).json()) as any;
  assert.equal(detail.message, "from mac");
  assert.equal((await call("/v1/projects", { deviceId: "nope", kind: "new", name: "x" })).status, 404);
  assert.equal((await call("/v1/projects", { deviceId: "off", kind: "new", name: "x" })).status, 503, "an offline device says so");
});

test("the summary agrees with the list, and registering for widget updates needs a token", async (t) => {
  const { pair, call, store, close } = await setup();
  t.after(close);
  assert.equal((await call("/v1/summary")).status, 401);
  assert.equal((await call("/v1/widget-push-token", { body: { token: "ab".repeat(32) } })).status, 401);
  const token = await pair();
  const summary = (await (await call("/v1/summary", { token })).json()) as any;
  assert.equal(summary.connected, true);
  assert.equal(summary.needsYou, 1);
  assert.equal(summary.running, 2, "a thread that's stopping still counts, but subagents don't");
  assert.deepEqual(summary.top.state, "approval", "what needs you is named first");

  assert.equal((await call("/v1/widget-push-token", { token, body: { token: "nope" } })).status, 400);
  assert.equal((await call("/v1/widget-push-token", { token, body: { token: "ab".repeat(32) } })).status, 200);
  assert.deepEqual(store.widgetPushTokens(), ["ab".repeat(32)]);
  store.dropWidgetPushToken("ab".repeat(32));
  assert.deepEqual(store.widgetPushTokens(), []);
  assert.equal(store.pushTokens().length, 0, "the two kinds of token are separate");
});

test("the summary says so when the server is unreachable", async (t) => {
  const { pair, call, t3, close } = await setup();
  t.after(close);
  const token = await pair();
  t3.connected = false;
  const summary = (await (await call("/v1/summary", { token })).json()) as any;
  assert.equal(summary.connected, false);
  assert.equal(summary.needsYou, 0);
});

test("hidden folders can't be browsed into or added", async (t) => {
  const { pair, call, responses, close } = await setup();
  t.after(close);
  const token = await pair();
  for (const path of ["~/.config/", "/home/me/.ssh", "/home/me/code/../.."]) {
    assert.equal((await call(`/v1/folders?path=${encodeURIComponent(path)}`, { token })).status, 400, path);
  }
  const key = "00000000-0000-4000-8000-000000000000";
  assert.equal((await call("/v1/projects", { token, body: { kind: "folder", key, path: "/home/me/.ssh" } })).status, 400);
  assert.deepEqual(responses, [], "T3 was never asked");
});

test("malformed requests get a 400, not a logged failure", async (t) => {
  const { call, pair, close } = await setup();
  t.after(close);
  for (const body of ["null", "[]", "3", '"x"']) {
    const response = await call("/v1/pair", { method: "POST", rawBody: body });
    assert.equal(response.status, 400, body);
  }
  const token = await pair();
  assert.equal(typeof token, "string");
});

test("a subagent's model can't be changed from the watch", async (t) => {
  const { pair, call, close } = await setup();
  t.after(close);
  const token = await pair();
  const response = await call("/v1/threads/sub/model", { token, body: { instanceId: "claude", model: "opus" } });
  assert.equal(response.status, 409);
  assert.equal(((await response.json()) as any).error, "subagent_model");
});
