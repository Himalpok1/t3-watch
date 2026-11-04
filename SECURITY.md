# Security

## Reporting a problem

Please report vulnerabilities privately through this repository's **Security** tab
(**Report a vulnerability**), not in a public issue.

## The one thing to understand

**A paired watch's device token is close to a shell on the machine running T3 Code.** It can start
threads and message agents, and an agent in full-access mode acts without asking. The helper is designed to
sit on the public internet because a watch can't join a VPN, so treat that token like an SSH key.

If a watch is lost or a token may have leaked:

```sh
cd helper && npx tsx src/main.ts revoke-all
```

This takes effect immediately, including on a running helper, and cancels any pending pairing code.
Then pair again with `npm run pair`.

## What an unpaired stranger can reach

Only `GET /v1/health`, which returns `{"ok":true}`, and `POST /v1/pair`. Every other path returns 401
before any route matching, so routes can't be discovered. The helper binds to loopback only, and your chosen
HTTPS route is the sole way in.

## What's enforced

- **Pairing codes:** 6 digits from a cryptographic generator, one-time, valid for 5 minutes, cancelled after 5 wrong tries.
- **Device tokens:** 256 random bits, stored only as SHA-256 hashes on the helper and in the watch's Keychain on the device.
- **Fixed routes:** no generic RPC, terminal or file-content routes. Folder browsing returns names of folders only, and hidden folders can't be listed or added.
- **Approvals:** `accept` or `decline` only. Always-allow and session-wide grants stay on the phone.
- **Approve is refused** for provider safety checks, requests with no details, and anything too long to show in full. Decline still works.
- **Stale taps:** every answer re-reads the request from T3, so answering something no longer pending does nothing.
- **Prompts:** read back on the watch before sending, with a warning if the agent has full access. This protects against mishearing, not against a stolen token.

## Known limitations

- **A stranger can block pairing.** The 5-try limit is global, so anyone who knows your address can post wrong codes and cancel each new code. They can't get a token this way, and paired watches keep working, but you may be unable to pair a new one while it continues. Repeated cancellations appear in the helper's log. Don't publish your helper's address.
- **Apple sees notification text.** Approval prompts and message previews travel through Apple Push Notification service as ordinary alert text. Leave the `APNS_` settings unset if that isn't acceptable; the watch then updates only when you open the app.
- **Your HTTPS route sees traffic it terminates.** With Tailscale Funnel, TLS ends on your own machine. Other tunnels or proxies may differ, so check how yours works.
- **Logs can include T3's error text.** The helper's own log lines record ids and lengths rather than prompt text, but errors returned by T3 are logged as received, and T3 could echo input in them.
- **Connection limits:** the helper sets no `maxConnections` and relies on Node's default timeouts.
- **Extra T3 servers:** a non-loopback `http://` server in `t3-servers.json` sends its token unencrypted unless the link itself is encrypted, such as a tailnet. The helper logs a warning at startup.
