import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "../src/t3Client.ts";

class FakeSocket {
  sent: any[] = [];
  listeners = new Map<string, (event: any) => void>();
  url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {}
  addEventListener(type: string, listener: (event: any) => void) {
    this.listeners.set(type, listener);
  }
  emit(type: string, event: any = {}) {
    this.listeners.get(type)?.(event);
  }
  frame(message: unknown) {
    this.emit("message", { data: JSON.stringify(message) });
  }
}

async function setup() {
  const items: any[] = [];
  let socket!: FakeSocket;
  let authorization = "";
  const client = new T3Client({
    baseUrl: "http://127.0.0.1:3773",
    token: "tok",
    onShellItem: (item) => items.push(item),
    fetchFn: (async (_url: unknown, init: any) => {
      authorization = init.headers.authorization;
      return new Response(JSON.stringify({ ticket: "tick" }));
    }) as typeof fetch,
    socketFactory: (url) => (socket = new FakeSocket(url)),
  });
  client.start();
  await new Promise((resolve) => setImmediate(resolve));
  socket.emit("open");
  return { client, socket, items, authorization };
}

test("connects with a ticket and the protocol version, then subscribes", async () => {
  const { client, socket, authorization } = await setup();
  assert.equal(authorization, "Bearer tok");
  assert.match(socket.url, /^ws:\/\/127\.0\.0\.1:3773\/ws\?orchestrationProtocol=2&wsTicket=tick$/);
  assert.equal(socket.sent[0].tag, "orchestration.subscribeShell");
  client.stop();
});

test("stream chunks are delivered and acknowledged", async () => {
  const { client, socket, items } = await setup();
  const id = socket.sent[0].id;
  socket.frame({ _tag: "Chunk", requestId: id, values: [{ kind: "synchronized" }] });
  assert.deepEqual(items, [{ kind: "synchronized" }]);
  assert.deepEqual(socket.sent.at(-1), { _tag: "Ack", requestId: id });
  client.stop();
});

test("approvals dispatch the exact respond command and resolve on success", async () => {
  const { client, socket } = await setup();
  const result = client.respondToApproval("t1", "r1", "accept");
  const request = socket.sent.at(-1);
  assert.equal(request.tag, "orchestration.dispatchCommand");
  assert.deepEqual({ ...request.payload, commandId: "x" }, {
    type: "runtime-request.respond",
    commandId: "x",
    threadId: "t1",
    requestId: "r1",
    decision: "accept",
  });
  socket.frame({ _tag: "Exit", requestId: request.id, exit: { _tag: "Success", value: { sequence: 7 } } });
  assert.deepEqual(await result, { sequence: 7 });
  client.stop();
});

test("questions and stop dispatch the exact commands", async () => {
  const { client, socket } = await setup();
  const answering = client.answerQuestion("t1", "q1", { db: "postgres" }).catch(() => {});
  assert.deepEqual({ ...socket.sent.at(-1).payload, commandId: "x" }, {
    type: "runtime-request.respond",
    commandId: "x",
    threadId: "t1",
    requestId: "q1",
    answers: { db: "postgres" },
  });
  const stopping = client.stopThread("t1").catch(() => {});
  assert.deepEqual({ ...socket.sent.at(-1).payload, commandId: "x" }, { type: "thread.stop", commandId: "x", threadId: "t1" });
  client.stop();
  await Promise.all([answering, stopping]);
});

test("messages, model changes and launches use the phone's exact shapes", async () => {
  const { client, socket } = await setup();
  const pending = [
    client.sendMessage("t1", "key-1", "hello"),
    client.setModel("t1", { instanceId: "claude", model: "haiku" }),
    client.launchThread({ key: "key-2", projectId: "p1", text: "fix the login page\nthen test it", modelSelection: { instanceId: "claude", model: "haiku" }, runtimeMode: "approval-required" }),
  ].map((call) => call.catch(() => {}));
  const [message, model, launch] = socket.sent.slice(-3);
  assert.deepEqual(message.payload, {
    type: "message.dispatch",
    commandId: "key-1",
    createdBy: "user",
    creationSource: "mobile",
    threadId: "t1",
    messageId: "key-1",
    text: "hello",
    attachments: [],
    deliveryIntent: "auto",
    dispatchMode: { type: "start_immediately" },
  });
  assert.equal(model.payload.type, "thread.model-selection.set");
  assert.equal(launch.tag, "orchestration.launchThread");
  assert.equal(launch.payload.title, "fix the login page");
  assert.equal(launch.payload.generateTitle, true);
  assert.deepEqual(launch.payload.workspaceStrategy, { type: "root" });
  assert.deepEqual(launch.payload.initialMessage, { messageId: "key-2", text: "fix the login page\nthen test it", attachments: [] });
  client.stop();
  await Promise.all(pending);
});

test("project commands use the phone's exact shapes, and clone progress is optional", async () => {
  const { client, socket } = await setup();
  const pending = [
    client.createNamedProject("Site"),
    client.addProjectFolder("key-1", "code", "/home/me/code"),
    client.browseFolders("~"),
    client.lookupRepository("github", "a/b"),
    client.startClone({ key: "key-2", title: "b", provider: "github", repository: "a/b", destinationPath: "/p/b" }),
  ].map((call: Promise<unknown>) => call.catch(() => {}));
  const [named, folder, browse, lookup, clone] = socket.sent.slice(-5);
  assert.deepEqual([named.tag, named.payload], ["projects.createNew", { name: "Site" }]);
  assert.deepEqual([folder.tag, folder.payload], [
    "projects.mutate",
    { type: "project.create", commandId: "key-1", projectId: "key-1", title: "code", workspaceRoot: "/home/me/code" },
  ]);
  assert.deepEqual([browse.tag, browse.payload], ["filesystem.browse", { partialPath: "~" }]);
  assert.deepEqual([lookup.tag, lookup.payload], ["sourceControl.lookupRepository", { provider: "github", repository: "a/b" }]);
  assert.equal(clone.tag, "projectClone.start");
  assert.equal(clone.payload.projectId, "key-2");
  assert.equal(clone.payload.destinationPath, "/p/b");
  assert.ok(Date.parse(clone.payload.createdAt));
  client.stop();
  await Promise.all(pending);
});

test("clone progress is delivered, and losing it doesn't drop the connection", async () => {
  const snapshots: any[] = [];
  let socket!: FakeSocket;
  const client = new T3Client({
    baseUrl: "http://127.0.0.1:3773",
    token: "tok",
    onShellItem: () => {},
    onCloneSnapshots: (value) => snapshots.push(value),
    fetchFn: (async () => new Response(JSON.stringify({ ticket: "tick" }))) as typeof fetch,
    socketFactory: (url) => (socket = new FakeSocket(url)),
  });
  client.start();
  await new Promise((resolve) => setImmediate(resolve));
  socket.emit("open");
  const subscribe = socket.sent.find((message) => message.tag === "subscribeProjectClones");
  assert.ok(subscribe);
  socket.frame({ _tag: "Chunk", requestId: subscribe.id, values: [[{ projectId: "p", phase: "running" }]] });
  assert.deepEqual(snapshots, [[{ projectId: "p", phase: "running" }]]);
  socket.frame({ _tag: "Exit", requestId: subscribe.id, exit: { _tag: "Failure", cause: [] } });
  assert.equal(client.connected, true);
  client.stop();
});

test("failures and lost connections reject pending calls", async () => {
  const { client, socket } = await setup();
  const failing = client.getThreadProjection("t1");
  socket.frame({ _tag: "Exit", requestId: socket.sent.at(-1).id, exit: { _tag: "Failure", cause: [{ _tag: "Fail" }] } });
  await assert.rejects(failing);
  const lost = client.getThreadProjection("t2");
  socket.emit("close", { code: 1006 });
  await assert.rejects(lost);
  assert.equal(client.connected, false);
  client.stop();
});
