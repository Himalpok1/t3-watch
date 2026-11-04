import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http2 from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ApnsClient, CATEGORY_APPROVE, CATEGORY_REVIEW, approvalPush, makeApnsJwt } from "../src/apns.ts";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;

const detail = (over: any = {}) => ({
  threadId: "t1",
  threadTitle: "T",
  requestId: "r1",
  kind: "command",
  prompt: "npm test",
  truncated: false,
  reason: null,
  appName: null,
  canApprove: true,
  blockedReason: null,
  ...over,
});

test("the JWT is a valid raw ES256 signature", () => {
  const [header, claims, signature] = makeApnsJwt(pem, "KEY", "TEAM", 1000).split(".");
  assert.deepEqual(JSON.parse(Buffer.from(header!, "base64url").toString()), { alg: "ES256", kid: "KEY" });
  assert.deepEqual(JSON.parse(Buffer.from(claims!, "base64url").toString()), { iss: "TEAM", iat: 1000 });
  const raw = Buffer.from(signature!, "base64url");
  assert.equal(raw.length, 64);
  assert.ok(
    verify("sha256", Buffer.from(`${header}.${claims}`), { key: createPublicKey(privateKey), dsaEncoding: "ieee-p1363" }, raw),
  );
});

test("Approve appears only when the notification shows the whole request", () => {
  const category = (over: any) => (approvalPush(detail(over)).body.aps as any).category;
  assert.equal(category({}), CATEGORY_APPROVE);
  assert.equal(category({ prompt: "x".repeat(1001) }), CATEGORY_REVIEW);
  assert.equal(category({ canApprove: false }), CATEGORY_REVIEW);
  assert.equal(category({ reason: "The agent wants network access" }), CATEGORY_REVIEW, "the notification can't show the reason");
  assert.equal(category({ prompt: null, canApprove: false }), CATEGORY_REVIEW);
});

test("a push is sent as APNs expects", async (t) => {
  const seen: any[] = [];
  const server = http2.createServer();
  server.on("stream", (stream, headers) => {
    let body = "";
    stream.on("data", (chunk) => (body += chunk));
    stream.on("end", () => {
      seen.push({ headers, body });
      const bad = String(headers[":path"]).endsWith("/gone");
      stream.respond({ ":status": bad ? 410 : 200 });
      stream.end(bad ? JSON.stringify({ reason: "Unregistered" }) : "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const keyDir = mkdtempSync(join(tmpdir(), "apns-"));
  t.after(() => rmSync(keyDir, { recursive: true, force: true }));
  const keyPath = join(keyDir, "k.p8");
  writeFileSync(keyPath, pem);
  const client = new ApnsClient({
    keyPath,
    keyId: "KEY",
    teamId: "TEAM",
    bundleId: "com.example.watch",
    host: `http://127.0.0.1:${(server.address() as any).port}`,
  });
  const ok = await client.send("abc", approvalPush(detail()));
  assert.deepEqual(ok, { ok: true, status: 200 });
  assert.equal(seen[0].headers["apns-topic"], "com.example.watch");
  assert.equal(seen[0].headers["apns-push-type"], "alert");
  assert.equal(seen[0].headers[":path"], "/3/device/abc");
  assert.equal(JSON.parse(seen[0].body).requestId, "r1");
  assert.deepEqual(await client.send("gone", approvalPush(detail())), { ok: false, status: 410, reason: "Unregistered" });
});

test("a widget reload uses WidgetKit's push type and topic, and carries no data", async (t) => {
  const seen: any[] = [];
  const server = http2.createServer();
  server.on("stream", (stream, headers) => {
    let body = "";
    stream.on("data", (chunk) => (body += chunk));
    stream.on("end", () => {
      seen.push({ headers, body });
      stream.respond({ ":status": 200 });
      stream.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const keyDir = mkdtempSync(join(tmpdir(), "apns-"));
  t.after(() => rmSync(keyDir, { recursive: true, force: true }));
  writeFileSync(join(keyDir, "k.p8"), pem);
  const client = new ApnsClient({ keyPath: join(keyDir, "k.p8"), keyId: "KEY", teamId: "TEAM", bundleId: "com.example.watch", host: `http://127.0.0.1:${(server.address() as any).port}` });
  assert.deepEqual(await client.sendWidgetReload("abc"), { ok: true, status: 200 });
  assert.equal(seen[0].headers["apns-push-type"], "widgets");
  assert.equal(seen[0].headers["apns-topic"], "com.example.watch.push-type.widgets");
  assert.equal(seen[0].headers["apns-collapse-id"], undefined);
  assert.deepEqual(JSON.parse(seen[0].body), { aps: { "content-changed": true } });
});
