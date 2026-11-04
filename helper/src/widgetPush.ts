// Decides when to tell the complication to reload. Apple budgets these, so spending them on every
// status flicker would risk having none left when something starts needing you.
import type { WatchSummary } from "./threads.ts";

const SETTLE_MS = 2_000;
const URGENT_GAP_MS = 30_000;
const NORMAL_GAP_MS = 5 * 60_000;

function signature(summary: WatchSummary): string {
  return `${summary.connected}|${summary.needsYou}|${summary.running}|${summary.failed}`;
}

export class WidgetPushScheduler {
  private send: () => void;
  private lastSent: WatchSummary | null = null;
  private lastSentAt = 0;
  private latest: WatchSummary | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dueAt = 0;

  constructor(send: () => void) {
    this.send = send;
  }

  note(summary: WatchSummary): void {
    this.latest = summary;
    // The first look is just a baseline: the complication refreshes on its own schedule anyway.
    if (!this.lastSent) {
      this.lastSent = summary;
      return;
    }
    if (signature(summary) === signature(this.lastSent)) {
      this.cancel();
      return;
    }
    // What needs you can't wait. Going offline and thread counts can.
    const urgent = summary.needsYou !== this.lastSent.needsYou;
    const gap = urgent ? URGENT_GAP_MS : NORMAL_GAP_MS;
    const due = Math.max(Date.now() + SETTLE_MS, this.lastSentAt + gap);
    if (this.timer && this.dueAt <= due) return;
    this.cancel();
    this.dueAt = due;
    this.timer = setTimeout(() => this.fire(), due - Date.now());
    this.timer.unref?.();
  }

  private fire(): void {
    this.timer = null;
    if (!this.latest) return;
    this.lastSent = this.latest;
    this.lastSentAt = Date.now();
    this.send();
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  stop(): void {
    this.cancel();
  }
}
