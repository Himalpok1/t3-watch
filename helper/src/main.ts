import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ApnsClient, approvalPush, eventPush, questionPush } from "./apns.ts";
import { createServer, devicesSummary } from "./server.ts";
import type { Device } from "./server.ts";
import { Store } from "./store.ts";
import { T3Client } from "./t3Client.ts";
import { ShellState, approvalDetail, latestMessage, questionDetail } from "./threads.ts";
import type { ShellEvent } from "./threads.ts";
import { WidgetPushScheduler } from "./widgetPush.ts";

const env = process.env;
const dataDir = env.T3_WATCH_DATA_DIR ?? join(homedir(), ".config", "t3-watch-helper");
const store = new Store(dataDir);
const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

/** Other T3 servers, from t3-servers.json next to the token. This machine is always first. */
function readExtraServers(): { id: string; label: string; baseUrl: string; tokenFile: string }[] {
  const path = join(dataDir, "t3-servers.json");
  if (!existsSync(path)) return [];
  return JSON.parse(readFileSync(path, "utf8"));
}

function serve(): void {
  const token = env.T3_TOKEN ?? store.readT3Token();
  if (!token) {
    console.error(`No T3 token. Put one in ${join(dataDir, "t3-token")} (see README).`);
    process.exit(1);
  }
  const port = Number(env.T3_WATCH_PORT ?? 8787);
  const apns =
    env.APNS_KEY_PATH && env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_BUNDLE_ID
      ? new ApnsClient({
          keyPath: env.APNS_KEY_PATH,
          keyId: env.APNS_KEY_ID,
          teamId: env.APNS_TEAM_ID,
          bundleId: env.APNS_BUNDLE_ID,
          host: env.APNS_PRODUCTION === "1" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com",
        })
      : null;
  if (!apns) log("push disabled: APNS_* not configured");

  const devices: Device[] = [];
  const widgetPush = new WidgetPushScheduler(() => {
    if (!apns) return;
    for (const pushToken of store.widgetPushTokens()) {
      apns
        .sendWidgetReload(pushToken)
        .then((result) => {
          if (result.ok) log("widget reload sent");
          else log(`widget push failed: ${result.status} ${result.reason ?? ""}`);
          if (result.status === 410 || result.reason === "BadDeviceToken") store.dropWidgetPushToken(pushToken);
        })
        .catch((error) => log(`widget push error: ${error.message}`));
    }
  });
  const noteWidgetState = () => widgetPush.note(devicesSummary(devices));

  const connect = (id: string, initialLabel: string, baseUrl: string, serverToken: string) => {
    const { protocol, hostname } = new URL(baseUrl);
    if (protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(hostname)) {
      log(`warning: "${initialLabel}" uses plain http, so its T3 token crosses the network unencrypted unless the link itself is (a tailnet, for example)`);
    }
    const shell = new ShellState();
    const clones = new Map<string, any>();
    const device: Device = { id, label: initialLabel, shell, clones, t3: null as unknown as T3Client };

    const deliver = async (event: ShellEvent) => {
      if (!apns) return;
      const tokens = store.pushTokens();
      if (tokens.length === 0) return;
      let payload = eventPush(event);
      if (event.type === "finished" && !event.message) {
        // Shell threads don't carry message text, so read it, or the notification has no body.
        const projection = await t3.getThreadProjection(event.threadId).catch(() => null);
        const text = latestMessage(projection)?.text;
        if (text) payload = eventPush({ ...event, message: text.length > 300 ? `${text.slice(0, 299)}…` : text });
      }
      if (event.type === "request") {
        const projection = await t3.getThreadProjection(event.threadId);
        if (event.kind === "user_input") {
          const detail = questionDetail(projection, event.threadId, event.requestId);
          if (!detail) return; // Already answered.
          payload = questionPush(detail);
        } else {
          const detail = approvalDetail(projection, event.threadId, event.requestId);
          if (!detail) return; // Already answered.
          payload = approvalPush(detail);
        }
      }
      for (const pushToken of tokens) {
        const result = await apns.send(pushToken, payload);
        if (!result.ok) log(`push failed: ${result.status} ${result.reason ?? ""}`);
        else log(`push sent: ${String((payload.body.aps as any)?.category ?? "no-actions")} for thread ${event.threadId}`);
        if (result.status === 410 || result.reason === "BadDeviceToken") store.dropPushToken(pushToken);
      }
    };

    const t3 = new T3Client({
      baseUrl,
      token: serverToken,
      log: (message) => log(`[${device.label}] ${message}`),
      onConnectionChange: (connected, detail) => {
        log(connected ? `connected to T3 on ${device.label}` : `disconnected from T3 on ${device.label}: ${detail}`);
        noteWidgetState();
      },
      onShellItem: (item) => {
        for (const event of shell.apply(item)) {
          deliver(event).catch((error) => log(`push error: ${error.message}`));
        }
        noteWidgetState();
      },
      onCloneSnapshots: (snapshots) => {
        clones.clear();
        for (const snapshot of snapshots) clones.set(snapshot.projectId, snapshot);
      },
    });
    device.t3 = t3;
    t3.start();

    // The server knows its own name, which beats anything configured here.
    fetch(new URL("/.well-known/t3/environment", baseUrl), { signal: AbortSignal.timeout(10_000) })
      .then((response) => response.json() as Promise<{ label?: string }>)
      .then((descriptor) => {
        if (descriptor.label) device.label = descriptor.label;
      })
      .catch(() => {});
    return device;
  };

  devices.push(
    connect("local", "This computer", env.T3_SERVER_URL ?? "http://127.0.0.1:3773", token),
    ...readExtraServers().map((server) =>
      connect(server.id, server.label, server.baseUrl, readFileSync(join(dataDir, server.tokenFile), "utf8").trim()),
    ),
  );

  const server = createServer({ store, devices, log, pushEnabled: apns !== null });
  // Loopback only: Tailscale Funnel is the sole public route in.
  server.listen(port, "127.0.0.1", () =>
    log(`helper on http://127.0.0.1:${port}, ${devices.length} T3 server(s), ${store.deviceCount()} paired device(s)`),
  );

  const shutdown = () => {
    widgetPush.stop();
    for (const device of devices) (device.t3 as T3Client).stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2_000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

switch (process.argv[2]) {
  case "serve":
    serve();
    break;
  case "pair": {
    const { code, expiresAt } = store.createPairingCode();
    console.log(`Pairing code: ${code}\nExpires at ${expiresAt.toLocaleTimeString()}. Five wrong tries cancels it.`);
    break;
  }
  case "revoke-all":
    console.log(`Revoked ${store.revokeAll()} device(s), effective immediately, and cancelled any pairing code.`);
    break;
  default:
    console.error("usage: node src/main.ts <serve|pair|revoke-all>");
    process.exit(2);
}
