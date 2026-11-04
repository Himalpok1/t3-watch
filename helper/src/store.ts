// Everything the helper persists: device tokens (hashed), push tokens, pairing codes. Owner-only files.
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CODE_TTL_MS = 5 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;

interface StoreData {
  devices: { tokenHash: string; label: string; pushToken: string | null; widgetPushToken?: string | null; createdAt: string }[];
}

const sha256 = (value: string) => createHash("sha256").update(value).digest();
const hex = (value: string) => sha256(value).toString("hex");

export class Store {
  private dir: string;
  private data: StoreData = { devices: [] };
  private loadedStamp: string | null = null;
  private codeAttempts = 0;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    this.refresh();
  }

  private stamp(): string | null {
    try {
      const { ino, mtimeMs, size } = statSync(this.path("devices.json"));
      return `${ino}:${mtimeMs}:${size}`;
    } catch {
      return null;
    }
  }

  /**
   * `revoke-all` runs as its own process, so the file on disk always wins over what's in memory.
   * Otherwise the running helper would keep honoring revoked tokens, and its next save would restore them.
   */
  private refresh(): void {
    const stamp = this.stamp();
    if (stamp === this.loadedStamp) return;
    this.data = stamp === null ? { devices: [] } : JSON.parse(readFileSync(this.path("devices.json"), "utf8"));
    this.loadedStamp = stamp;
  }

  private path(name: string): string {
    return join(this.dir, name);
  }

  private save(): void {
    const temp = this.path(`devices.json.${process.pid}.tmp`);
    writeFileSync(temp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(temp, this.path("devices.json"));
    this.loadedStamp = this.stamp();
  }

  readT3Token(): string | null {
    const path = this.path("t3-token");
    return existsSync(path) ? readFileSync(path, "utf8").trim() || null : null;
  }

  createPairingCode(): { code: string; expiresAt: Date } {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = new Date(Date.now() + CODE_TTL_MS);
    writeFileSync(
      this.path("pairing.json"),
      JSON.stringify({ hash: hex(code), expiresAt: expiresAt.toISOString(), attempts: 0 }),
      { mode: 0o600 },
    );
    return { code, expiresAt };
  }

  hasActivePairingCode(): boolean {
    return this.readPairing() !== null;
  }

  private readPairing(): { hash: string; expiresAt: string; attempts: number } | null {
    const path = this.path("pairing.json");
    if (!existsSync(path)) return null;
    try {
      const pairing = JSON.parse(readFileSync(path, "utf8"));
      if (Date.parse(pairing.expiresAt) <= Date.now() || pairing.attempts >= MAX_CODE_ATTEMPTS) {
        rmSync(path, { force: true });
        return null;
      }
      return pairing;
    } catch {
      rmSync(path, { force: true });
      return null;
    }
  }

  /** One-time and attempt-limited, so a public endpoint can't be brute forced. */
  redeemPairingCode(code: string, label: string): string | null {
    const pairing = this.readPairing();
    if (!pairing) return null;
    const matches = timingSafeEqual(sha256(code), Buffer.from(pairing.hash, "hex"));
    if (!matches) {
      writeFileSync(this.path("pairing.json"), JSON.stringify({ ...pairing, attempts: pairing.attempts + 1 }), {
        mode: 0o600,
      });
      return null;
    }
    rmSync(this.path("pairing.json"), { force: true });
    this.refresh();
    const token = randomBytes(32).toString("base64url");
    this.data.devices.push({
      tokenHash: hex(token),
      label: label.slice(0, 60),
      pushToken: null,
      createdAt: new Date().toISOString(),
    });
    this.save();
    return token;
  }

  private findDevice(token: string) {
    const candidate = sha256(token);
    return this.data.devices.find((device) => timingSafeEqual(candidate, Buffer.from(device.tokenHash, "hex")));
  }

  isAuthorized(token: string): boolean {
    this.refresh();
    return this.findDevice(token) !== undefined;
  }

  setPushToken(token: string, pushToken: string): void {
    this.refresh();
    const device = this.findDevice(token);
    if (!device) return;
    device.pushToken = pushToken;
    this.save();
  }

  setWidgetPushToken(token: string, pushToken: string): void {
    this.refresh();
    const device = this.findDevice(token);
    if (!device || device.widgetPushToken === pushToken) return;
    device.widgetPushToken = pushToken;
    this.save();
  }

  widgetPushTokens(): string[] {
    this.refresh();
    return this.data.devices.flatMap((device) => (device.widgetPushToken ? [device.widgetPushToken] : []));
  }

  dropWidgetPushToken(pushToken: string): void {
    this.refresh();
    for (const device of this.data.devices) if (device.widgetPushToken === pushToken) device.widgetPushToken = null;
    this.save();
  }

  pushTokens(): string[] {
    this.refresh();
    return this.data.devices.flatMap((device) => (device.pushToken ? [device.pushToken] : []));
  }

  dropPushToken(pushToken: string): void {
    this.refresh();
    for (const device of this.data.devices) if (device.pushToken === pushToken) device.pushToken = null;
    this.save();
  }

  revokeAll(): number {
    this.refresh();
    const count = this.data.devices.length;
    this.data.devices = [];
    this.save();
    rmSync(this.path("pairing.json"), { force: true });
    return count;
  }

  deviceCount(): number {
    this.refresh();
    return this.data.devices.length;
  }
}
