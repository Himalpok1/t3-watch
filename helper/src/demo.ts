// Runs the real HTTP server over fake T3 data, for UI work. No T3 server or real agent involved.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "./server.ts";
import { Store } from "./store.ts";
import { ShellState } from "./threads.ts";

const thread = (over: Record<string, unknown>) => ({
  title: "Demo",
  projectId: "p-site",
  runtimeMode: "full-access",
  modelSelection: { instanceId: "claudeAgent", model: "claude-opus", options: [{ id: "effort", value: "high" }] },
  status: "running",
  pendingRuntimeRequest: null,
  latestVisibleMessage: null,
  updatedAt: new Date().toISOString(),
  lineage: { relationshipToParent: null },
  ...over,
});

// Real servers keep message text on the thread, not in the shell, so the demo does too.
const messages: Record<string, { role: string; text: string }[]> = {
  "t-run": [{ role: "assistant", text: "Updating the form components now." }],
  "t-fail": [{ role: "assistant", text: "The build step exited with code 1." }],
  "t-done": [{ role: "assistant", text: "Release notes are in CHANGELOG.md." }],
  "t-chat": [{ role: "assistant", text: "The migration plan is ready for review." }],
};

const shell = new ShellState();
shell.apply({
  kind: "snapshot",
  snapshot: {
    threads: [
      thread({ id: "t-approval", title: "Fix flaky login test", pendingRuntimeRequest: { id: "r-1", kind: "command" } }),
      thread({ id: "t-blocked", title: "Clean up old builds", pendingRuntimeRequest: { id: "r-2", kind: "command" } }),
      thread({ id: "t-question", title: "Pick a database", pendingRuntimeRequest: { id: "r-3", kind: "user_input" } }),
      thread({ id: "t-multi", title: "Choose features", pendingRuntimeRequest: { id: "r-4", kind: "user_input" } }),
      thread({ id: "t-run", title: "Refactor the settings page" }),
      thread({ id: "t-fail", title: "Deploy to staging", status: "failed" }),
      thread({ id: "t-done", title: "Write release notes", status: "completed", runtimeMode: "approval-required" }),
      thread({ id: "t-chat", title: "Plan the billing migration", status: "completed" }),
    ],
    projects: [
      { id: "p-site", title: "Marketing site" },
      { id: "p-api", title: "Billing API" },
    ],
  },
});

const requests: Record<string, any> = {
  "t-approval": { title: "Fix flaky login test", id: "r-1", prompt: "npm test -- auth/login.test.ts", reason: "Check that the retry fix works." },
  "t-blocked": { title: "Clean up old builds", id: "r-2", prompt: "rm -rf ./build/*", reason: "Provider could not verify the path.", fullAccessOverride: "provider_check" },
};

const questions: Record<string, any> = {
  "t-question": {
    title: "Pick a database",
    id: "r-3",
    questions: [
      {
        id: "db",
        header: "Database",
        question: "Which database should I use?",
        options: [
          { label: "Postgres", description: "Best for production.", value: "postgres" },
          { label: "SQLite", description: "Simple, single file.", value: "sqlite" },
        ],
      },
      {
        id: "migrate",
        header: "Migrations",
        question: "Add migrations now?",
        options: [
          { label: "Yes", description: "Generate them in this run." },
          { label: "Later", description: "Leave them for a follow-up." },
        ],
      },
    ],
  },
  "t-multi": {
    title: "Choose features",
    id: "r-4",
    questions: [
      {
        id: "features",
        header: "Features",
        question: "Which features should I include?",
        multiSelect: true,
        options: [
          { label: "Search", description: "Full text." },
          { label: "Export", description: "CSV." },
        ],
      },
    ],
  },
};

const log = (message: string) => console.log(message);
const store = new Store(mkdtempSync(join(tmpdir(), "t3watch-demo-")));
const t3 = {
  connected: true,
  getThreadProjection: async (threadId: string) => {
    const question = questions[threadId];
    if (question) {
      return {
        thread: { title: question.title },
        runtimeRequests: [{ id: question.id, kind: "user_input", status: "pending", responseCapability: { type: "live" } }],
        turnItems: [{ type: "user_input_request", requestId: question.id, questions: question.questions }],
      };
    }
    const request = requests[threadId];
    if (!request) {
      const entry = shell.threads.get(threadId);
      return {
        thread: { id: threadId, modelSelection: entry?.modelSelection },
        runs: [],
        providerThreads: [],
        providerSessions: [],
        runtimeRequests: [],
        turnItems: [],
        messages: messages[threadId] ?? [],
      };
    }
    return {
      thread: { title: request.title },
      runtimeRequests: [{ id: request.id, kind: "command", status: "pending", responseCapability: { type: "live" } }],
      turnItems: [{ type: "approval_request", requestId: request.id, ...request }],
    };
  },
  respondToApproval: async (threadId: string, requestId: string, decision: string) => {
    log(`DEMO decision=${decision} thread=${threadId} request=${requestId}`);
    delete requests[threadId];
    const entry = shell.threads.get(threadId);
    if (entry) shell.threads.set(threadId, { ...entry, pendingRuntimeRequest: null });
  },
  answerQuestion: async (threadId: string, requestId: string, answers: Record<string, string>) => {
    log(`DEMO answers=${JSON.stringify(answers)} thread=${threadId} request=${requestId}`);
    delete questions[threadId];
    const entry = shell.threads.get(threadId);
    if (entry) shell.threads.set(threadId, { ...entry, pendingRuntimeRequest: null });
  },
  getConfig: async () => ({
    settings: { defaultRuntimeMode: "full-access", defaultModelSelection: { instanceId: "off", model: "gone" } },
    providers: [
      { instanceId: "off", displayName: "Disabled", enabled: false, installed: false, status: "disabled", auth: { status: "unknown" }, models: [{ slug: "gone", name: "Gone" }] },
      {
        instanceId: "claudeAgent",
        displayName: "Claude",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        usageLimits: {
          checkedAt: new Date().toISOString(),
          windows: [
            { id: "session", kind: "session", label: "Session", usedPercent: 92, resetsAt: new Date(Date.now() + 104 * 60_000).toISOString() },
            { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 71, resetsAt: new Date(Date.now() + 6.5 * 86_400_000).toISOString() },
            { id: "weekly-fable", kind: "weekly", label: "Weekly · Fable", usedPercent: 4, resetsAt: new Date(Date.now() + 6.5 * 86_400_000).toISOString() },
          ],
        },
        models: [
          { slug: "claude-opus", name: "Claude Opus" },
          { slug: "claude-haiku", name: "Claude Haiku" },
        ],
      },
      {
        instanceId: "codex",
        displayName: "Codex",
        enabled: true,
        installed: true,
        status: "ready",
        auth: { status: "authenticated" },
        usageLimits: {
          checkedAt: new Date().toISOString(),
          windows: [{ id: "shared-5h", kind: "session", label: "Claude & GPT (shared) · 5-hour", usedPercent: 0 }],
          unavailable: { reason: "probeFailed", message: "Couldn't refresh. Showing the last reading." },
        },
        models: [{ slug: "gpt-sol", name: "GPT Sol" }],
      },
    ],
  }),
  ensureScratchProject: async () => "p-scratch",
  sendMessage: async (threadId: string, _key: string, text: string) => {
    log(`DEMO message thread=${threadId} text=${JSON.stringify(text)}`);
    const entry = shell.threads.get(threadId);
    (messages[threadId] ??= []).push({ role: "user", text });
    if (entry) shell.threads.set(threadId, { ...entry, status: "running", updatedAt: new Date().toISOString() });
  },
  setModel: async (threadId: string, selection: any) => {
    log(`DEMO model thread=${threadId} selection=${JSON.stringify(selection)}`);
    const entry = shell.threads.get(threadId);
    if (entry) shell.threads.set(threadId, { ...entry, modelSelection: selection });
  },
  setRuntimeMode: async (threadId: string, runtimeMode: string) => {
    log(`DEMO access thread=${threadId} mode=${runtimeMode}`);
    const entry = shell.threads.get(threadId);
    if (entry) shell.threads.set(threadId, { ...entry, runtimeMode });
  },
  refreshProviders: async () => log("DEMO usage refresh"),
  launchThread: async (input: any) => {
    log(`DEMO launch project=${input.projectId} mode=${input.runtimeMode} model=${input.modelSelection.model} text=${JSON.stringify(input.text)}`);
    const id = `t-new-${Date.now()}`;
    shell.threads.set(id, thread({ id, title: input.text, projectId: input.projectId, runtimeMode: input.runtimeMode, modelSelection: input.modelSelection }));
    return { threadId: id };
  },
  stopThread: async (threadId: string) => {
    log(`DEMO stop thread=${threadId}`);
    delete questions[threadId];
    const entry = shell.threads.get(threadId);
    if (entry) shell.threads.set(threadId, { ...entry, status: "interrupted", pendingRuntimeRequest: null, updatedAt: new Date().toISOString() });
  },
};

const macShell = new ShellState();
macShell.apply({
  kind: "snapshot",
  snapshot: {
    threads: [thread({ id: "t-mac", title: "Fix the iOS build", projectId: "p-ios", status: "completed" })],
    projects: [{ id: "p-ios", title: "iOS app" }],
  },
});
messages["t-mac"] = [{ role: "assistant", text: "The iOS build passes now." }];

/** Project commands act on whichever machine they were sent to. */
const projectCommands = (shell: ShellState, label: string) => ({
  createNamedProject: async (name: string) => {
    log(`DEMO new-project device=${label} name=${JSON.stringify(name)}`);
    const projectId = `p-new-${Date.now()}`;
    shell.apply({ kind: "project.updated", project: { id: projectId, title: name } });
    return { projectId, workspaceRoot: `/projects/${name}` };
  },
  addProjectFolder: async (key: string, title: string, workspaceRoot: string) => {
    log(`DEMO add-folder device=${label} path=${JSON.stringify(workspaceRoot)}`);
    shell.apply({ kind: "project.updated", project: { id: key, title, workspaceRoot } });
  },
  browseFolders: async (partialPath: string) => {
    const dir = partialPath === "~" ? "/home/demo" : partialPath.replace(/\/+$/, "");
    const children: Record<string, string[]> = { "/home/demo": ["Projects", ".cache"], "/home/demo/Projects": ["web-app"] };
    return { parentPath: dir, entries: (children[dir] ?? []).map((name) => ({ name, fullPath: `${dir}/${name}` })) };
  },
  lookupRepository: async (_provider: string, repository: string) => {
    if (repository.endsWith("/missing")) throw new Error("not found");
    return { nameWithOwner: repository };
  },
  startClone: async (input: any) => {
    log(`DEMO clone device=${label} repo=${input.repository} to=${input.destinationPath}`);
    shell.apply({ kind: "project.updated", project: { id: input.key, title: input.title } });
  },
});

const port = Number(process.env.T3_WATCH_PORT ?? 8787);
createServer({
  store,
  devices: [
    { id: "local", label: "Linux box", shell, t3: { ...t3, ...projectCommands(shell, "Linux box"), getConfig: async () => ({ ...(await t3.getConfig()), newProjectsRoot: "/projects" }) } as any },
    { id: "mac", label: "Mac Studio", shell: macShell, t3: { ...t3, ...projectCommands(macShell, "Mac Studio"), getConfig: async () => ({ ...(await t3.getConfig()), newProjectsRoot: "/Users/demo/Projects" }) } as any },
  ],
  log,
  pushEnabled: false,
}).listen(port, "127.0.0.1", () => {
  log(`demo helper on http://127.0.0.1:${port}`);
  log(`Pairing code: ${store.createPairingCode().code}`);
});
