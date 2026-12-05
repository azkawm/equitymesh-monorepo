# Deploy: server (Docker)

The backend (price feed, bot, indexer, read-only API) and the landing page run as one Docker Compose project
on a Linux server, behind the server's nginx. Public endpoints:
**https://api-equitymesh.projectdeadwood.my.id** (API), **https://app-equitymesh.projectdeadwood.my.id** (dashboard)
and **https://equitymesh.projectdeadwood.my.id** (landing page).

```mermaid
flowchart LR
    NET(["internet"]) -->|"https (GET only, CORS *)"| NGINX["host nginx<br/>api-equitymesh.projectdeadwood.my.id"]
    NGINX -->|"/api/v1/prices/*"| FEED
    NGINX -->|"/api/*"| API
    subgraph DC["docker compose: equitymesh (127.0.0.1 only)"]
        FEED["feed :3000<br/>prices + PriceOracle pushes"]
        BOT["bot<br/>DRY_RUN"]
        IDX["indexer"]
        API["api :3001<br/>dashboard app /api"]
        DATA[("./data<br/>SQLite, feed state, bot-logs")]
    end
    FEED -->|"http://feed:3000"| BOT
    BOT --> DATA
    IDX --> DATA
    FEED --> DATA
    DATA --> API
    FEED -->|"push prices (bot wallet)"| CHAINS["Base / Unichain / Sepolia"]
    IDX -->|"read events"| CHAINS
```

| Service | Does | Port | Public |
|---|---|---|---|
| `feed` | Team price feed: HTTP prices + pushes to the PriceOracles | 127.0.0.1:3000 | only `/api/v1/prices/*` via nginx; the admin UI is SSH-tunnel only |
| `bot` | Arbitrage bot, `DRY_RUN=true`, no `--live` flag: cannot send transactions | - | - |
| `indexer` | Pool, hook, router and oracle events into SQLite | - | - |
| `api` | Dashboard app: operator UI + the read-only API ([`docs/API.md`](../docs/API.md)) | 127.0.0.1:3001 | `/api/*` on the API domain; the whole app on the dashboard domain ([nginx site](nginx/app-equitymesh.projectdeadwood.my.id.conf), GET only) |
| `landing` | Static landing page in unprivileged nginx (own image, `landing` compose profile) | 127.0.0.1:3002 | everything, via nginx on its own domain |

One image (`equitymesh-backend`, built from the root [`Dockerfile`](../Dockerfile)) runs the four backend services;
the team feed repo is baked in at a pinned commit (`FEED_COMMIT`). Keys are never in the image:
`contracts/.env` is mounted read-only into feed, bot and indexer only.

## Server layout

```
/opt/equitymesh/app/            git clone of this repo (main)
├── contracts/.env              keys + RPC URLs (mode 600, never committed)
└── data/                       equitymesh.db, feed-oracle.db, feed-admin.env, bot-logs/cycles.jsonl
```

## First deploy

**Only one feed may run at a time** (it pushes from the bot wallet): stop any other copy first.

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

It cannot open a shell, read files or open tunnels; the script only accepts `deploy <40-hex sha>`
of a commit on `main`. The script lives outside the repo so a commit cannot change what the key may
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
docker compose logs -f --tail 50 bot               # feed | bot | indexer | api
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

## Live trade (manual, on purpose)

The `bot` service never trades. One live cycle, run by hand:

```bash
docker compose run --rm -e DRY_RUN=false bot tsx src/cli/run.ts --once --live
```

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
`https://app-equitymesh.projectdeadwood.my.id`; unset = "Coming soon"; anything else fails the build);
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

1. Check the bot wallet has no pending transaction on that chain (`latest` nonce = `pending` nonce):

   ```bash
   RPC=https://ethereum-sepolia-rpc.publicnode.com   # or https://sepolia.unichain.org / https://sepolia.base.org
   for tag in latest pending; do curl -s $RPC -H 'content-type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionCount","params":["0xd94C52bC2aBf91984b37A00C00cB77646edc47E0","'$tag'"]}'; echo; done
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
