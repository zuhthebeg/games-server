# StackEye — isolated broadcast pilot

One standalone Cloudflare Worker with Static Assets and a SQLite Durable Object binding on the existing account's **already registered** `workers.dev` subdomain. No custom DNS, new paid services, shared Pages, ranking CORS, room protocol or D1 changes. Only `/v1/*` routes enter Worker compute; assets are served by the platform. The playable broadcast mode is intentionally unranked and loads no wallet, login or analytics. The existing game site and rank path remain unchanged; initial discovery is a direct opt-in URL to the dedicated origin, not a cross-origin embed. Nothing on the production game has to launch the pilot. Optional later discovery should be a `rel="noopener noreferrer"` link to the verified play origin, never a link carrying a capability.

## Protocol, privacy and limits

* `POST /v1/stackeye` issues independent random 128-bit read and 256-bit write capabilities. `/v1/stackeye/socket` upgrades use `Origin` on the same origin and `Sec-WebSocket-Protocol` offers (`stackeye-v2`, read, optionally write); only the literal protocol is returned. Capabilities are not in paths or queries. Revoke is a single `DELETE` with both keys in headers. Viewer URLs use `/stackeye/watch/#<locale>.<read>`; no keys in referrers or cookies. Do not enable raw request/header, response-body or WS capture. TLS protects the bytes in transit, not against the relay operator or a forwarded read URL.
* A viewer socket sends no application messages; if it does so it is closed. Only the authenticated publisher can update, keep alive, or revoke. At most four concurrent viewers plus one publisher, and 32 successful total attachments per session. The DO holds only the latest visual frame (1 KiB and up to 20 blocks), in memory. No tap log, rank credential, identity or replay. The admission gate persists one `{UTC day, count}` row, not a session roster. Full compact frames at start/drop/end, coalesced at 350 ms; 7 s resync during movement (locally extrapolated bounce with reduced-motion support) or a one-byte idle heartbeat. No polling or browser application heartbeats from viewers.
* Revoke closes both sides. Otherwise closed after 20 s without an accepted publication and 30 min absolute; server timers and checks both enforce this. Restarts/eviction may expire early. Browser watchdogs independently stop no later than 20 s without valid application data or 30 min from start, earlier when told by the server. A tab suspended by the OS can only update UI when scheduled again; resumed callbacks check deadlines before sending. Both sides permit at most four consecutive failed upgrades and six attempts per connection lifetime (including initial), with backoff; valid app data, not an open socket, resets consecutive failures. A viewer refresh starts a new bounded page attempt; server lifetime/attachment budgets are unchanged by reloads.
* Normal one publisher/one viewer: 3 Worker requests (create + 2 upgrades), 4 DO HTTP requests (adds one admission check); optional revoke adds 1 at each layer. No CORS preflights. Publisher ceiling incl. failure: 1 create + ≤6 upgrades + ≤1 revoke, viewer ≤6 upgrades per page. A rejected upgrade (including an expired/revoked link) is opaque in browsers and takes at most 4 attempts for that page when all fail; an explicit terminal close on an active socket makes no further attempts. Maximum accepted frames per session ≤7,200 at server cadence (4/s; official Cloudflare DO compute request billing is 20 inbound messages : 1 request equivalent); normal stationary play produces roughly 258 messages per 30 min, excluding transitions.
* 16 admissions/UTC day (at most 32 cohorts overlapping a rollover), per-IP 3 creates/min and 30 other API calls/min. Conservative created-session allowance at 128 MiB active duration: 16 × 1800 s × 0.128 GB = 3,687 GB-s; count both cohorts pessimistically ≤7,373 GB-s plus provider idle/close/gate overhead. At most ~12k connection + publication DO billed requests when conservatively charging the same 32 full sessions with 32 upgrades each. Public traffic and invalid upgrade attempts **are not** globally bounded by the admission gate; IP limits are best-effort and existing account usage shares the provider allowance. Do not treat this as a DDoS control or guarantee of zero billing on a paid account. See [CF limits](https://developers.cloudflare.com/workers/platform/limits/) and [DO pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).

## Local only (Node 24; games-server dependencies from `npm ci`)

```sh
# From games-server; use fresh dist and an isolated Workerd state directory
node "$GAMES/stackeye/watch/build.cjs" "$PWD/stackeye-watch/dist" http://127.0.0.1:19349
node --test stackeye-watch/index.test.mjs tests/stackeye-ranking.test.mjs
WRANGLER_SEND_METRICS=false npx wrangler dev --local --ip 127.0.0.1 --port 19349 \
  --persist-to /tmp/stackeye-watch-local-state --config stackeye-watch/wrangler.toml
# in another shell
node stackeye-watch/idle-e2e.mjs
```

Run from the client worktree in another shell (Playwright/Chromium and `jsqr@1.4.0` installed locally and available via `NODE_PATH`):

```sh
node --test stackeye/stackeye-rules.test.cjs stackeye/watch/transport.test.cjs
node stackeye/build-lang-pages.cjs --check
node stackeye/watch/watch-e2e.cjs
```

Run idle test and browser test one at a time so they don't share the three-admissions-per-minute loopback limiter with other runs (or use fresh local state). The browser test blocks all off-loopback traffic, including ranking. `wrangler deploy --dry-run --outdir /tmp/stackeye-watch-bundle --config stackeye-watch/wrangler.toml` bundles locally; use `WRANGLER_SEND_METRICS=false`.

## Operational hold — requires independent approval and authorized evidence

1. Account owner verifies the already registered `workers.dev` subdomain and unused `stackeye-watch` script name, Workers **Free** and shared remaining request/DO/SQLite budget, and no automatic analytics/injection/Logpush/tail or captured capability headers/body for this Worker. Verify rolling usage against the budgets above; keep it a limited pilot. Unavailable/denied evidence means **do not deploy**. Do not enable a paid plan, change account-wide settings, register new DNS, add a Custom Domain or modify an existing deployment to bypass the hold.
2. Rebuild `dist` with the exact verified `https://stackeye-watch.<subdomain>.workers.dev` origin, then preview the bundle with the dry-run. In an approved release, deploy only the standalone Worker including allowlisted assets. Verify served header CSP, no external scripts or requests, HTTPS/WSS and clipboard/QR on two fresh devices. Confirm no real ranking POST (block with test routes). No public Pages rollout is required for this pilot.
3. Rollback is to disable the dedicated worker exposure (links expire; existing game and ranking stay live). Never repoint or overwrite any existing zone/record for this pilot.
