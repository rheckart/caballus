# Deploying Caballus

ADR 0006 asks that a restore be rehearsed by hand and that "the commands as
they actually ran are the runbook". This is that file for the deploy. Every
command below has been run against the real box; where something is not built
yet it says so rather than describing what it would look like.

## What runs where

**The VPS** — `caballus.tech`, `177.7.58.133`, Ubuntu 24.04, 2 CPU, 8 GB.
Traefik was already on it and is untouched: host networking, the Docker
provider with `exposedbydefault=false`, entrypoints `web` (:80, redirecting)
and `websecure` (:443), and a `letsencrypt` resolver over the HTTP challenge.
Caballus adds one stack at `/docker/caballus/`, following the box's own
convention — Traefik lives at `/docker/traefik/`.

**One container serves every Organisation** (ADR 0030, ADR 0033). Each rescue
or farm is reached at its own host — `freedom-hill.caballus.tech` is the
existing one, and the bare `caballus.tech` company site redirects legacy rescue
paths to it — and the application resolves which Organisation a request is for
from the `Host` it arrived at, through `RESCUES`. Traefik routes every host in
`deploy/rescues.tpl` to the one `app` service with a certificate from Traefik's
resolver; **each Organisation owns its own SQLite database file** at
`/docker/caballus/data/orgs/<orgId>.db`, mounted at `/data` in `app` and in the
adjacent `litestream` sidecar container replicating continuously to MEGA S4.
Adding a rescue is a deploy (_Adding a rescue_).

The `postgres` service in `deploy/docker-compose.yml` stays up solely because
sibling stacks (`pet-meds`, `taskrx`, `envelopes`) share it over internal
`pg-*` networks, and for rollback safety during the 14-day Litestream soak.
Caballus's `app` container has no network route to Postgres.

**CI is on GitHub's hosted runners.** ADR 0007 put it on the OMV8 box at
home, beside Forgejo, and never on the VPS. On 2026-09-12 that box rebooted and
Forgejo's database came back ten days behind its git data — PRs #93–#98 and
issues #97 and #99–#101 were gone from it — and its nightly backup had been
deleting its own output since the 8th. The repository moved to
`github.com/rheckart/caballus` with every issue recreated under its old number,
and CI moved with it. The half of ADR 0007 that matters holds: **the VPS only
ever pulls.**

`runs-on: ubuntu-latest` is GitHub's own Ubuntu image, so `docker` and `psql`
are already there and nothing is installed by hand. During the ADR 0033 Phase 3
cutover window, `ci.yml` keeps a `postgres:18-alpine` service solely to run the
live Postgres-to-SQLite export rehearsal (`PG_EXPORT_TEST_URL`), while all
application and API integration suites run directly against isolated per-org
SQLite databases.

## The workflows' secrets

| Secret                                  | What it is                                                                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VPS_SSH_KEY`                           | The private half of the deploy key described below.                                                                                                                 |
| `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET` | A Tailscale OAuth client (scope Auth Keys: write, tag `tag:ci`). The deploy job joins the tailnet with it and SSHes to the VPS's tailnet address, `100.83.238.108`. |

Publishing needs no stored secret: `ci.yml` grants its `publish` job
`packages: write`, and the built-in `GITHUB_TOKEN` writes
`ghcr.io/rheckart/caballus` with it. (On Forgejo that token could not write
packages and a personal token had to be stored instead; that is no longer
true here.) Set a secret with `gh secret set VPS_SSH_KEY < <file>`.

**The VPS pulls from `ghcr.io` with a token of its own.** The package is private
because the repository is, so the box needs a classic token with
`read:packages` and nothing else, logged in once as root:
`docker login ghcr.io -u rheckart`. `deploy/.env.tpl` names the image as
`REGISTRY_IMAGE`, which is what made the registry move one line.

The VPS host key is written into `deploy.yml` in the clear rather than kept as
a secret. A public key is public, and pinning it means a box that was silently
recreated fails the deploy loudly instead of trusting whatever answers — which
has already happened once here: the VM was recreated on 2026-08-14 and its host
key changed with it.

## The deploy key can only deploy

`/root/.ssh/authorized_keys` on the VPS carries the CI key with a forced
command:

```
command="/docker/caballus/deploy-ssh.sh",restrict ssh-ed25519 AAAA… github-actions-deploy@caballus
```

So a key that leaks out of an Actions secret can deploy a tag and cannot open a
shell, read `/docker` or reach the database. `deploy-ssh.sh` extracts the tag
out of `SSH_ORIGINAL_COMMAND` and refuses anything else, and `deploy.sh` checks
the tag against a tag's own alphabet before it becomes part of a command.

One trap, met the hard way: **the file had no trailing newline**, so appending a
key with `echo >>` concatenated it onto the end of the previous line, where
sshd read it as that key's comment. It looked installed and was not. Append
with `printf '%s\n'` and check with `awk '{print NR}'`, not `grep`.

## Secrets are rendered from 1Password

> **The render has run against the box; a deploy through it has not.** The vault
> exists, the service account reads it, and `render-env.sh` has written a real
> `.env` on the VPS — so everything up to and including _Prove the first render_
> is the record this file promises. What is still procedure is the last step:
> no `deploy.sh` run has yet gone render → pull → migrate → health with the new
> first step in front of it. The first one that does closes the gap, and the
> rollback note under _Rolling back_ is the part to read before it.

ADR 0006: _"A service account renders a real `.env` onto the box with `op inject`
at deploy time."_ `deploy/render-env.sh` is that, and `deploy.sh` calls it as its
first step — before the pull, so a token that expired overnight fails with the
running container untouched.

**1Password is never in the startup path.** What the render produces is a plain
file, and the container reads it with no 1Password dependency of its own.
Starting under `op run` would make a 6am restart depend on somebody else's API
at the exact hour that matters.

`deploy/.env.tpl` is the template, and it is in the repository because it holds
references rather than values. The split is one rule: **the repository decides
what is a literal, and 1Password holds what only the deployment knows.**
`REGISTRY_IMAGE` is a literal. A password, a token, and the rescue's host,
organisation id and kiosk token — what its `RESCUES` entry is made of
(ADR 0030) — are references: none of them can be read off a checkout, and a box
rebuilt from scratch has to get them from somewhere.

### What the vault has to contain

One vault, `Caballus`: six shared items — `s4` needed only once
`backup.env.tpl` is on the box — and **one item per rescue**, named `rescue-`
and the rescue's slug (ADR 0030, #116). Every reference in `.env.tpl` and
`rescues.tpl` must resolve or the render fails — `op inject` errors on one it
cannot find, and the deploy stops there with `.env` untouched.

| Item            | Fields                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------- |
| `postgres`      | `password` (shared `postgres` service for sibling stacks and Phase 3 `pg-export`)               |
| `app`           | `better-auth-secret` (HMAC cookie signing key preserved across Phase 3 cutover)                 |
| `smtp`          | `url`                                                                                           |
| `openrouter`    | `api-key`                                                                                       |
| `twilio`        | `account-sid`, `auth-token`, `from-number`, `verify-service-sid`, `verify-change-service-sid`   |
| `s4`            | `access-key-id`, `secret-access-key` — read by `backup.env.tpl` only (_Backups_)                |
| `rescue-<slug>` | `hostname`, `org-id`, `board-token`; `barn-latitude`, `barn-longitude` (read by a person, once) |

**A rescue is a line of `deploy/rescues.tpl` and an item in the vault.**
`render-env.sh` renders the lines through 1Password, checks each one by the
rules the application parses `RESCUES` by, refuses a host or an organisation
that appears twice, and writes two things into `.env` from that one list: the
application's `RESCUES` map, and `CABALLUS_ROUTER_RULE`, which
`docker-compose.yml` hands Traefik so every host is routed to the one app
service and is given a certificate by Traefik's resolver. A host can therefore never be routed
without being mapped, or mapped without being routed. The check runs on
`python3`, which the Ubuntu image on the box ships; `render-env.sh` says so if
it is ever missing. _Adding a rescue_, below, is the whole procedure.

**The existing rescue is `rescue-freedom-hill`.** Its `hostname` is
`freedom-hill.caballus.tech` — it was the bare `caballus.tech` until _Moving
the existing rescue off the bare domain_, below — its `org-id` is the id
`bootstrap` minted on the box, and its `board-token` is the barn tablet's
token. Its line in `rescues.tpl` carries its own per-Organisation `"sms"` sender
object (accountSid, authToken, fromNumber — updated from `"sms": true` in
ADR 0033), because the one Twilio sender is registered for it alone (ADR 0028,
#113). How the values got there, in the order the three tickets landed:

- **#112** introduced `RESCUES` and briefly read the host and org id from `app`
  (`app/hostname` and `app/org-id`). Their home is now `rescue-freedom-hill`.
- **#113** moved `BOARD_TOKEN` into the rescue's entry and retired `APP_URL` — a
  link in a text names the rescue's own host, and Better Auth reads nothing
  from an origin here (`src/server/auth/auth.ts` says what was checked), so the
  cookie and every session survive. It also retired
  `BARN_LATITUDE`/`BARN_LONGITUDE`: the barn is on the rescue's `orgs` row now,
  and `barn-latitude` and `barn-longitude` stay in the rescue's item as the
  record of where it is, because one person has to read them once:

  ```bash
  # Straight after the deploy that carries #113's migration — the weather
  # refuses for the rescue until this has run. The org id is the item's org-id.
  docker compose run --rm -T app npm run bootstrap -- \
    --org 01a03af7-… --barn <barn-latitude>,<barn-longitude>
  ```

- **#116** moved the whole map out of `.env.tpl` into `rescues.tpl`, one line
  per rescue. Before that deploy, create `rescue-freedom-hill` with the three
  fields above, copied from `app` — `app/hostname`, `app/org-id` and
  `app/board-token` — and only then delete them from `app`.

**The order to copy the files in, for #116.** The compose file's router rule is
`${CABALLUS_ROUTER_RULE}`, which only a render writes, and every
`docker compose` command reads the whole file — the backup timers' included. So
the render goes first and the compose file last, and there is no moment where a
backup meets a rule it cannot interpolate:

**Check the existing kiosk token's shape before this deploy.** The entry's
`boardToken` must be at least 24 base64url characters — `A–Z a–z 0–9 - _` —
which the render and the application both check. A token generated by the
command `.env.example` gives is 43 of them; one typed by hand may not be, and
the render then refuses with `.env` untouched. If it fails, generate a fresh
one, put it in the vault, and re-enrol the tablet at `/board?token=<it>`.

```bash
scp deploy/render-env.sh deploy/.env.tpl deploy/rescues.tpl caballus:/tmp/
ssh caballus 'sudo install -m 755 /tmp/render-env.sh /docker/caballus/ \
  && sudo install -m 644 /tmp/.env.tpl /tmp/rescues.tpl /docker/caballus/ \
  && sudo /docker/caballus/render-env.sh'
scp deploy/docker-compose.yml caballus:/tmp/
ssh caballus 'sudo install -m 644 /tmp/docker-compose.yml /docker/caballus/'
# Then the deploy, as under A routine deploy.
```

The values come out of the `.env` already on the box, which is the only place
some of them exist. Copy them in **before** touching anything else — a
`BETTER_AUTH_SECRET` that is lost signs out every volunteer at once, and ADR
0004 made sessions effectively permanent so that never happens.

**A reference is for a value that exists. A value that does not exist yet stays
a literal empty line.** `op inject` fails on a field it cannot find, and it
fails the whole render, so one reference written ahead of the thing it names
takes the deploy down for every variable rather than just its own.

`SENTRY_DSN` is the settled case: there is no Sentry project, its unset state is
already the right default, and so it is two empty lines in the template rather
than a reference to nothing.

**The five `TWILIO_*` entries are the live case, and they are references
today.** The campaign and the Verify Services are paperwork against Twilio's
console (#76), and until each one exists its field has to exist in the vault
too — so either create all five fields before the first render, or turn the
ones that are still pending back into literal empty lines and make them
references as they land. Do **not** paper over it with a placeholder value:
`src/server/sms.ts` refuses in words when a variable is unset, and a
made-up SID turns that clean refusal into a failure at send time, which is the
one thing the Urgent Send cannot afford.

### Setting it up

Two things about service accounts that decide the shape of this. **Vault access
is immutable** — a service account's vaults are fixed when it is created and
cannot be added to afterwards, so the vault has to exist first and be granted at
creation. And **a service account cannot be given the Personal or Private
vault** at all, which is why `Caballus` is a vault of its own rather than a
folder in an existing one. Read-only is enough; nothing here writes back.

```bash
# On a workstation with `op` signed in, not on the box.
op vault create Caballus
# … create the five items above, by hand, from the box's current .env …
op service-account create caballus-deploy --vault Caballus:read_items
# -> prints the token, once. Put it in 1Password too, in a vault this service
#    account cannot read.
#
# Deliberately no --expires-in. The flag exists, and a token that expires on a
# date nobody wrote down is exactly the 6am failure ADR 0006 names. Rotation
# here is a person's act, and it is listed below as not built.
```

Then the box, as root:

```bash
# The 1Password CLI, from 1Password's own apt repository.
curl -sS https://downloads.1password.com/linux/keys/1password.asc \
  | gpg --dearmor --output /usr/share/keyrings/1password-archive-keyring.gpg
printf '%s\n' 'deb [arch=amd64 signed-by=/usr/share/keyrings/1password-archive-keyring.gpg] https://downloads.1password.com/linux/debian/amd64 stable main' \
  > /etc/apt/sources.list.d/1password.list
apt-get update && apt-get install -y 1password-cli

# The token, which is the one secret 1Password cannot hold for us.
umask 077
printf '%s\n' 'ops_…' > /docker/caballus/op-token
chmod 600 /docker/caballus/op-token

# And the two new files from deploy/ in the repository.
# scp .env.tpl render-env.sh root@caballus.tech:/docker/caballus/
chmod 755 /docker/caballus/render-env.sh
```

### One trap, met the hard way

**`op inject` scans the whole file for the reference scheme, not just the
moustaches** — comments included. A line explaining that a value is an
`op`-colon-slash-slash reference is itself parsed as a reference, and one with
no vault, item or field fails the render before it starts:

```
[ERROR] invalid secret reference 'op://': too few '/': secret references
        should have at least vault, item and field specified
```

The message names no line, which is what makes it slow to find. So `.env.tpl`
never writes the bare scheme outside a moustache, and says so in its own header
so the next person adding a variable does not reintroduce it. Checking a
template without resolving it — the parse alone — is one command, and stdout
goes to `/dev/null` so a template that _does_ resolve never prints a secret to a
terminal:

```bash
op inject -i deploy/.env.tpl >/dev/null
```

A complaint about the vault rather than about a reference means every reference
is well-formed, which is the whole of what this check is for.

### Prove the first render before trusting it

Run the render on its own and compare what it produced against what it
replaced. The first one should change **nothing but the formatting** — if a
value moved, a vault field is wrong, and finding that out now is much cheaper
than finding it out from a container that will not start.

```bash
cd /docker/caballus
./render-env.sh
diff <(grep -vE '^\s*(#|$)' .env.previous | sort) <(grep -vE '^\s*(#|$)' .env | sort)
```

`render-env.sh` refuses rather than guesses, and each refusal leaves the working
`.env` (and `backup.env`) untouched: no `op` installed, no token, a token file
that is not `chmod 600`, an `op inject` that could not resolve a reference, or
a required variable that rendered empty (`POSTGRES_PASSWORD`, `RESCUES`,
`CABALLUS_ROUTER_RULE`, `BETTER_AUTH_SECRET`, `REGISTRY_IMAGE` for `.env`;
`S4_ACCESS_KEY_ID`, `S4_SECRET_ACCESS_KEY`, `RCLONE_CONFIG_S4_*`, and
`CABALLUS_BACKUP_BUCKET` for `backup.env`). The previous `.env` is kept at
`.env.previous`.

### When 1Password is the broken thing

```bash
CABALLUS_SKIP_ENV_RENDER=1 /docker/caballus/deploy.sh <tag>
```

The deploy then runs against whatever `.env` is already on the box, and says so
loudly in its output. It is **not reachable from CI** — the deploy key's forced
command passes a tag and nothing else — so it is root's own act at a real
shell, which is the right shape for a decision to skip a safety step.

## First boot, as it actually ran

```bash
# On the VPS, as root.
mkdir -p /docker/caballus && chmod 750 /docker/caballus
# docker-compose.yml, deploy.sh, deploy-ssh.sh, provision-database.sql, .env
# are copied in; .env is chmod 600.

cd /docker/caballus
docker compose up -d postgres

# The application role. ADR 0007 has the application connect as a non-superuser
# so the row-level security policies apply to it — a table's owner bypasses its
# own policies, so this must never be the owner. The password is read out of
# .env rather than typed, so it never reaches a shell history.
APP_PW=$(grep '^DATABASE_URL=' .env | sed -E 's|.*caballus_app:([^@]+)@.*|\1|')
docker compose exec -T postgres psql -U caballus -d caballus \
  -v app_password="$APP_PW" -f - < provision-database.sql

# Then the schema.
docker compose run --rm -T app npm run db:migrate

# Bootstrap does not mint an organisation id — it requires APP_ORG_ID to
# already be set, and refuses with a fresh one printed to stderr when it is
# not. So it is run twice: once to be told an id, and once for real.
docker compose run --rm -T app npm run bootstrap -- \
  "Freedom Hill Horse Rescue" America/New_York "Rob Heckart" rob@heckart.me
# -> APP_ORG_ID is not set. A fresh one: 01a03af7-…
sed -i 's|^APP_ORG_ID=.*|APP_ORG_ID=01a03af7-…|' .env
docker compose run --rm -T app npm run bootstrap -- \
  "Freedom Hill Horse Rescue" America/New_York "Rob Heckart" rob@heckart.me
# -> Created Freedom Hill Horse Rescue and its first President, Rob Heckart.
#    They sign in with a code like anybody else; nothing here made them an
#    account.

docker compose up -d app
```

That was the shape until #112. **`bootstrap` now mints the organisation id
itself** — the rescue a request is for comes from its host through `RESCUES`
(ADR 0030), so there is no organisation id to configure first — and prints the `RESCUES`
entry to add. `--org <id>` names an existing organisation, which is how a second
run finishes a half-finished first one or grants President again:

```bash
docker compose run --rm -T app npm run bootstrap -- --org 01a03af7-… \
  "Freedom Hill Horse Rescue" America/New_York "Rob Heckart" rob@heckart.me
```

Traefik took about a minute to get a certificate, and served its own default
one until it did — so a browser opened straight after the first `up` shows a
warning that is not a misconfiguration. `acme.json` also carried four failed
challenges for `caballus.tech` from 2026-08-18, before any of this existed;
they are old and did not block the issue.

## The build's browser half is served by `serve.mjs`, and was by nothing

The first deploy answered every page with 200 and every asset with **404**: the
site rendered as unstyled text, `manifest.webmanifest` and `sw.js` were missing,
and the installable shell (#48) installed nothing. `vite build` emits the
browser's half into `dist/client` and the server bundle does not read it, so
until `scripts/serve.mjs` looked there, nothing served it.

It went unnoticed because `npm run dev` has Vite serving those files and no test
had ever asked the built server for one. `npm run build && npm start` is
described in `CLAUDE.md` as the production build, and it had never actually
worked.

`serve.mjs` now serves `dist/client` ahead of the handler, on `GET` and `HEAD`
alone, resolving each path and checking it against the root rather than scanning
for `..`. `/assets/` — Vite's content-hashed output, whose bytes at a given hash
never change — is `immutable, max-age=31536000`; everything else is `no-cache`,
`sw.js` above all, where a cached copy is a shell that cannot be updated.

## A routine deploy

Push to `main`. `ci.yml` runs `verify` and, if it passes, publishes
`ghcr.io/rheckart/caballus:<twelve-character commit>` and `:latest`.

Then press **deploy** — Actions → deploy → Run workflow — and give it the tag.
Publishing does not deploy. ADR 0007 makes migrations a deliberate step, and a
6am restart is on the critical path of a Lead waiting for the medication list;
the moment is a person's to choose.

`deploy.sh` does the same thing over SSH when CI is the thing that is broken:

```bash
ssh caballus sudo /docker/caballus/deploy.sh <tag>
```

(`caballus` is an `~/.ssh/config` host for user `rob`, which has sudo. Since
2026-10-26 root accepts only the forced-command CI keys, plus the Hostinger web
console.)

It pulls, records the image in `.env`, prepares `/docker/caballus/data` (`1000:1000`),
migrates every `/data/orgs/*.db` as a one-shot container (taking an atomic
`VACUUM INTO` safety snapshot under `/data/pre-migrate/` first), starts
`litestream` + `app`, and then polls `https://<first-rescue-host>/health` and
`/login` from outside — so a green answer proves Traefik, the certificate, the
SQLite databases and `/login` as well as the process. If health never comes, it
puts the previous image back and says which one failed.

## Adding a rescue

A rescue is a host, an organisation, a line in `deploy/rescues.tpl` and an item
in the vault (ADR 0030). Adding one is **a deploy, deliberately**, the way a
migration is (ADR 0007) — not a row anybody with database access can insert.
Nothing below needs the code read; each step says what proves it worked.

**A new rescue does not text.** The one Twilio sender is registered for the
existing rescue alone, so a new rescue's line carries no `"sms"` and every send
it makes is refused in words — its send screens say _Texting is not set up for
this rescue_ before anybody confirms (#113). Signing in **by text works from day
one**, because that is Verify, which sits outside A2P registration (ADR 0029).
Texting arrives with its own brand, campaign and number (#117) and a sender per
rescue (#114); until both land, a new rescue runs on email.

**1. Agree the host, and make its DNS record.** A subdomain of `caballus.tech`
costs nothing — `<slug>.caballus.tech`. Add an `A` record for it pointing at the
VPS's public address, the same one `caballus.tech` points at (and an `AAAA` if
`caballus.tech` has one). This is the one step a person does by hand outside the
box and the repository. It has to resolve **before** the deploy in step 5 —
treat that as a hard precondition, not a nicety. Traefik's documentation says
each `Host` in the router's rule leads to its own certificate request, and says
nothing about whether one failed challenge holds the others up; a host whose
challenge fails is served Traefik's default certificate, and its log names the
failure. Do not find out the answer on the existing rescue's certificate:

```bash
dig +short <slug>.caballus.tech   # the VPS's address, same as caballus.tech
```

**2. Create the rescue on the box.** `bootstrap` creates `/data/orgs/<orgId>.db`,
applies SQLite migrations, seeds `orgs` and its first officer, places its barn,
and prints the organisation id. `litestream` (`watch: true`) begins replicating
the new database to MEGA S4 within seconds with no daemon restart:

```bash
ssh caballus
cd /docker/caballus
sudo docker compose run --rm -T app npm run bootstrap -- \
  --barn <latitude>,<longitude> \
  "<Rescue's name>" <IANA/Zone like America/New_York> "<President's name>" <president@their.address>
# -> Created <Rescue's name> and its first President, …
#    Add this rescue to RESCUES, under the host it is reached at (docs/deploy.md):
#      "<host>": { "orgId": "01a0…" }
```

**A farm, or anything that is not a rescue** (ADR 0031): add `--shape farm` so
it starts with every Feature off and no Shift Types, and `--role owner` so its
first officer is an Owner rather than a President. The shape applies only to an
organisation this run creates; on one that exists it changes nothing, and its
Settings are switched on the Settings screen with a reason.

```bash
sudo docker compose run --rm -T app npm run bootstrap -- \
  --shape farm --role owner \
  "<Farm's name>" <IANA/Zone> "<Owner's name>" <owner@their.address>
```

Run it again with `--org <that id>` if anything stops it halfway; it finishes
the job rather than creating a second rescue. Without `--barn` the weather
refuses for the rescue, and `--org <id> --barn <lat>,<lon>` alone adds it later.

**3. Create its item in the vault.** `Caballus` / `rescue-<slug>`, with:

- `hostname` — `<slug>.caballus.tech`, exactly as a browser sends it: lowercase, no
  `https://`, no path.
- `org-id` — the id step 2 printed.
- `board-token` — a fresh kiosk token for its barn tablet, made once and never
  reused from another rescue:
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
- `barn-latitude`, `barn-longitude` — what step 2 was given, kept as the record.

**4. Add its line to `deploy/rescues.tpl`**, in a pull request like any other
change, and leave `"sms"` out:

```json
{
  "host": "{{ op://Caballus/rescue-<slug>/hostname }}",
  "orgId": "{{ op://Caballus/rescue-<slug>/org-id }}",
  "boardToken": "{{ op://Caballus/rescue-<slug>/board-token }}"
}
```

(Leave `boardToken` out too if there is no tablet yet; the rescue then has no
kiosk, and its Board answers signed-in volunteers only.)

**5. Deploy.** Copy `rescues.tpl` to the box, render, and deploy:

```bash
scp deploy/rescues.tpl caballus:/tmp/
ssh caballus 'sudo install -m 644 /tmp/rescues.tpl /docker/caballus/ \
  && sudo /docker/caballus/render-env.sh'
# -> assembled RESCUES and the router rule from 2 line(s) of rescues.tpl
# Then Actions -> deploy -> Run workflow, with the tag already running.
```

The render refuses a host or an organisation id that appears twice and a line
that does not parse, with `.env` untouched. Nobody at the existing rescue sees
anything change and nobody is signed out: a session is the same row at the
same host it always was.

**Prove it.** `deploy.sh` proves the existing rescue still answers — `/health`
and its sign-in page — and nothing about the new one, so check the new host
by hand. Then look at Traefik's log for an ACME error naming any host:

```bash
ssh caballus 'cd /docker/traefik && sudo docker compose logs --since 10m 2>&1 | grep -i acme'
```

`https://<slug>.caballus.tech/` shows the public page over a real
certificate (Traefik takes about a minute to get one, and serves its own default
until it does). `https://<slug>.caballus.tech/login` is the sign-in screen. A
host nobody mapped — a typo — answers _No rescue is served at this address_
rather than anybody's sign-in screen.

**6. Enrol its barn tablet, at its own host.** On the tablet, open
`https://<slug>.caballus.tech/board?token=<board-token>` once. The token is
kept on the tablet and presented as a header from then on; the existing
rescue's tablet token is refused at this host, and this one at theirs.

**7. Its President signs in** at `https://<slug>.caballus.tech/login` with the
address step 2 was given, and creates the Coordinator, who adds the volunteers.
Somebody who also volunteers at the existing rescue signs in at each host
separately and holds an Account at each — that is the design, not a fault
(ADR 0030).

### Moving the existing rescue off the bare domain

Freedom Hill was served at the bare `caballus.tech`, which made the platform's
own name one rescue's address. It moves to `freedom-hill.caballus.tech`, and
the bare domain and `www` become a temporary redirect there, path and all
(`docker-compose.yml`), so every link already out in the world still lands:
a bookmark, an installed icon, a link in a text, and the three URLs the SMS
campaign was registered with. `render-env.sh` refuses either bare name as a
rescue's host from now on, and `deploy.sh` checks the deploy against the first
host in `RESCUES` rather than a name of its own.

**What it costs, once.** A session cookie is host-only, so **every Freedom
Hill volunteer is signed out** and signs in again at the new host. The barn
tablet keeps its token per origin, so **the Board is down until it is
re-enrolled** at the new host. Do it outside a Shift. An icon installed from
the bare domain still opens, through the redirect; reinstalling it from the new
host saves the hop. Texts sent after the move link to the new host, while the
campaign's registered samples (_The sample messages_, below) name the bare
domain. Weigh whether to update the campaign, or to leave it for #117's
re-registration.

**The order, which matters.** A deploy carrying this compose file while the
vault still says `caballus.tech` is refused by the render, with `.env`
untouched, so nothing can redirect the rescue to an unmapped host. But a new
host's DNS has to resolve before it is routed (step 1 above), so:

1. Add an `A` record for `freedom-hill.caballus.tech` pointing at the VPS,
   and check that it resolves.
2. Change `Caballus` / `rescue-freedom-hill` / `hostname` to
   `freedom-hill.caballus.tech`.
3. Copy the three files to the box, render, and deploy the tag already running:

   ```bash
   scp deploy/render-env.sh deploy/deploy.sh deploy/docker-compose.yml caballus:/tmp/
   ssh caballus 'sudo install -m 755 /tmp/render-env.sh /tmp/deploy.sh /docker/caballus/ \
     && sudo /docker/caballus/render-env.sh \
     && sudo install -m 644 /tmp/docker-compose.yml /docker/caballus/'
   # Then Actions -> deploy -> Run workflow, with the tag already running.
   ```

4. Check. `https://freedom-hill.caballus.tech/login` is Freedom Hill's sign-in
   screen. `curl -sI https://caballus.tech/privacy` answers a 302 or 307 with
   `location: https://freedom-hill.caballus.tech/privacy`, and so does `www`.
   `https://dar.caballus.tech/login` is unchanged.
5. Re-enrol the tablet at
   `https://freedom-hill.caballus.tech/board?token=<board-token>`.

**2026-12-01 update — bare domain moved to `/docker/caballus-site`.** The
temporary `caballus-bare` redirect has been removed from
`deploy/docker-compose.yml`. `caballus.tech` and `www.caballus.tech` are now
served by the standalone `/docker/caballus-site` company website stack, which
preserves `302` redirects for legacy rescue app paths (`/shifts`, `/login`,
`/board`, `/horses`, `/home`, `/admin`, `/volunteers`, `/reports`) to
`https://freedom-hill.caballus.tech`.

## The image, and why it is the size it is

The heavy layer is `node_modules`; the runtime stage installs `--omit=dev`
fresh instead of copying the build stage's tree, which took the image from
751 MB to 676 MB, and `drizzle-kit` and `jiti` are in `dependencies` because a
migration and the bootstrap are production acts run from this image.

676 MB is less of a saving than it looks like it should be: `better-auth`
depends on `vitest` and `@tanstack/react-start` on `prettier`, so both are
genuinely in the production tree.

## Changing a secret

**Change it in 1Password, then deploy.** That is the whole procedure, and it is
the reason the render exists: a value edited in the vault reaches the box on the
next deploy, and a box rebuilt from nothing gets the same value back.

```
# 1Password: Caballus / openrouter / api-key  ->  the new key
# Then: Actions -> deploy -> Run workflow, with the tag already running.
```

Deploying the tag that is already running is a normal thing to do here. `pull`
is a no-op, the migration re-runs against a schema it has already applied, and
the container is recreated — which is what picks the new value up.

Nothing about a secret is edited into `/docker/caballus/.env` by hand any more.
That file is **rendered output**: an edit to it survives exactly until the next
deploy and then vanishes, which is worse than not working, because it works for
a week first. If a value has to change without a deploy, change it in the vault
and render:

```bash
ssh caballus
cd /docker/caballus && sudo ./render-env.sh && sudo docker compose up -d app
```

`up -d` rather than `restart`, and this is the trap worth knowing on its own: a
container reads `env_file` when it is **created**, and carries that environment
until it is replaced. `docker compose restart app` stops and starts the
container that is already there — so the file changes and the application does
not. `up -d` builds a new one.

**Adding a variable is three files, not one.** `.env.example` in the repository
root, so a developer's machine knows about it; `deploy/.env.tpl`, as a literal
or an `op://` reference by the rule above; and then the template has to be
copied to the box, because nothing keeps the two in step yet.

Several variables refuse in words rather than obscurely when they are unset,
which is what makes a missing one findable at all: `SMTP_URL`, where no
transport means nobody can sign in by email (ADR 0009); `OPENROUTER_API_KEY`,
where `/admin/whiteboard-read` answers _Nobody has told this deployment how to
read a whiteboard_ (ADR 0023); and the five `TWILIO_*` variables, where every
Urgent Send answers `sms_not_configured` and a sign-in by text says plainly that
nothing is coming (ADR 0028, ADR 0029). A rescue whose `RESCUES` entry lacks
`"sms": true` answers `sms_not_configured` too, whatever the variables say.

## Rolling back

Deploy the previous tag. `grep CABALLUS_IMAGE /docker/caballus/.env` says what
is running now; the registry holds every commit that was ever published.

A rollback across a migration is **not** automatic and never will be by this
script: Drizzle's migrations are forward-only, and a schema the old image does
not understand is a decision, not a button.

**Never roll back past the Account-key release** (#111, ADR 0030). Migration
`0024_accounts_keyed_by_volunteer` rewrites every Better Auth `user.email` to an
opaque key derived from the Volunteer, and it shipped one deploy **after** the
code that reads it — the release that resolves a sign-in's identifier from the
Volunteer rather than from what was typed. That release, and every one after
it, signs in on both sides of the rewrite. Any image from before it signs in by
the real address: run against rewritten rows it mints a fresh `user` for every
sign-in, `claimAccount` refuses each one, and nobody can sign in at all. So once
`0024` has run, the oldest tag a rollback may name is the one carrying #111's
code. The rewrite signs nobody out — a session points at a `user` id, never at
an address.

**Rolling back past #112 needs `.env.previous` as well as the tag** (ADR 0030).
From #112 on, the render writes `RESCUES` and no `APP_ORG_ID`, and an image from
before #112 reads `APP_ORG_ID` on every request — so the old tag on the new
`.env` boots, answers `/health`, and refuses every page. `deploy.sh`'s own
automatic rollback puts the tag back and not the secrets, so if the first deploy
of #112 rolls itself back, finish it by hand:

```bash
cd /docker/caballus && cp .env.previous .env && docker compose up -d app
```

`deploy.sh` checks the sign-in page as well as `/health` from #112 on, so a map
that rendered wrong is caught rather than deployed green.

**Rolling back past #113 degrades rather than breaks.** An image from before it
reads `BOARD_TOKEN`, `BARN_LATITUDE`, `BARN_LONGITUDE` and `APP_URL`, which the
render no longer writes: on the new `.env` the barn tablet is refused, the
weather refuses, and a text carries no link, while signing in is untouched (the
cookie never depended on `APP_URL`). Restore `.env.previous` with the tag to
have all three back.

**A rollback puts the tag back and not the secrets.** It always was about which
image is running, and now that every deploy re-renders `.env`, that distinction
has to be said out loud: reverting the secrets too would undo the very value
somebody just deployed in order to fix the outage. The file the render replaced
is kept at `/docker/caballus/.env.previous` — restoring it is
`cp .env.previous .env && docker compose up -d app`, which is a decision with a
command rather than something the script does behind you.

## `/health`

`GET /health` is answered by `scripts/serve.mjs` **ahead of** the application
handler, and deliberately. ADR 0016 requires every endpoint the application
serves to be declared in `src/shared/api-contract.ts` with an authorization,
and there is no public one — inventing it would widen ADR 0010's two axes for
an operations probe that is not a domain read. Answering ahead of the handler
also means it still answers when the handler is the broken thing.

It runs `scripts/sqlite-health.mjs` (`node:sqlite`, read-only) to verify that
every provisioned `<CABALLUS_DATA_DIR>/orgs/*.db` answers `SELECT 1` and has
applied `_migrations` rows (or `:memory:` SQLite answers `SELECT 1` when no org
DB is provisioned yet), and on the box it also reads the two stamps `backup.sh`
writes (see _Backups_):

```json
{
  "status": "ok",
  "database": "ok",
  "backup": "ok",
  "backupAgeMinutes": 7,
  "restoreCheck": "ok",
  "restoreCheckAgeHours": 9
}
```

It answers **503 when any of the three is bad**: SQLite readiness, a replication
check older than an hour, or a restore check older than 26 hours. A missing stamp
is stale, not unknown. It is unauthenticated and says up or down and how old,
never why; the reason goes to stdout or the journal.

**The deploy and the container's healthcheck read `database`, not the status.**
A backup job that broke overnight is something for the monitor to shout about,
not a reason for `deploy.sh` to roll back a working image. `BACKUP_STATE_DIR`
is what turns the backup half on, and only `deploy/docker-compose.yml` sets
it — a laptop and CI run no backups for a check to find missing.

## Backups

ADR 0006 / ADR 0033: continuous LTX replication to MEGA S4 `ca-central-1` via
the `litestream` v0.5 sidecar (`deploy/litestream.yml`), verified every fifteen
minutes, cold-restored and checked nightly (`scripts/verify-sqlite-restore.mjs`),
and archived monthly for long-term legal retention beyond rolling compaction.
`/health` carries the age of the last successful `replication-check` and
`restore-check`. `deploy/backup.sh` is all three verification/archive acts, run
by three systemd timers on the VPS.

**Pushed from the VPS, not pulled to OMV8.** ADR 0006 is one offsite copy and
declines a second at home; pulling to the rclone machinery already on OMV8
would quietly change that trade rather than implement it.

| Timer                                     | When                   | What                                                                              |
| ----------------------------------------- | ---------------------- | --------------------------------------------------------------------------------- |
| `caballus-backup-replication-check.timer` | every 15 minutes       | `litestream sync -wait` + verify remote LTX frames in S4 → stamps `last-backup`   |
| `caballus-backup-restore-check.timer`     | 03:50 America/New_York | cold `litestream restore` + `verify-sqlite-restore.mjs` → `last-restore-check`    |
| `caballus-backup-monthly-archive.timer`   | 1st of month at 04:20  | cold `litestream restore` + `gzip` → `s4:caballus-db-backup/monthly-archives/...` |

`replication-check` forces the live `litestream` sidecar to sync every
`/data/orgs/*.db` over its `/tmp/litestream.sock` control socket and proves
remote LTX segments exist in S4 using an isolated cold container that mounts
only `backup-work/`. `restore-check` cold-restores every org database into
`backup-work/`, runs `PRAGMA integrity_check` (`full`), `PRAGMA foreign_key_check`,
`_migrations` + table bounds checks, and row-count checks on `orgs`, `volunteers`,
`horses`, and `audit_entries` against the live DB (`scripts/verify-sqlite-restore.mjs`).
A job that succeeds writes a stamp into `/docker/caballus/backup-state/`, which
`app` mounts read-only; a job that fails writes nothing, and the stamp going
stale turns `/health` red.

**The S4 key lives in `backup.env`, never in `.env`.** `.env` is the
application's environment, and the `app` container has no business holding a key
that can delete the backups. Only the `litestream` sidecar and `backup.sh` read
`backup.env`. `render-env.sh` renders `backup.env` from `backup.env.tpl` only
when the template is on the box, so no deploy fails on a vault item that does
not exist yet.

### Installing it

The box's original Postgres backup setup ran on 2026-09-21 (kept in git history);
under ADR 0033 Phase 3, `deploy/litestream.yml`, `deploy/backup.sh`,
`deploy/backup.env.tpl`, and `deploy/systemd/` install onto `/docker/caballus/`
and `/etc/systemd/system/` as detailed in _ADR 0033 Phase 3: Postgres → SQLite + Litestream Cutover Runbook_ below.

### Restoring

Litestream v0.5 supports both restoring to the latest transaction and
point-in-time recovery (`-timestamp` / `-txid`) from MEGA S4 without any local
SQLite file on disk. Run as root in `/docker/caballus` with `backup.env`:

```sh
cd /docker/caballus

# List LTX segments available in MEGA S4 for one org (<orgId>.db):
cat > /tmp/dr-${ORG_ID}.yml <<EOF
access-key-id: \${S4_ACCESS_KEY_ID}
secret-access-key: \${S4_SECRET_ACCESS_KEY}
dbs:
  - path: /restore/${ORG_ID}.db
    replica:
      type: s3
      region: ca-central-1
      endpoint: https://s3.ca-central-1.s4.mega.io
      bucket: caballus-db-backup
      path: orgs/${ORG_ID}.db
      force-path-style: true
EOF

docker run --rm --env-file backup.env \
  -v /tmp/dr-${ORG_ID}.yml:/etc/litestream-dr.yml:ro \
  litestream/litestream:0.5 ltx -config /etc/litestream-dr.yml -level all /restore/${ORG_ID}.db

# Cold-restore latest state (or add -timestamp 2026-12-03T18:00:00Z for PITR)
# into a scratch directory beside live data, owned by 1000:1000:
mkdir -p /docker/caballus/restore-work && chown 1000:1000 /docker/caballus/restore-work
docker run --rm --user 1000:1000 --env-file backup.env \
  -v /docker/caballus/restore-work:/restore \
  -v /tmp/dr-${ORG_ID}.yml:/etc/litestream-dr.yml:ro \
  litestream/litestream:0.5 restore -config /etc/litestream-dr.yml -integrity-check full \
  -o /restore/${ORG_ID}.db /restore/${ORG_ID}.db

# Verify against live before cutting over (scratch /work must be writable for WAL -shm):
docker compose run --rm -T --no-deps --entrypoint node \
  -v /docker/caballus/restore-work:/work app \
  /app/scripts/verify-sqlite-restore.mjs /data/orgs/${ORG_ID}.db /work/${ORG_ID}.db
```

To replace a live `<orgId>.db` in production from a verified restored file:

```sh
docker compose stop app litestream
rm -f /docker/caballus/data/orgs/${ORG_ID}.db-wal /docker/caballus/data/orgs/${ORG_ID}.db-shm
cp -p /docker/caballus/restore-work/${ORG_ID}.db /docker/caballus/data/orgs/${ORG_ID}.db
chown 1000:1000 /docker/caballus/data/orgs/${ORG_ID}.db
docker compose up -d litestream app
rm -rf /docker/caballus/restore-work /tmp/dr-${ORG_ID}.yml
```

_(Historical note: the 2026-09-21 Postgres `pg_dump` / `pg_restore` rehearsal verified 45 tables across `orgs`, `volunteers`, `horses`, `audit_entries` before ADR 0033 moved persistence to per-org SQLite + Litestream.)_

## ADR 0033 Phase 3: Postgres → SQLite + Litestream Cutover Runbook

Execute this cutover once on the VPS during a quiet window (not during morning or
evening barn feed shifts). Sibling stacks (`pet-meds`, `taskrx`, `envelopes`) stay
connected to the shared `postgres` container throughout.

### 1. Pre-flight checks

```sh
ssh caballus
cd /docker/caballus
sudo docker compose ps
grep '^CABALLUS_IMAGE=' .env
# Confirm 1Password vault item `Caballus/s4` (`access-key-id`, `secret-access-key`),
# `Caballus/app/better-auth-secret`, and `Caballus/postgres/password` exist.
```

### 2. Freeze writes and take a final Postgres snapshot

```sh
sudo docker compose stop app
# Take one final Postgres safety dump before migrating:
NOW=$(date -u +%Y%m%dT%H%M%SZ)
sudo docker compose exec -T postgres pg_dump -U caballus -d caballus --format=custom \
  > "/docker/caballus/pre-phase3-${NOW}.dump"
sudo chmod 600 "/docker/caballus/pre-phase3-${NOW}.dump"
```

### 3. Install updated stack files, Litestream config, and systemd units

From a local workstation on the Phase 3 commit:

```sh
scp deploy/docker-compose.yml deploy/litestream.yml deploy/.env.tpl \
  deploy/backup.env.tpl deploy/rescues.tpl deploy/render-env.sh \
  deploy/deploy.sh deploy/backup.sh caballus:/tmp/
scp deploy/systemd/caballus-backup@.service \
  deploy/systemd/caballus-backup-replication-check.timer \
  deploy/systemd/caballus-backup-restore-check.timer \
  deploy/systemd/caballus-backup-monthly-archive.timer caballus:/tmp/
```

On the VPS:

```sh
sudo install -m 755 /tmp/render-env.sh /tmp/deploy.sh /tmp/backup.sh /docker/caballus/
sudo install -m 644 /tmp/docker-compose.yml /tmp/litestream.yml /tmp/rescues.tpl /docker/caballus/
sudo install -m 600 /tmp/.env.tpl /tmp/backup.env.tpl /docker/caballus/
sudo install -m 644 /tmp/caballus-backup@.service \
  /tmp/caballus-backup-replication-check.timer \
  /tmp/caballus-backup-restore-check.timer \
  /tmp/caballus-backup-monthly-archive.timer /etc/systemd/system/
sudo rm -f /tmp/render-env.sh /tmp/deploy.sh /tmp/backup.sh /tmp/docker-compose.yml \
  /tmp/litestream.yml /tmp/rescues.tpl /tmp/.env.tpl /tmp/backup.env.tpl \
  /tmp/caballus-backup*.service /tmp/caballus-backup*.timer
```

### 4. Render `.env` and `backup.env` and prepare `/docker/caballus/data`

```sh
cd /docker/caballus
sudo ./render-env.sh
# Verify BETTER_AUTH_SECRET is unchanged from .env.previous so live cookies stay valid:
diff <(grep '^BETTER_AUTH_SECRET=' .env.previous) <(grep '^BETTER_AUTH_SECRET=' .env)
# Verify backup.env rendered S4 credentials:
sudo grep -E '^(S4_ACCESS_KEY_ID|CABALLUS_BACKUP_BUCKET)=' backup.env | sed 's/=.*/=<set>/'

sudo install -d -o 1000 -g 1000 -m 750 /docker/caballus/data \
  /docker/caballus/data/orgs /docker/caballus/data/litestream-meta
```

### 5. Pull Phase 3 image and run the lossless Postgres → SQLite export

Run `db:export-pg` through the one-shot `pg-export` service (`--profile migration`)
connecting as the owner role `caballus` (never `caballus_app`, so RLS does not
hide rows):

```sh
TAG="<12-char-phase-3-commit>"
REGISTRY_IMAGE=$(grep -E '^REGISTRY_IMAGE=' .env | cut -d= -f2-)
IMAGE="${REGISTRY_IMAGE:-ghcr.io/rheckart/caballus}:${TAG}"
sudo docker pull "$IMAGE"
sudo sed -i "s|^CABALLUS_IMAGE=.*|CABALLUS_IMAGE=$IMAGE|" .env

PG_PW=$(sudo grep '^POSTGRES_PASSWORD=' .env | cut -d= -f2-)
sudo docker compose --profile migration run --rm -T pg-export \
  npm run db:export-pg -- --all --database-url "postgres://caballus:${PG_PW}@postgres:5432/caballus"
```

Confirm the JSON report prints `"ok": true`, `"integrityCheck": "ok"`,
`"foreignKeyViolations": 0`, and matching `pgCount`/`sqliteCount` + `pgSha256`/`sqliteSha256`
across every exported table for every Organisation, and confirm file ownership:

```sh
sudo chown -R 1000:1000 /docker/caballus/data
ls -la /docker/caballus/data/orgs
```

### 6. Start `litestream` and `app`, and switch systemd timers

```sh
sudo docker compose up -d litestream app

sudo systemctl disable --now caballus-backup-frequent.timer caballus-backup-nightly.timer || true
sudo rm -f /etc/systemd/system/caballus-backup-frequent.timer \
  /etc/systemd/system/caballus-backup-nightly.timer
sudo systemctl daemon-reload
sudo systemctl enable --now \
  caballus-backup-replication-check.timer \
  caballus-backup-restore-check.timer \
  caballus-backup-monthly-archive.timer
```

### 7. Verify replication, restore check, `/health`, and live cookies

```sh
sudo systemctl start caballus-backup@replication-check.service
sudo systemctl start caballus-backup@restore-check.service
sudo journalctl -u 'caballus-backup@*' -n 80 --no-pager

HOST=$(sudo grep -E '^RESCUES=' .env | cut -d= -f2- | python3 -c 'import json,sys; print(next(iter(json.loads(sys.stdin.read().strip().strip(chr(39))))))')
curl -sS "https://${HOST}/health"; echo
# Expect 200: {"status":"ok","database":"ok","backup":"ok","backupAgeMinutes":0,"restoreCheck":"ok","restoreCheckAgeHours":0}
curl -sS -o /dev/null -w '%{http_code}\n' "https://${HOST}/login"
# Expect 200
```

Also verify in a browser that an already signed-in volunteer session resolves
`/api/v1/me` without re-signing in.

### 8. Rollback during the 14-day soak

Because `postgres` remains running and unmodified, rolling back within the soak
window restores the pre-Phase-3 image against the Postgres snapshot from before cutover:

```sh
cd /docker/caballus
sudo docker compose stop app litestream
sudo cp -p .env.previous .env
sudo sed -i 's|^CABALLUS_IMAGE=.*|CABALLUS_IMAGE=<pre-phase-3-image>|' .env
# Restore pre-Phase-3 deploy/docker-compose.yml and deploy/deploy.sh if needed, then:
sudo docker compose up -d app
```

## Post-14-Day Soak Retirement Checklist

Complete these steps only after **14 consecutive days** of green
`caballus-backup@restore-check.service` runs and `/health` remaining `200`:

1. **Verify 14 green nightly restore checks:**
   ```sh
   journalctl -u 'caballus-backup@restore-check.service' --since '14 days ago' --no-pager
   ```
2. **Archive the `option-a-dotnet-a2ui` branch (from workstation):**
   ```sh
   git tag -a archive/option-a-dotnet-a2ui option-a-dotnet-a2ui \
     -m "Archive ADR 0032 .NET/A2UI prototype after 14 days green SQLite + Litestream production"
   git push origin archive/option-a-dotnet-a2ui
   git branch -d option-a-dotnet-a2ui
   git push origin --delete option-a-dotnet-a2ui || true
   ```
3. **Retire Caballus from the VPS Postgres cluster:**
   Confirm whether sibling stacks (`pet-meds`, `taskrx`, `envelopes`) have moved
   to their own `/docker/postgres` stack or still share `deploy/docker-compose.yml`'s
   `postgres` service (`pg-petmeds`, `pg-taskrx`, `pg-envelopes` networks).
   Leave those sibling networks and the `postgres` service untouched if sibling
   stacks still rely on them, or relocate Postgres into its own stack first.
   Once verified, drop Caballus's database and role from Postgres (keeping an
   archived copy of `pre-phase3-*.dump` offsite if needed):
   ```sh
   sudo docker compose exec -T postgres psql -U caballus -d postgres \
     -c "DROP DATABASE IF EXISTS caballus;" \
     -c "DROP ROLE IF EXISTS caballus_app;"
   ```
4. **Follow-up repository cleanup PR:**
   Remove `pg-export` from `deploy/docker-compose.yml`, remove `src/db/export-pg-to-sqlite*`,
   `src/db/migrations/`, `scripts/provision-database.sql`, the `postgres` npm
   dependency, and the temporary `postgres` service / `PG_EXPORT_TEST_URL` from
   `.github/workflows/ci.yml` and root `docker-compose.yml`.

## Texting: what has to exist before a message can leave

**Two Twilio products behind one account, and they are not interchangeable**
(ADR 0028, ADR 0029). The messaging campaign carries the **Urgent Send** — a
Shift declared Short, and an Announcement whose news will not keep, and nothing
else ever. **Verify** carries sign-in codes, and sits outside A2P brand and
campaign registration entirely. That separation is what keeps a volunteer who
replied STOP to a staffing text able to sign in, and it is what stops the
Urgent Send's kill switch or daily cap from locking the roster out of the app.

**Where registration stands for more than one rescue** (#117). How each further
rescue is registered — a subaccount per rescue under an ISV profile on the
maintainer's account, or each rescue's own Twilio account handing over a sender
— is open and on hold, and so is the existing rescue moving off the Sole
Proprietor brand onto its own EIN. Nothing in the code waits on it: a sender is
an account SID, credentials and a number per rescue whichever way it goes.

**Only the existing rescue texts** (#113, ADR 0030). The one sender — brand,
campaign, number — is registered for the rescue at `freedom-hill.caballus.tech`,
which was the bare `caballus.tech` when it was registered, and for nobody else, so its `RESCUES` entry carries `"sms": true` and every other
rescue's entry does not. A rescue without it sends no text of any kind — not an
Urgent Send, not the notice to a number somebody moved off — and its send
screens say _Texting is not set up for this rescue_ before anybody confirms.
**Signing in by text works at every rescue**: that is Verify, which is
platform-wide and outside A2P registration (ADR 0029). A second rescue texts
once it has its own registration and #114 gives each rescue its own sender.

**None of this blocks a deploy.** All five variables are absent from
`render-env.sh`'s required list on purpose: the brand and the campaign take
days to approve, and until they are approved every send refuses in words
(`sms_not_configured`) rather than dropping quietly.

**Where this stands as of 2026-09-02.** The brand and the campaign are
**Approved**, the number is bought and attached, and both Verify Services
exist — so all five values are obtainable and nothing below is waiting on
Twilio any more. What is left is a person's work: put the five values in the
vault, confirm the number's HELP and STOP auto-replies, and send the canary.
The rejection history further down is kept rather than deleted, because the
same four causes will be waiting the day the rescue re-registers under its own
EIN.

### The sole-proprietor limits, which the next person will otherwise rediscover

The brand ADR 0028 registers is **Sole Proprietor**, registered to the
maintainer personally, and **it covers the existing rescue only** — it cannot be
stretched over a second organisation, which is ADR 0028's tripwire firing (ADR
0030). Every other rescue texts nothing until it has its own brand, campaign and
number (#117) and a sender of its own (#114). It is capped:

- **One campaign.** There is no second one to put anything else on. This is
  survivable only because login lives on Verify (ADR 0029); ADR 0008 needed two
  campaigns and that is where its bill doubled.
- **One number.** Volunteers who save the contact will see it change on the day
  the rescue registers its own brand against its own EIN — the tripwire ADR
  0028 writes down. Annoying, survivable, and cheaper than a board conversation
  blocking the build.
- **About 1,000 messages a day, 15 a minute.** `src/server/sms.ts` caps itself
  at **120** in a rolling twenty-four hours, which is two full sends to sixty
  people. Tripping the app's cap means something is wrong; the carrier's is not
  reachable from normal use.

Registration wants a legal name matching government ID, a mobile that receives
a PIN **within 24 hours or the process restarts**, a physical address with no PO
box, and a public URL — which is why `caballus.tech` serves a real page (#75)
rather than a login form. **Three URLs go on the form**, and all three are
served by the application: `https://caballus.tech/` describes the messages and
the opt-in, `https://caballus.tech/privacy` is the privacy policy carrying the
non-sharing statement vetting looks for, and `https://caballus.tech/terms` is
the terms carrying HELP, STOP and the rates disclosure (#80).

### The sample messages, which have to match what the code sends

The campaign form asks for sample messages and asks whether the traffic carries
embedded links. **These are the two samples that were given, and they are the
two `src/shared/urgent.ts` composes** (#83) — recorded here because nothing else
in the repository would show a reader that the form and the code had drifted,
and a mismatch between the samples and the traffic is what carriers flag for:

```
Caballus: Feed AM on 2026-09-03 at 07:00 is short. Cover it: https://caballus.tech/shifts Reply STOP to stop.
Caballus: The farrier comes Thursday morning. More: https://caballus.tech Reply STOP to stop.
```

**These no longer match the traffic exactly.** Since Freedom Hill moved to its
own host (_Moving the existing rescue off the bare domain_), a sent link names
`https://freedom-hill.caballus.tech`, and the bare domain redirects there. The
samples above stay as the record of what the form was given, until the
campaign is updated or re-registered (#117).

**The campaign description, which vetting reads against the samples.** The
first submission was rejected with Twilio's 30886 — _Invalid Campaign
Description_ — which is the vetting bot saying the description did not spell
out who sends, who receives, and why. This is the resubmitted text, recorded
for the same reason the samples are: a rewording that drops one of the three
fails a review a week later in an email nobody would connect back to it.
Resubmitted with this text on 2026-08-30. **The dates inside Twilio's
compliance emails distinguish nothing**: both the rejection and the
resubmission confirmation stamp the _original_ submission timestamp, so an
email cannot tell you which submission it reviewed — only the campaign's
status in the console can. If a resubmission is rejected again with 30886,
the next step is a support ticket quoting the Campaign SID and asking which
part of the description failed, not a third blind resubmit.

```
Caballus is a volunteer-coordination web app for a horse rescue barn, operated
by Rob Heckart as a sole proprietor. Messages are sent through the app by the
rescue's volunteer coordinators to the rescue's own registered volunteers
(about 60 people). There are exactly two message types: (1) an alert that a
specific upcoming barn shift is short-staffed, with a link to
https://caballus.tech/shifts where the volunteer can offer to cover it, and
(2) a time-sensitive operational announcement from a rescue officer, such as a
farrier visit. Volunteers opt in when a coordinator registers them: SMS
consent is collected explicitly at invitation and recorded, as described at
https://caballus.tech/. There is no marketing and no public sign-up. Traffic
is very low — the app caps itself at 120 messages per rolling 24 hours — and
every message ends with "Reply STOP to stop."
```

A rejection is resolved by **editing and resubmitting the same campaign**,
never by creating a second one — a new campaign is a second vetting fee, and
the sole-proprietor brand only carries one anyway.

**The second rejection (2026-08-30, same 30886, two hours after resubmission)
was the page and not the words.** Vetting fetches the opt-in URL with no
JavaScript, and `/` answered every scriptless client the loading shell —
_One moment…_ — because the signed-out branch was decided by `/home`'s 401 in
a client-side effect. The consent language the form pointed at was invisible
to the one reader it was written for. The fix is in `src/routes/index.tsx`: a
cookie-less request gets the public page in the server's own HTML. Verify the
fix is actually serving before resubmitting a third time:
`curl -s https://caballus.tech/ | grep -c "What we send by text"` must answer
at least 1.

**Two more 30886 causes were found by reading the campaign in the console
rather than by rewriting the description again**, and both are the same fault:
a field that disagrees with the description beside it. 30886's own text asks
for a description matching "your selected campaign use case, sample messages,
and registered brand details", so a contradiction anywhere in that set is the
error, not only a vague description.

The **opt-in field** (_How do end-users opt in to receive messages?_) said end
users opt in by visiting the site, signing in and choosing to opt in "in the
future" — self-serve, and a roadmap. The description says the opposite in the
same campaign: a coordinator collects consent at invitation and there is no
public sign-up. The third attempt replaced it with an accurate account of the
coordinator's own act, and **that one was rejected too, with 30909** — a
different error, and the first sign of progress in three attempts, because
30886 was gone and the description had passed.

**30909 is the reviewer saying they cannot verify how anybody consented**, and
its companion codes are where the answer is: 30924 wants the required
disclosures inside the consent language itself, and 30921 is a flow behind a
login that no reviewer will ever see. An accurate description of an
unverifiable process is still unverifiable. Both are closed by one move —
`SMS_CONSENT` in `src/components/public.tsx`, quoted verbatim in the three
places that have to agree (#79): the checkbox a Volunteer Coordinator ticks in
`src/routes/admin/volunteers.tsx`, the public page at `/` where a reviewer with
no session reads the identical words, and the campaign field below. A
paraphrase in any one of them is the drift the constant exists to prevent, and
`src/routes/index.test.tsx` asserts each clause **by its words** rather than
against the constant, the way `privacy.test.tsx` and `terms.test.tsx` do.

This is the fourth attempt's text, recorded here for the same reason the
description and the samples are — plain ASCII, because a curly quote or an em
dash in a carrier form is a needless variable:

```
There is one opt-in path and no others. There is no public sign-up, no
web form, no keyword opt-in, and no purchased or shared list.

The workflow, start to finish: a Volunteer Coordinator at the horse
rescue brings a new volunteer on in person or by phone. The coordinator
opens the volunteer's record in the Caballus web app and reads them this
disclosure, word for word:

"Caballus will text you when a shift you could work is short, or when
there is rescue news that will not keep. Message frequency varies.
Message and data rates may apply. Reply STOP to stop and HELP for help.
Your sign-in codes are separate, and STOP never stops those."

The volunteer answers yes or no. The consent checkbox beside those words
is unchecked by default and is never pre-selected; the coordinator ticks
it only on a yes, and a no is recorded as a no. The date of the answer
is stored on the volunteer's record, and only a record carrying a
recorded yes is ever sent a message.

Reviewers can read the identical disclosure, quoted word for word and
without signing in, at https://caballus.tech/ under the heading "You
cannot sign yourself up". That page also links the privacy policy at
https://caballus.tech/privacy and the terms at
https://caballus.tech/terms.

A volunteer can reply STOP at any time, ask a coordinator to remove
their number, or remove it themselves once signed in.
```

The quoted paragraph in the middle of it is `SMS_CONSENT` exactly, which is the
point: a reviewer clicks the URL, reads the same paragraph under a heading of
its own, and the two cannot come apart without a test failing first.

The **operator's name** was the other one. The description said _Rob Heckart_;
the registered sole-proprietor brand is **Charles Heckart**, which is the legal
name on the ID that verified it. `Charles "Rob" Heckart` is what the
description now carries — true, and matching the brand a reviewer holds it
against. `src/components/landing.tsx` still says _Rob Heckart_ and that is
fine: it is the name the rescue's volunteers know, and the campaign is where
the legal one has to appear.

One thing the console showed that was **not** a vetting problem and was still
a send-time one: no phone number was assigned to the Messaging Service.
**Resolved 2026-09-02** — `+1 667 225 3977` (Annapolis, MD) is bought and is
the one sender on `MG…`. It stays written down because the failure it would
have caused is the one this section exists to prevent: a campaign approved, a
send that looks fine, and nothing to send it from.

The link is the sending rescue's own origin — `https://` and its `RESCUES` host,
or `http://localhost:3000` on a development box — passed in from
`src/server/urgent/send.ts` rather than read by the composers (#113), so a
development send never names production and one rescue's text never links to
another's. **Never a shortener**: bit.ly and its kind
are the most reliable way to have a campaign blocked, because a carrier cannot
see where the link goes.

The link costs about thirty characters, which can push an **Announcement** —
which carries an officer's free text and is already the long one — from one
segment into two. That doubles what Twilio bills for it and what it counts
against the brand's thousand a day. It is worth knowing and is not worth a
limit: nothing truncates an officer's words to save a fifth of a cent, and the
app's own cap counts **sends** rather than segments, so `DAILY_CAP` is unmoved.

The **mobile-change notice** is the one text that is not an Urgent Send and it
carries no link, deliberately: it says _tell a coordinator_, which a link does
not help with.

**HELP and STOP auto-replies are a console setting, not code.** Twilio answers
both keywords for a US number by default; `src/server/sms.ts` only recognises
the 21610 a blocked send comes back with. Confirm the default is on for the
number before the canary, because `/terms` promises a HELP reply and this
repository is not what keeps that promise. Roughly $4 one-time, $15 campaign vetting and $2 a
month, plus a number at about $1.15 and messages at about $0.008 plus carrier
pass-through. **Campaign approval runs 3–7 business days.** Confirm the
no-EIN rule at the form before paying anything: one secondary source claims 2026
changed it, the vendor's own guide wins, and thirty seconds at the form beats a
rejected brand.

### Two Verify Services, not one

`TWILIO_VERIFY_SERVICE_SID` is the login door and
`TWILIO_VERIFY_CHANGE_SERVICE_SID` is `/me/mobile`. A code issued against one
cannot be checked against the other **at the vendor**, which is Verify's
spelling of the `change-email-otp-` separation ADR 0027 built for the address.
Creating the second Service in the console is free and takes a minute. Both are
required together: falling back to one for both purposes would fail on the day
somebody changed their number rather than at boot, which is the quietly-wrong
shape the pair exists to prevent.

**Both exist as of 2026-09-02**, under Identity & security > Verify >
Services: the login door is the one named **Caballus**, and `/me/mobile`'s is
**Caballus Number Change**. The SIDs are values and live in the vault with the
other three rather than here. Two things about the friendly name are worth
knowing before anybody renames one. It is **not** a console label — Verify puts
it in the message body, so the login code reads _Your Caballus verification
code is: 123456_ and the other reads _Your Caballus Number Change verification
code is:_, which is why the two cannot simply both be called Caballus. And
setting one at all requires ticking a warranty that you are authorised to use
that name and can show Twilio evidence within 72 hours, which is a statement a
person makes rather than a field a script fills.

The console enables the **Email** channel alongside SMS whether or not you ask
for it. Harmless — `src/server/auth/verify.ts` only ever calls the SMS channel
— and left alone rather than fought with.

### What is not done here, and cannot be

Everything above is paperwork against Twilio's console (#76) and none of it is
in this repository. What **is** here is the plumbing: the five variables in
`.env.example` and `deploy/.env.tpl`, the vault item above, and code that
refuses in words when they are unset. Adding a variable is still three files
(_Changing a secret_ above), and `deploy/.env.tpl` still has to be copied to the
box by hand.

**The canary is a person's job.** Once the campaign is approved, send one real
text from production and confirm it by eye on a real handset, then record it
here beside the restore rehearsal. Nothing automated can do that: unregistered
US A2P traffic is _silently filtered_ rather than rejected, so a
successful-looking send proves nothing at all.

**There is no inbound webhook, and that is deliberate.** Twilio honours STOP
itself and refuses the message; the application learns about it from the
refusal's own error code and stamps `volunteers.sms_stopped_at`, so the next
_this reaches 47 of 60_ is right. An endpoint for a stranger's POST is a real
surface, and ADR 0016 requires every one to be declared in the contract with an
authorization.

## What is deliberately not built yet

**1Password, past the first render.** The render itself is built — see
_Secrets are rendered from 1Password_ above — and two things around it are not.
The template on the box is a hand-copied file, so a variable added to
`deploy/.env.tpl` in the repository is not live until somebody `scp`s it; that
is the same gap `deploy/README.md` already names for the compose file and the
scripts, now with one more file behind it. And **the service-account token has no
rotation**. `op service-account create` takes `--expires-in` and this one was
created without it, on purpose — an expiry is a deploy that stops working on a
date nobody wrote down. The cost of that choice is a token that lives forever
until somebody replaces it by hand, and nothing reminds them to. The render
fails loudly rather than silently, which is the part that had to be true first.

**Outgoing mail.** `SMTP_URL` is empty, which means no transport at all and a
sign-in that fails loudly rather than appearing to work. **Nobody can sign in
until a Fastmail app password is in place**, because an emailed code is the
only credential there is (ADR 0009).

**Monitoring.** No Uptime Kuma check yet. `/health` exists for it to call.

**Zero-downtime deploys.** The application container is stopped and started, so
Traefik answers 502 for a few seconds. At maintainer-and-testers scale that
costs nothing; starting the new container alongside and cutting over after
health is the upgrade when it stops being free.
