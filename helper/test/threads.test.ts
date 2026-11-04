import assert from "node:assert/strict";
import { test } from "node:test";
import { ShellState, accessModeAllowed, approvalDetail, canStop, parseRepository, projectRows, providerSwitchAllowed, resolveDefaultModel, selectionForChoice, summarize, threadAccess, usageRows, watchThreads } from "../src/threads.ts";

const projection = (request: any, item: any = {}) => ({
  thread: { title: "Fix login" },
  runtimeRequests: [{ id: "r1", kind: "command", status: "pending", responseCapability: { type: "live" }, ...request }],
  turnItems: [{ type: "approval_request", requestId: "r1", prompt: "npm test", ...item }],
});

test("a reviewable live command can be approved", () => {
  const detail = approvalDetail(projection({}), "t1", "r1")!;
  assert.equal(detail.canApprove, true);
  assert.equal(detail.prompt, "npm test");
});

for (const [name, request, item] of [
  ["provider safety checks", {}, { fullAccessOverride: "provider_check" }],
  ["missing details", {}, { prompt: "  " }],
  ["prompts too long to show", {}, { prompt: "x".repeat(4001) }],
  ["unanswerable requests", { responseCapability: { type: "not_resumable", reason: "gone" } }, {}],
  ["MCP elicitations", { kind: "mcp-elicitation" }, {}],
] as const) {
  test(`${name} cannot be approved from the watch`, () => {
    const detail = approvalDetail(projection(request, item), "t1", "r1")!;
    assert.equal(detail.canApprove, false);
    assert.ok(detail.blockedReason);
  });
}

test("a resolved request is not actionable", () => {
  assert.equal(approvalDetail(projection({ status: "resolved" }), "t1", "r1"), null);
  assert.equal(approvalDetail(projection({}), "t1", "other"), null);
});

const thread = (over: any) => ({
  id: "t1",
  title: "T",
  status: "running",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  lineage: { relationshipToParent: null },
  ...over,
});

test("startup requests stay quiet; new ones and reconnect gaps announce once", () => {
  const shell = new ShellState();
  const waiting = thread({ pendingRuntimeRequest: { id: "old", kind: "command" } });
  assert.deepEqual(shell.apply({ kind: "snapshot", snapshot: { threads: [waiting] } }), []);

  const updated = { kind: "thread.updated", location: "active", thread: thread({ pendingRuntimeRequest: { id: "new", kind: "command" } }) };
  assert.equal(shell.apply(updated)[0]?.type, "request");
  assert.deepEqual(shell.apply(updated), []);

  const gap = thread({ pendingRuntimeRequest: { id: "gap", kind: "command" } });
  assert.equal(shell.apply({ kind: "snapshot", snapshot: { threads: [gap] } })[0]?.type, "request");
});

test("a project metadata refresh doesn't wipe threads or re-announce requests", () => {
  // The exact order a real server sends on connect: threads, then metadata with no threads.
  const shell = new ShellState();
  const waiting = thread({ pendingRuntimeRequest: { id: "old", kind: "command" } });
  shell.apply({ kind: "snapshot", snapshot: { threads: [waiting], projects: [] }, resolvedRepositoryIdentityRoots: [] });
  assert.equal(shell.threads.size, 1);
  assert.deepEqual(shell.apply({ kind: "snapshot", snapshot: { threads: [], projects: [] }, resolvedRepositoryIdentityRoots: ["/repo"] }), []);
  assert.equal(shell.threads.size, 1);
  assert.deepEqual(shell.apply({ kind: "thread.updated", location: "active", thread: waiting }), []);

  // A plain snapshot is still authoritative, so removed threads do go away.
  shell.apply({ kind: "snapshot", snapshot: { threads: [] } });
  assert.equal(shell.threads.size, 0);
});

test("finishing announces for main threads but not subagents", () => {
  const shell = new ShellState();
  shell.apply({ kind: "snapshot", snapshot: { threads: [thread({}), thread({ id: "s1", lineage: { relationshipToParent: "subagent" } })] } });
  const done = shell.apply({ kind: "thread.updated", location: "active", thread: thread({ status: "failed", lastError: "boom" }) });
  assert.equal(done[0]?.type, "finished");
  assert.deepEqual(
    shell.apply({ kind: "thread.updated", location: "active", thread: thread({ id: "s1", status: "completed", lineage: { relationshipToParent: "subagent" } }) }),
    [],
  );
});

test("the list puts what needs you first and hides old idle threads", () => {
  const now = Date.parse("2026-11-03T12:00:00Z");
  const rows = watchThreads(
    [
      thread({ id: "run" }),
      thread({ id: "appr", pendingRuntimeRequest: { id: "r", kind: "command" } }),
      thread({ id: "sub", status: "running", lineage: { relationshipToParent: "subagent" } }),
      thread({ id: "subappr", lineage: { relationshipToParent: "subagent" }, pendingRuntimeRequest: { id: "r2", kind: "command" } }),
      thread({ id: "old", status: "completed", latestVisibleMessage: { text: "x", updatedAt: "2026-10-01T00:00:00Z" } }),
      thread({ id: "settled", status: "completed", settledAt: "2026-11-03T11:00:00Z", latestVisibleMessage: { text: "x", updatedAt: "2026-11-03T11:00:00Z" } }),
    ],
    now,
  );
  assert.deepEqual(rows.map((row) => row.id).sort(), ["appr", "run", "subappr"].sort());
  assert.equal(rows.at(-1)?.id, "run");
});

const usable = { instanceId: "claude", enabled: true, installed: true, status: "ready", auth: { status: "authenticated" }, models: [{ slug: "opus" }, { slug: "haiku", isDefault: true }] };
const disabled = { instanceId: "off", enabled: false, installed: false, status: "disabled", auth: { status: "unknown" }, models: [{ slug: "gone" }] };

test("activity falls back to updatedAt, because real shell threads carry no message time", () => {
  const now = Date.parse("2026-11-03T12:00:00Z");
  const rows = watchThreads(
    [
      thread({ id: "recent", status: "completed", updatedAt: "2026-11-03T11:00:00Z" }),
      thread({ id: "newer", status: "completed", updatedAt: "2026-11-03T11:30:00Z" }),
      thread({ id: "stale", status: "completed", updatedAt: "2026-10-01T00:00:00Z" }),
      thread({ id: "none", status: "completed" }),
    ],
    now,
  );
  assert.deepEqual(rows.map((row) => row.id), ["newer", "recent"]);
});

test("the default model skips anything that can't run", () => {
  const providers = [disabled, usable];
  const settingsDefault = { instanceId: "off", model: "gone" };
  const recent = (id: string, projectId: string, model: string, at: string) => ({
    id,
    projectId,
    modelSelection: { instanceId: "claude", model },
    latestVisibleMessage: { updatedAt: at },
  });
  assert.equal(resolveDefaultModel({ settingsDefault, threads: [], providers }).model, "haiku", "the provider's own default");
  assert.equal(
    resolveDefaultModel({
      settingsDefault,
      threads: [recent("a", "p2", "opus", "2026-11-01"), recent("b", "p2", "opus", "2026-11-01"), recent("c", "p2", "haiku", "2026-11-03")],
      providers,
    }).model,
    "opus",
    "falls back to what you run most, not what ran last",
  );
  assert.equal(
    resolveDefaultModel({
      settingsDefault,
      projectId: "p1",
      threads: [recent("a", "p2", "opus", "2026-11-02"), recent("b", "p1", "haiku", "2026-11-01")],
      providers,
    }).model,
    "haiku",
    "this project's last model wins over a newer one elsewhere",
  );
  assert.equal(resolveDefaultModel({ threads: [], providers: [disabled] }), null);
});

test("a chosen model keeps only the settings it offers", () => {
  const providers = [
    {
      ...usable,
      models: [
        { slug: "opus", capabilities: { optionDescriptors: [{ id: "effort", type: "select", options: [{ id: "high" }, { id: "max" }] }, { id: "fast", type: "boolean" }] } },
        { slug: "haiku", capabilities: { optionDescriptors: [{ id: "effort", type: "select", options: [{ id: "low" }] }] } },
      ],
    },
  ];
  const current = { instanceId: "claude", model: "opus", options: [{ id: "effort", value: "max" }, { id: "fast", value: true }, { id: "gone", value: 1 }] };
  assert.deepEqual(selectionForChoice({ instanceId: "claude", model: "haiku" }, current, providers), { instanceId: "claude", model: "haiku" });
  assert.deepEqual(selectionForChoice({ instanceId: "claude", model: "opus" }, { ...current, model: "haiku", options: [{ id: "effort", value: "high" }, { id: "fast", value: true }] }, providers), {
    instanceId: "claude",
    model: "opus",
    options: [{ id: "effort", value: "high" }, { id: "fast", value: true }],
  });
  assert.equal(selectionForChoice({ instanceId: "off", model: "gone" }, current, [disabled]), null);
});

test("provider switching follows T3's rules", () => {
  const live = (allowed: boolean) => ({
    thread: { id: "t", activeProviderThreadId: "pt" },
    runs: [],
    providerThreads: [{ id: "pt", appThreadId: "t", providerSessionId: "s" }],
    providerSessions: [{ id: "s", status: "running", capabilities: { sessions: { supportsProviderSwitchingViaHandoff: allowed } } }],
  });
  assert.equal(providerSwitchAllowed(live(true)), true);
  assert.equal(providerSwitchAllowed(live(false)), false);
  assert.equal(providerSwitchAllowed({ thread: { id: "t" }, runs: [], providerThreads: [], providerSessions: [] }), true, "never ran");
  assert.equal(providerSwitchAllowed({ thread: { id: "t" }, runs: [{ status: "running" }], providerThreads: [], providerSessions: [] }), false, "mid-run with no session");
  assert.equal(
    providerSwitchAllowed({
      thread: { id: "t", activeProviderThreadId: "pt", modelSelection: { instanceId: "claude" } },
      runs: [{ status: "completed" }],
      providerThreads: [{ id: "pt", appThreadId: "t", providerInstanceId: "claude", nativeThreadRef: "x", providerSessionId: null }],
      providerSessions: [],
    }),
    true,
    "a stopped session's native thread can still hand off",
  );
  assert.equal(providerSwitchAllowed(null), false);
});

test("repositories parse however they were typed or dictated", () => {
  for (const [input, expected] of [
    ["pingdotgg/t3code", "pingdotgg/t3code"],
    ["pingdotgg slash t3code", "pingdotgg/t3code"],
    [" pingdotgg / t3code ", "pingdotgg/t3code"],
    ["https://github.com/pingdotgg/t3code", "pingdotgg/t3code"],
    ["https://github.com/pingdotgg/t3code.git", "pingdotgg/t3code"],
  ] as const) {
    assert.equal(parseRepository(input), expected, input);
  }
  for (const input of ["t3code", "a/b/c", "", "https://evil.example/a/b", "a/b; rm -rf /", "x/..", "../x", "./x", "--help/x", "x/-y", "https://github.com/x/.."]) {
    assert.equal(parseRepository(input), null, input);
  }
});

test("project rows show clones that are running or failed, but not finished", () => {
  const clones = new Map([
    ["a", { phase: "running", percent: 40, error: null }],
    ["b", { phase: "failed", percent: null, error: "auth failed" }],
    ["c", { phase: "done", percent: 100, error: null }],
  ]);
  const rows = projectRows([{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }], [], null, clones);
  assert.deepEqual(rows.map((row) => row.clone?.phase ?? null), ["running", "failed", null]);
  assert.equal(rows[1]?.clone?.error, "auth failed");
});

test("project updates keep the list current without touching threads", () => {
  const shell = new ShellState();
  shell.apply({ kind: "snapshot", snapshot: { threads: [thread({})], projects: [{ id: "p", title: "P" }] } });
  shell.apply({ kind: "project.updated", project: { id: "q", title: "Q" } });
  assert.deepEqual([...shell.projects.keys()], ["p", "q"]);
  shell.apply({ kind: "project.removed", projectId: "p" });
  assert.deepEqual([...shell.projects.keys()], ["q"]);
  assert.equal(shell.threads.size, 1);
});

test("an active run wins over a cancelled latest run, as happens when you message a working thread", () => {
  // Captured from a real server: a mid-run message cancels the latest run while the active one works.
  const working = thread({ status: "cancelled", activeRunId: "run:24", activityRunStatus: "running" });
  const row = summarize(working);
  assert.equal(row.state, "running");
  assert.equal(row.status, "running");
  assert.equal(row.canStop, true, "it can still be stopped");
  assert.equal(summarize(thread({ status: "completed", activeRunId: "run:9" })).state, "running", "an active run with no activity status");
  assert.equal(summarize(thread({ status: "waiting", activeRunId: null, activityRunStatus: "waiting" })).status, "waiting");
  assert.equal(canStop(undefined), false);

  // Only once nothing is active does it count as stopped.
  const stopped = thread({ status: "cancelled", activeRunId: null, activityRunStatus: null });
  assert.equal(summarize(stopped).state, "stopped");
  assert.equal(summarize(stopped).canStop, false);
});

test("no false finished notification while an active run is still working", () => {
  const shell = new ShellState();
  shell.apply({ kind: "snapshot", snapshot: { threads: [thread({ activeRunId: "run:1", activityRunStatus: "running" })] } });
  const update = (over: any) => shell.apply({ kind: "thread.updated", location: "active", thread: thread(over) });
  // The latest run finished, but the active one hasn't.
  assert.deepEqual(update({ status: "completed", activeRunId: "run:1", activityRunStatus: "running" }), []);
  const done = update({ status: "completed", activeRunId: null, activityRunStatus: null });
  assert.equal(done[0]?.type, "finished");
  assert.equal(done.length, 1);
});

test("usage shows enabled providers, whitelisted fields, and why anything is missing", () => {
  const now = Date.parse("2026-11-04T09:00:00Z");
  const rows = usageRows(
    [
      { instanceId: "off", enabled: false, usageLimits: { checkedAt: "2026-11-04T09:00:00Z", windows: [{ id: "w", label: "W", usedPercent: 50 }] } },
      { instanceId: "none", displayName: "None", enabled: true },
      { instanceId: "api", displayName: "API", enabled: true, usageLimits: { checkedAt: "2026-11-04T09:00:00Z", windows: [], unavailable: { reason: "unsupported" } } },
      {
        instanceId: "claude",
        displayName: "Claude",
        enabled: true,
        usageLimits: {
          checkedAt: "2026-11-04T08:59:00Z",
          credentialFingerprint: "secret",
          resetCredits: { availableCount: 3, nextCreditId: "secret" },
          windows: [
            { id: "s", label: "Session", usedPercent: 9.4, resetsAt: "2026-11-04T10:44:30Z" },
            { id: "w", label: "Weekly", usedPercent: 140, resetsAt: "2026-11-11T02:00:00Z" },
            { id: "o", label: "Other", usedPercent: 1 },
            { id: "p", label: "Past", usedPercent: 100, resetsAt: "2026-11-04T08:00:00Z" },
          ],
        },
      },
      {
        instanceId: "old",
        displayName: "Old",
        enabled: true,
        usageLimits: { checkedAt: "2026-11-04T07:00:00Z", windows: [{ id: "s", label: "Session", usedPercent: 5 }] },
      },
      {
        instanceId: "failed",
        displayName: "Failed",
        enabled: true,
        usageLimits: { checkedAt: "2026-11-04T07:00:00Z", windows: [{ id: "s", label: "Session", usedPercent: 5 }], unavailable: { reason: "probeFailed" } },
      },
    ],
    now,
  );
  assert.deepEqual(rows.map((row) => row.instanceId), ["claude", "old", "failed", "none", "api"], "bars first, otherwise T3's order");
  assert.deepEqual(rows[0]!.windows, [
    { id: "s", label: "Session", usedPercent: 9, resets: "Resets in 1h 44m" },
    { id: "w", label: "Weekly", usedPercent: 100, resets: "Resets in 6d 17h" },
    { id: "o", label: "Other", usedPercent: 1, resets: null },
    { id: "p", label: "Past", usedPercent: 100, resets: "Resets now" },
  ]);
  assert.equal(rows[0]!.note, null);
  assert.equal(rows[1]!.note, "Checked 2h 0m ago.");
  assert.equal(rows[2]!.note, "Couldn't read limits.");
  assert.equal(rows[3]!.note, "No limits reported.");
  assert.equal(rows[4]!.note, "This account has no subscription limits.");
  assert.doesNotMatch(JSON.stringify(rows), /secret/);
});

test("a model that limits its modes only offers those, plus the one in use", () => {
  const providers = [{ instanceId: "c", models: [{ slug: "m", supportedRuntimeModes: ["approval-required", "auto"] }] }];
  const thread = { runtimeMode: "full-access", modelSelection: { instanceId: "c", model: "m" } };
  assert.deepEqual(threadAccess(thread, providers).modes.map((mode) => mode.mode), ["approval-required", "auto", "full-access"]);
  assert.equal(accessModeAllowed(thread, providers, "auto-accept-edits"), false);
  assert.equal(accessModeAllowed(thread, providers, "auto"), true);
});

test("a reason too long to show in full blocks Approve", () => {
  const projection = (reason: string) => ({
    runtimeRequests: [{ id: "r", status: "pending", kind: "command", responseCapability: { type: "live" } }],
    turnItems: [{ type: "approval_request", requestId: "r", prompt: "npm test", reason }],
  });
  assert.equal(approvalDetail(projection("x".repeat(600)), "t", "r")?.canApprove, true);
  const long = approvalDetail(projection("x".repeat(601)), "t", "r");
  assert.equal(long?.canApprove, false);
  assert.match(long?.blockedReason ?? "", /Too long/);
});
