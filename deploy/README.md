# Deploy: server (Docker)

The backend (price feed, bot, indexer, read-only API) and the landing page run as one Docker Compose project
on a Linux server, behind the server's nginx. Public endpoints:
**https://api-equitymesh.projectdeadwood.my.id** (API), **https://kinko.projectdeadwood.my.id/app** (dashboard)
and **https://equitymesh.projectdeadwood.my.id** (landing page).

```mermaid
flowchart LR
    NET(["internet"]) -->|"https (GET only, CORS *)"| NGINX["host nginx<br/>api-equitymesh.projectdeadwood.my.id"]
    NGINX -->|"/api/v1/prices/*"| FEED
    NGINX -->|"/api/*"| API
    subgraph DC["docker compose: equitymesh (127.0.0.1 only)"]
        FEED["feed :3000<br/>prices + PriceOracle pushes"]
        BOT["bot<br/>DRY_RUN unless ops.env"]
        NOISE["noise<br/>off unless ops.env"]
        IDX["indexer"]
        API["api :3001<br/>dashboard app /api"]
        DATA[("./data<br/>SQLite, feed state, bot-logs")]
    end
    FEED -->|"http://feed:3000"| BOT
    FEED -->|"http://feed:3000"| NOISE
    NOISE -->|"swaps (noise trader wallet)"| CHAINS
    BOT --> DATA
    IDX --> DATA
    FEED --> DATA
    DATA --> API
    FEED -->|"push prices (deployer wallet)"| CHAINS["Base / Unichain / Sepolia"]
    IDX -->|"read events"| CHAINS
```

| Service | Does | Port | Public |
|---|---|---|---|
| `feed` | Team price feed: HTTP prices + pushes to the PriceOracles | 127.0.0.1:3000 | only `/api/v1/prices/*` via nginx; the admin UI is SSH-tunnel only |
| `bot` | Arbitrage bot. Sends trades only with `DRY_RUN=false` in `ops.env` (default `DRY_RUN=true`) | - | - |
| `noise` | Noise trader: random 3.5-4.5% pushes on one pool at a time, so the bot has gaps to trade. Idle unless `NOISE_MODE=live` in `ops.env` | - | - |
| `indexer` | Pool, hook, router and oracle events into SQLite | - | - |
| `api` | Dashboard app: operator UI + the read-only API ([`docs/API.md`](../docs/API.md)) | 127.0.0.1:3001 | `/api/*` on the API domains (mapped to `/app/api/*`); the whole app at `/app` on kinko.projectdeadwood.my.id ([nginx site](nginx/kinko.projectdeadwood.my.id.conf), GET only); the old app-equitymesh address redirects there |
| `landing` | Static landing page in unprivileged nginx (own image, `landing` compose profile) | 127.0.0.1:3002 | everything, via nginx on its own domain |

One image (`equitymesh-backend`, built from the root [`Dockerfile`](../Dockerfile)) runs the five backend services;
the team feed repo is baked in at a pinned commit (`FEED_COMMIT`). Keys are never in the image:
`contracts/.env` is mounted read-only into feed, bot, noise and indexer only.

## Server layout

```
/opt/equitymesh/app/            git clone of this repo (main)
├── contracts/.env              keys + RPC URLs (mode 600, never committed)
├── ops.env                     optional switches: DRY_RUN, NOISE_MODE, NOISE_UNTIL (never committed)
└── data/                       equitymesh.db, feed-oracle.db, feed-admin.env, bot-logs/cycles.jsonl
```

## First deploy

**Only one feed may run at a time** (it pushes from the deployer wallet): stop any other copy first.

```bash
# 1. laptop, repo root: keys + data (+ the bot's cycle log) in one archive (never committed), copy, delete
mkdir -p data/bot-logs && cp bot/logs/cycles.jsonl data/bot-logs/
tar -czf equitymesh-bundle.tgz contracts/.env data
scp equitymesh-bundle.tgz ubuntu@43.156.213.203:/tmp/ && rm equitymesh-bundle.tgz

# 2. server
sudo mkdir -p /opt/equitymesh && sudo chown ubuntu:ubuntu /opt/equitymesh
git clone https://github.com/azkawm/equitymesh-monorepo.git /opt/equitymesh/app
cd /opt/equitymesh/app
tar -xzf /tmp/equitymesh-bundle.tgz && shred -u /tmp/equitymesh-bundle.tgz
chmod 600 contracts/.env data/feed-admin.env
mkdir -p data/bot-logs                # the bot's cycle log (uid 1000 = node in the image)
docker compose up -d --build          # first build: several minutes
docker compose ps                     # feed + api "healthy"

# 3. public API (host nginx + certbot)
sudo cp deploy/nginx/api-equitymesh.projectdeadwood.my.id.conf /etc/nginx/sites-available/
sudo ln -s /etc/nginx/sites-available/api-equitymesh.projectdeadwood.my.id.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d api-equitymesh.projectdeadwood.my.id
```

## CI/CD: automatic deploys

Every push to `main` that touches the backend runs [`.github/workflows/backend.yml`](../.github/workflows/backend.yml):

1. **test**: `npm ci`, typecheck, all workspace tests
2. **image**: builds the Docker image in GitHub and pushes `ghcr.io/azkawm/equitymesh-backend:<commit>`
3. **deploy**: SSH to the server with the deploy-only key, which runs `/opt/equitymesh/bin/deploy <commit>`
   ([`deploy.sh`](deploy.sh)): check the commit is on `main` → pull the image → `git checkout` + `docker compose up`
   → wait for feed + API healthy, a new bot cycle and a public `/api/health` 200 → **roll back** to the
   previous commit and image if any check fails (the workflow then fails)

Run it by hand: GitHub → Actions → backend → Run workflow.

| Setting (repo → Settings → Secrets and variables → Actions) | Kind | Value |
|---|---|---|
| `DEPLOY_SSH_KEY` | secret | private half of the deploy-only key (never a wallet key) |
| `DEPLOY_HOST` | variable | `43.156.213.203` |
| `DEPLOY_KNOWN_HOSTS` | variable | the server's SSH host key line (`ssh-keyscan` output, verified) |

The deploy key is locked in the server's `~/.ssh/authorized_keys` to one command:

```
command="/opt/equitymesh/bin/deploy",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding ssh-ed25519 ... equitymesh-github-deploy
```

It cannot open a shell, read files or open tunnels; the script only accepts `deploy <40-hex sha>` /
`deploy-landing <40-hex sha>` of a commit on `main`, and `set-secret` / `unset-secret` for the two assistant
settings (see "Chat assistant"). The script lives outside the repo so a commit cannot change what the key may
run; after editing `deploy/deploy.sh`, install it by hand:
`install -m 755 /opt/equitymesh/app/deploy/deploy.sh /opt/equitymesh/bin/deploy`.

The GHCR package must be **public** (the image contains only public code; keys are mounted at
runtime) so the server can pull without a login: GitHub → your profile → Packages →
`equitymesh-backend` → Package settings → Change visibility → Public.

Not automated, on purpose: nginx / HTTPS changes (need sudo) and live bot trades.

## Operate

```bash
cd /opt/equitymesh/app
docker compose ps                                  # status + health
docker compose logs -f --tail 50 bot               # feed | bot | noise | indexer | api
docker compose restart feed                        # restart one service
docker compose down                                # stop everything (data stays in ./data)

# deploy / roll back by hand (same as CI): any commit on main whose image is in GHCR
git fetch -q origin && /opt/equitymesh/bin/deploy deploy $(git rev-parse origin/main)
```

The server's checkout is detached at the deployed commit, and `./.env` holds `EQUITYMESH_IMAGE`
(the image compose runs); both are managed by the deploy script.

Feed admin (prices, push settings), from the laptop:

```powershell
ssh -L 3000:127.0.0.1:3000 ubuntu@43.156.213.203    # then open http://localhost:3000
```

The login is `admin`; the password is in `data/feed-admin.env` on the server.

## Live bot and noise trader (ops.env)

By default nothing sends transactions: [`ops.defaults.env`](ops.defaults.env) (in git) sets
`DRY_RUN=true` and `NOISE_MODE=off`. To switch on, create `/opt/equitymesh/app/ops.env` (gitignored,
never touched by deploys); it overrides the defaults for the `bot` and `noise` services:

```bash
cd /opt/equitymesh/app
cat > ops.env <<'EOF'
DRY_RUN=false
NOISE_MODE=live
NOISE_UNTIL=2026-12-10T23:59:59+07:00
EOF
docker compose up -d bot noise                     # recreates both with the new settings
docker compose logs -f --tail 20 noise             # one line per push (or skip, with the reason)
```

- **Noise trader** (`bot/src/cli/noise.ts`): one push at a time, chains in turn. It swaps one random
  stock's pool to 3.5-4.5% above or below the feed price, from the **noise trader wallet** (never the
  bot's), then **waits for the bot**: until that stock's gap across chains is below 1%
  (`NOISE_SETTLE_GAP_BPS`) or 10 min passed (`NOISE_SETTLE_TIMEOUT_SEC`), then pauses 3-10 min and
  goes to the next chain. So a push never lands on a pool the bot is trading. Targets are relative to
  the feed price, so pools stay inside that band. It skips a push when
  gas is above `NOISE_MAX_GAS_GWEI` (0.05), the wallet has < `NOISE_MIN_ETH` (0.002), or it lacks the
  input token (then it pushes the other way). After `NOISE_UNTIL` it idles. `NOISE_MODE=dry` simulates
  every push and sends nothing. `NOISE_CHAINS=84532` pushes on Base Sepolia only, so every trade the
  bot makes has one leg on Base (it still watches every chain to see the bot close the gap);
  `NOISE_STOCKS=NVDA,AAPL` limits the stocks. All settings: `bot/src/noise/config.ts`.
- **Bot** with `DRY_RUN=false`: trades the gaps on every chain, inside its risk limits (circuit breaker:
  3 failed cycles in a row or 25 mUSDT daily loss; after that it only monitors). The breaker state lives
  inside the container, so `docker compose up -d --force-recreate bot` closes it again: check the logs first.
- **Stop**: delete `ops.env` (or set `DRY_RUN=true` / `NOISE_MODE=off`), then `docker compose up -d bot noise`.
  Emergency stop: `docker compose stop noise bot`.
- Don't run `script/PriceShock.s.sol` while `noise` is live: both sign with the noise trader wallet.
- **ENS status** ([docs/ENS.md](../docs/ENS.md)): add `ENS_STATUS=on` to `ops.env` and `docker compose up -d bot`; the bot then
  updates its own `equitymesh.status` record on `bot.equitymesh.eth` (Sepolia) at most every 10 minutes.
- **Base Builder Code**: `docker-compose.yml` sets `BUILDER_CODE=bc_m7fdd2pe` for the bot, which appends it (ERC-8021) to its
  swaps on Base Sepolia only, so Base credits them to Kinko. The noise trader's swaps are not tagged. To turn it off, remove that
  line from `docker-compose.yml` (`environment:` overrides `ops.env`) and `docker compose up -d bot`.
- **Control API** ([docs/CONTROL_API.md](../docs/CONTROL_API.md)): add `CONTROL_TOKEN=<24+ random characters>` to `ops.env`
  (`openssl rand -hex 24`) and run `docker compose up -d api bot`. Then the minimum net profit and the chains the bot
  trades can be changed from this server: `docker compose exec bot tsx src/cli/control.ts show`. Without the token it is off.

One live bot cycle by hand, without `ops.env`:

```bash
docker compose run --rm -e DRY_RUN=false bot tsx src/cli/run.ts --once --live
```

## Chat assistant

The dashboard's `/assistant` page ([docs/AI_SPEC.md](../docs/AI_SPEC.md)): anyone can ask about the bot
without an account (guest, questions only); operators sign in to change the control settings, confirming
each change. It runs inside the `api` service; it is
off until it has a model key.

1. **Keys**, in `/opt/equitymesh/app/ops.env` (never in git):

   ```bash
   OPENROUTER_API_KEY=sk-or-...                 # https://openrouter.ai/keys; set a credit limit there too
   # OPENROUTER_MODEL=deepseek/deepseek-v4.1-flash-1017   (the default)
   CONTROL_TOKEN=...                            # already set if the control API is on; without it the assistant only answers
   ```

   Then `docker compose up -d api`.

   **Or from GitHub, without logging in to the server** (only `OPENROUTER_API_KEY` and `OPENROUTER_MODEL`):
   add the value as a repository secret with the same name (Settings → Secrets and variables → Actions), then
   Actions → **server secrets** → Run workflow ([`server-secrets.yml`](../.github/workflows/server-secrets.yml)).
   It sends the value over the deploy key's SSH session (stdin, never a command line) to
   `deploy.sh set-secret <NAME>`, which writes it into `ops.env`, restarts the `api` and waits until it is
   healthy. Choose `unset` to remove it again. The script accepts only those two names, so this route cannot
   switch the bot to LIVE, start the noise trader or set `CONTROL_TOKEN`. Wallet keys never go into GitHub.
2. **Accounts** (the password is typed without echo, 12+ characters):

   ```bash
   docker compose exec -it api npx tsx scripts/users.ts add willi --role operator   # or --role viewer (asks only)
   docker compose exec api npx tsx scripts/users.ts list
   docker compose exec -it api npx tsx scripts/users.ts password willi             # new password, ends their sessions
   docker compose exec api npx tsx scripts/users.ts remove willi
   ```
3. **nginx**: the dashboard site must pass `POST` for sign-in and chat. Install the updated
   [`nginx/kinko.projectdeadwood.my.id.conf`](nginx/kinko.projectdeadwood.my.id.conf) (the dashboard is under `/app`)
   (`sudo cp` it over the old one, keep certbot's HTTPS lines, then `sudo nginx -t && sudo systemctl reload nginx`).
   `POST /app/api/control` stays blocked from outside.
4. Open https://kinko.projectdeadwood.my.id/app/assistant: ask a question as a guest, then sign in
   as an operator to try a change.

Limits (code: `dashboard/lib/server/assistant/config.ts`): 30 messages per user per hour, 5 confirmed
changes per user per hour, 0.50 USD per UTC day for the whole team; guests 10 messages per hour per
address and at most 0.20 USD of that day's budget. Every change shows in **Bot
Settings** and in `GET /api/control` with actor `chat-ai (<name>)`. To switch it off, remove
`OPENROUTER_API_KEY` from `ops.env` and `docker compose up -d api`.

## Landing page

Static export of `landing/` ([`landing/Dockerfile`](../landing/Dockerfile)), served on
https://equitymesh.projectdeadwood.my.id ([nginx site](nginx/equitymesh.projectdeadwood.my.id.conf), GET only).
It sits behind the `landing` compose profile, so a backend deploy never touches it.

**Automatic:** every push to `main` that touches `landing/` runs
[`.github/workflows/landing.yml`](../.github/workflows/landing.yml): lint + typecheck + tests, build the image
with the public URLs baked in, push `ghcr.io/azkawm/equitymesh-landing:<commit>`, then the same deploy key runs
`deploy-landing <commit>` ([`deploy.sh`](deploy.sh)): pull, tag as `equitymesh-landing:latest` (the old one
stays as `:previous`), recreate, wait for the container + public 200, **roll back** to `:previous` on failure.
The git checkout is not moved. "Launch App" points to the repo variable `LANDING_APP_URL` (a full URL with `https://`, e.g.
`https://kinko.projectdeadwood.my.id/app`; unset = "Coming soon"; anything else fails the build);
after changing it, run the workflow by hand (Actions → landing → Run workflow).

The GHCR package `equitymesh-landing` must be **public**, like the backend's.

By hand on the server (same as CI): `/opt/equitymesh/bin/deploy deploy-landing <sha of a main commit>`.

## Check

```bash
curl -s https://api-equitymesh.projectdeadwood.my.id/api/health
curl -s https://api-equitymesh.projectdeadwood.my.id/api/v1/prices/symbol/NASDAQ/NVDA
curl -s https://api-equitymesh.projectdeadwood.my.id/api/prices/oracle
curl -sI https://equitymesh.projectdeadwood.my.id | head -1
```

## Troubleshooting

**RPCs.** Sends (bot, feed) go through the RPC URLs in `contracts/.env`; `docker-compose.yml`
overrides two of them:

- Unichain: the public `sepolia.unichain.org` for everything (the thyme.sh endpoint rejects sends
  with "Request exceeds defined limit")
- the indexer's Sepolia log scans: `publicnode`, so its catch-up bursts never use up the Infura quota
  the bot and feed send through (Infura answers bursts with HTTP 429)

**A chain stopped receiving prices** (feed log: `Chain <id>: submission uncertain, verify wallet
before resolving`). The RPC failed while the feed was sending, so the feed cannot tell whether the
transaction went out, and it blocks that chain until a person checks. To clear it:

1. Check the feed's wallet (the deployer; the bot wallet before 2026-12-05) has no pending transaction on that chain (`latest` nonce = `pending` nonce):

   ```bash
   RPC=https://ethereum-sepolia-rpc.publicnode.com   # or https://sepolia.unichain.org / https://sepolia.base.org
   for tag in latest pending; do curl -s $RPC -H 'content-type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionCount","params":["0x247E2A6926d23C827676A4BD8fA0a8F750f01285","'$tag'"]}'; echo; done
   ```

2. Only if they are equal, mark the push as failed; the feed pushes again on its next cycle:

   ```bash
   docker compose exec feed node -e '
   const db = new (require("node:sqlite").DatabaseSync)("/srv/app/data/feed-oracle.db");
   console.log(db.prepare("UPDATE chain_updates SET status=?, error=? WHERE status=? AND tx_hash IS NULL")
     .run("FAILED", "resolved manually: no pending tx", "UNKNOWN"))'
   ```

## Local run (Docker Desktop)

Same stack on a laptop. Use a **copy** of `data/` (SQLite over Windows bind mounts is fine for a
test, not for the real data) and stop any other feed first:

```bash
EQUITYMESH_DATA_DIR=/path/to/data-copy docker compose up -d --build
```

## Remove

```bash
docker compose --profile landing down --rmi local
sudo rm /etc/nginx/sites-enabled/api-equitymesh.projectdeadwood.my.id.conf /etc/nginx/sites-available/api-equitymesh.projectdeadwood.my.id.conf
sudo nginx -t && sudo systemctl reload nginx
sudo certbot delete --cert-name api-equitymesh.projectdeadwood.my.id
# landing: the same three steps with equitymesh.projectdeadwood.my.id
```
