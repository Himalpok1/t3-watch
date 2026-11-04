import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Store } from "../src/store.ts";

// The running helper and the `revoke-all` command are separate processes sharing one folder.
function pair(store: Store): string {
  const { code } = store.createPairingCode();
  const token = store.redeemPairingCode(code, "Watch");
  assert.ok(token);
  return token;
}

test("revoke-all from another process takes effect at once and can't be undone by a later save", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3-store-"));
  try {
    const running = new Store(dir);
    const token = pair(running);
    assert.equal(running.isAuthorized(token), true);

    assert.equal(new Store(dir).revokeAll(), 1);
    assert.equal(running.isAuthorized(token), false, "the running helper sees the revoke");

    running.setPushToken(token, "push"); // Would have rewritten the old devices.
    running.dropPushToken("anything");
    assert.equal(new Store(dir).isAuthorized(token), false, "still revoked after a restart");
    assert.equal(new Store(dir).deviceCount(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a device paired after a revoke from another process doesn't bring the old ones back", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3-store-"));
  try {
    const running = new Store(dir);
    const old = pair(running);
    new Store(dir).revokeAll();
    const fresh = pair(running);
    const restarted = new Store(dir);
    assert.equal(restarted.isAuthorized(old), false);
    assert.equal(restarted.isAuthorized(fresh), true);
    assert.equal(restarted.deviceCount(), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("revoke-all cancels a pending pairing code", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3-store-"));
  try {
    const store = new Store(dir);
    const { code } = store.createPairingCode();
    store.revokeAll();
    assert.equal(store.hasActivePairingCode(), false);
    assert.equal(store.redeemPairingCode(code, "Watch"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
