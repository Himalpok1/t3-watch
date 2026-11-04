// Direct APNs delivery with a .p8 key. Token auth JWTs are cached; Apple rejects refreshes under 20 min.
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import http2 from "node:http2";
import type { ApprovalDetail, QuestionDetail, ShellEvent } from "./threads.ts";
import { MAX_PUSH_PROMPT_CHARS } from "./threads.ts";

export interface ApnsConfig {
  keyPath: string;
  keyId: string;
  teamId: string;
  bundleId: string;
  host: string;
}

export interface PushPayload {
  collapseId?: string;
  body: Record<string, unknown>;
}

export interface PushResult {
  ok: boolean;
  status: number;
  reason?: string;
}

const JWT_LIFETIME_MS = 40 * 60 * 1000;

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function makeApnsJwt(pem: string, keyId: string, teamId: string, nowSeconds: number): string {
  const header = base64Url(JSON.stringify({ alg: "ES256", kid: keyId }));
  const claims = base64Url(JSON.stringify({ iss: teamId, iat: nowSeconds }));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: createPrivateKey(pem),
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${claims}.${base64Url(signature)}`;
}

export class ApnsClient {
  private config: ApnsConfig;
  private pem: string;
  private jwt: { value: string; at: number } | null = null;

  constructor(config: ApnsConfig) {
    this.config = config;
    this.pem = readFileSync(config.keyPath, "utf8");
  }

  private bearer(): string {
    const now = Date.now();
    if (!this.jwt || now - this.jwt.at > JWT_LIFETIME_MS) {
      this.jwt = {
        value: makeApnsJwt(this.pem, this.config.keyId, this.config.teamId, Math.floor(now / 1000)),
        at: now,
      };
    }
    return this.jwt.value;
  }

  /** Apple spends a separate budget on these and delivers them when it chooses. */
  sendWidgetReload(deviceToken: string): Promise<PushResult> {
    return this.send(deviceToken, WIDGET_RELOAD, "widgets");
  }

  send(deviceToken: string, payload: PushPayload, pushType: "alert" | "widgets" = "alert"): Promise<PushResult> {
    return new Promise((resolve) => {
      const client = http2.connect(this.config.host);
      const finish = (result: PushResult) => {
        client.close();
        resolve(result);
      };
      client.on("error", (error) => finish({ ok: false, status: 0, reason: error.message }));
      const request = client.request({
        ":method": "POST",
        ":path": `/3/device/${deviceToken}`,
        authorization: `bearer ${this.bearer()}`,
        "apns-topic": pushType === "widgets" ? `${this.config.bundleId}.push-type.widgets` : this.config.bundleId,
        "apns-push-type": pushType,
        ...(pushType === "alert" ? { "apns-priority": "10" } : {}),
        ...(payload.collapseId ? { "apns-collapse-id": payload.collapseId.slice(0, 64) } : {}),
      });
      let status = 0;
      let text = "";
      request.setEncoding("utf8");
      request.on("response", (headers) => {
        status = Number(headers[":status"]);
      });
      request.on("data", (chunk) => {
        text += chunk;
      });
      request.on("end", () => {
        let reason: string | undefined;
        try {
          reason = text ? JSON.parse(text).reason : undefined;
        } catch {
          reason = text.slice(0, 200);
        }
        finish({ ok: status === 200, status, ...(reason ? { reason } : {}) });
      });
      request.on("error", (error) => finish({ ok: false, status: 0, reason: error.message }));
      request.setTimeout(15_000, () => {
        request.close(http2.constants.NGHTTP2_CANCEL);
        finish({ ok: false, status: 0, reason: "timeout" });
      });
      request.end(JSON.stringify(payload.body));
    });
  }
}

/** WidgetKit push: tells the complication to reload. It carries no data, so it reveals nothing. */
export const WIDGET_RELOAD: PushPayload = { body: { aps: { "content-changed": true } } };

export const CATEGORY_APPROVE = "T3_APPROVAL";
export const CATEGORY_REVIEW = "T3_APPROVAL_REVIEW";

/**
 * The Approve button exists only when the notification shows the whole request.
 * Anything cut short gets Review and Decline, so nothing is approved unseen.
 */
export function approvalPush(detail: ApprovalDetail): PushPayload {
  const prompt = detail.prompt ?? "";
  // The notification doesn't carry the agent's reason, so a request with one is reviewed in the app.
  const fits = prompt.length > 0 && prompt.length <= MAX_PUSH_PROMPT_CHARS && !detail.reason;
  const label = detail.kind === "command" ? "Run command?" : detail.kind === "file-change" ? "Change files?" : "Approval needed";
  return {
    collapseId: detail.requestId,
    body: {
      aps: {
        alert: {
          title: label,
          subtitle: detail.threadTitle,
          body: fits ? prompt : `${prompt.slice(0, MAX_PUSH_PROMPT_CHARS)}${prompt ? "…" : "Open to review."}`,
        },
        sound: "default",
        category: fits && detail.canApprove ? CATEGORY_APPROVE : CATEGORY_REVIEW,
        "thread-id": detail.threadId,
      },
      threadId: detail.threadId,
      requestId: detail.requestId,
      requestKind: "approval",
    },
  };
}

/** Questions have no quick actions: tapping opens the options, then a review step. */
export function questionPush(detail: QuestionDetail): PushPayload {
  const first = detail.questions[0]?.question ?? "";
  const body = first.length > MAX_PUSH_PROMPT_CHARS ? `${first.slice(0, MAX_PUSH_PROMPT_CHARS)}…` : first;
  return {
    collapseId: detail.requestId,
    body: {
      aps: {
        alert: { title: "Agent has a question", subtitle: detail.threadTitle, body },
        sound: "default",
        "thread-id": detail.threadId,
      },
      threadId: detail.threadId,
      requestId: detail.requestId,
      requestKind: "question",
    },
  };
}

export function eventPush(event: Exclude<ShellEvent, { type: "request" }> | Extract<ShellEvent, { type: "request" }>): PushPayload {
  if (event.type === "request") {
    return {
      collapseId: event.requestId,
      body: {
        aps: {
          alert: { title: "Agent has a question", body: event.title },
          sound: "default",
          "thread-id": event.threadId,
        },
        threadId: event.threadId,
        requestId: event.requestId,
        requestKind: event.kind === "user_input" ? "question" : "approval",
      },
    };
  }
  return {
    collapseId: `${event.threadId}:${event.status}`,
    body: {
      aps: {
        alert: {
          title: event.status === "failed" ? "Agent failed" : "Agent finished",
          subtitle: event.title,
          body: event.message ?? "",
        },
        sound: "default",
        "thread-id": event.threadId,
      },
      threadId: event.threadId,
    },
  };
}
