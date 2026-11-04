import assert from "node:assert/strict";
import { test } from "node:test";
import { WidgetPushScheduler } from "../src/widgetPush.ts";
import type { WatchSummary } from "../src/threads.ts";

const summary = (over: Partial<WatchSummary> = {}): WatchSummary => ({ connected: true, needsYou: 0, running: 0, failed: 0, top: null, ...over });

function setup(t: any) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  let sends = 0;
  const scheduler = new WidgetPushScheduler(() => (sends += 1));
  t.after(() => scheduler.stop());
  return { scheduler, sends: () => sends, tick: (ms: number) => t.mock.timers.tick(ms) };
}

test("the first look is only a baseline", (t) => {
  const { scheduler, sends, tick } = setup(t);
  scheduler.note(summary({ needsYou: 3 }));
  tick(60 * 60_000);
  assert.equal(sends(), 0);
});

test("a change settles for a moment, then sends once", (t) => {
  const { scheduler, sends, tick } = setup(t);
  scheduler.note(summary());
  scheduler.note(summary({ needsYou: 1 }));
  scheduler.note(summary({ needsYou: 1, top: { title: "other", state: "approval" } }));
  tick(1_999);
  assert.equal(sends(), 0);
  tick(1);
  assert.equal(sends(), 1);
  tick(60 * 60_000);
  assert.equal(sends(), 1, "a title change alone isn't worth a push");
});

test("a change that reverts before sending costs nothing", (t) => {
  const { scheduler, sends, tick } = setup(t);
  scheduler.note(summary());
  scheduler.note(summary({ needsYou: 1 }));
  tick(500);
  scheduler.note(summary());
  tick(60 * 60_000);
  assert.equal(sends(), 0);
});

test("what needs you goes out quickly, but thread counts wait", (t) => {
  const { scheduler, sends, tick } = setup(t);
  scheduler.note(summary());
  scheduler.note(summary({ needsYou: 1 }));
  tick(2_000);
  assert.equal(sends(), 1);

  // A run starting is routine, so it waits out the longer gap.
  scheduler.note(summary({ needsYou: 1, running: 1 }));
  tick(4 * 60_000);
  assert.equal(sends(), 1);
  tick(60_000);
  assert.equal(sends(), 2);

  // Needing you jumps the queue, but is still limited.
  scheduler.note(summary({ needsYou: 2, running: 1 }));
  tick(30_000);
  assert.equal(sends(), 3);
  scheduler.note(summary({ needsYou: 3, running: 1 }));
  tick(29_000);
  assert.equal(sends(), 3, "at most one every 30 seconds");
  tick(1_000);
  assert.equal(sends(), 4);
});

test("an urgent change overtakes a routine one already waiting", (t) => {
  const { scheduler, sends, tick } = setup(t);
  scheduler.note(summary());
  scheduler.note(summary({ needsYou: 1 }));
  tick(2_000);
  assert.equal(sends(), 1);
  scheduler.note(summary({ needsYou: 1, running: 1 }));
  tick(60_000);
  assert.equal(sends(), 1, "still waiting");
  scheduler.note(summary({ needsYou: 2, running: 1 }));
  tick(2_000);
  assert.equal(sends(), 2, "didn't wait for the routine timer");
});

test("going offline reaches the complication, on the slower schedule", (t) => {
  const { scheduler, sends, tick } = setup(t);
  scheduler.note(summary());
  scheduler.note(summary({ connected: false }));
  tick(2_000);
  assert.equal(sends(), 1, "nothing was sent recently, so there's no gap to wait out");
  scheduler.note(summary({ connected: true }));
  tick(4 * 60_000);
  assert.equal(sends(), 1);
  tick(60_000);
  assert.equal(sends(), 2);
});
