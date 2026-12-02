# StackEye watch relay — review candidate

This is a standalone Worker, not a route on the shared Pages relay. The game-room protocol considers sockets players, so this transport deliberately does not join or modify any room, and has no binding to rank data, identity, D1, KV, or another game.

`POST /v1/stackeye` issues independent random read (128-bit) and publisher (256-bit) capabilities. `GET` needs only the read key; `PUT` and `DELETE` additionally need the publishing key. The key rides in a custom header, not an API URL. The client shares the read key in the static viewer fragment; no cookie or referrer is sent. CORS is fixed to the game origin; capabilities, not CORS, authorize writes. Do not log request headers, response bodies, or browser fragments.

Each Durable Object holds only the latest validated frame (up to 20 recent tower blocks, maximum 1 KiB input) in memory. It has no replay, list endpoint, account, persistent data, or analytics. Random capability holders can read until explicit revoke, 20 seconds without an accepted publisher update, or 30 minutes from issue (whichever comes first). The DO can lose a session early on eviction, restart, or release; the player can opt in again. Viewers cannot extend the lifetime. Per-source, per-method edge rate limits are abuse controls (CF-supplied IP, no app logging/persistence), not authentication; writes are additionally capped at 10 Hz per session. The polling design targets small companion-device audiences, not mass broadcast. The same-IP edge cap can throttle multiple viewers on a shared network. With a continuously playing publisher and one viewer, budget up to ~26k Worker/DO requests per 30-minute session combined per layer, plus CORS preflight; typical sessions with idle/game-over frames are lower. Monitor limits, latency and cost before expanding.

## Local verification (no remote writes)

At the games-server root (Node 24; `npm ci`):

```sh
node --test stackeye-watch/index.test.mjs tests/stackeye-ranking.test.mjs
WRANGLER_SEND_METRICS=false npx wrangler dev --local --ip 127.0.0.1 --port 19343 \
  --config stackeye-watch/wrangler.toml --var GAME_ORIGIN:http://127.0.0.1:19342
```

From the client `games` root, in another shell:

```sh
python3 -m http.server 19342 --bind 127.0.0.1
```

Install test dependencies separately (`npm install --prefix /tmp/stackeye-watch-test playwright@1.61.1 jsqr@1.4.0`, `/tmp/stackeye-watch-test/node_modules/.bin/playwright install chromium`); in the client worktree run `NODE_PATH=/tmp/stackeye-watch-test/node_modules node stackeye/watch/watch-e2e.cjs`. The browser test routes rank writes to a synthetic 503 and denies all off-loopback network.

## After independent approval only

1. Check the Cloudflare account supports SQLite-backed DOs and Rate Limit bindings; review quota and hostname ownership. Dry-run: `npx wrangler deploy --config stackeye-watch/wrangler.toml --dry-run --outdir /tmp/stackeye-watch-bundle`.
2. Deploy the Worker separately; attach `stackeye-watch.cocy.io` as a Worker Custom Domain (not a route on `relay.cocy.io`). No D1 or shared Pages changes; no changes to the existing publishing workflow. Keep Worker observability off; bypass Cloudflare analytics/beacon, Rocket Loader and header/body capture for viewer/relay; don't weaken the viewer CSP. On the viewer path, verify the delivered HTML and network have no third-party analytics.
3. Verify HTTPS/CORS/status and TTL, then publish the client. Test on separate devices with application-level ranking writes blocked. If rollback is needed, detach/disable the dedicated Worker domain (active links end); revert the client commit. Solo/rank remain operational if the watch relay is offline.
