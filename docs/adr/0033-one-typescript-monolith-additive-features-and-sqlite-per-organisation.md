---
status: accepted
supersedes: 0032 (replaces C# / .NET 11, Aspire, and A2UI v1.0 with one TypeScript modular monolith, additive Feature modules, server-rendered HTML desk slots, and a local-first offline barn island)
amends: 0006 (replaces Caballus's Postgres 18 usage and 15-minute pg_dump timer with SQLite per Organisation and a Litestream v0.5 sidecar replicating to MEGA S4), 0007 (replaces Postgres 18 RLS, Drizzle, TanStack Start, and pg-boss with SQLite per Organisation, plain SQL migrations, SSR HTML desk screens, an org-local transactional outbox, and an offline delta-sync island), 0008 (replaces Better Auth with native per-Organisation email OTP and DB-backed sessions while keeping instant revocation and Twilio Verify), 0028 (moves Urgent Send fan-out into an org-local transactional outbox, persists the 120/24h daily cap per Organisation, makes Urgent SMS an opt-in Feature, and replaces the single `sms: true` boolean with per-Organisation sender credentials in `RESCUES`), 0030 (removes the synthetic opaque Account email workaround because each Organisation owns its own database file)
---

# One TypeScript monolith, additive Features, and one SQLite database per Organisation

Two premises changed after [ADR 0032](0032-additive-feature-modules-and-a2ui-on-dotnet-aspire.md) was written, and together they point to a simpler architecture. First, unifying backend tooling with `overarch` on C# / .NET 11 and Aspire is not required — removing the primary reason ADR 0032 left TypeScript and took on two-language separation plus an A2UI v1.0 protocol across `dotnet/` and `web/` (~39,340 non-test lines across C# and TypeScript). Second, Caballus must serve more than horse rescues — working farms, boarding barns, and future shift-based Organisations — so ADR 0032's core structural lesson remains essential: **the Core must be feature-blind, and optional capabilities must compose additively rather than be subtracted with scattered `if (settings.<x>)` checks**.

This ADR keeps Caballus in **one TypeScript codebase** on a single VPS (ADR 0006), combines **additive Feature modules** with **server-rendered HTML desk slots** and a **local-first offline barn island**, isolates every Organisation into **its own SQLite database** replicated continuously by a **Litestream v0.5 sidecar to MEGA S4**, and moves Urgent Sends and digests into an **org-local transactional outbox**.

## The decision

### 1. One TypeScript monolith with a feature-blind Core and additive Feature modules

ADR 0032 demonstrated why taking a full rescue as the base and subtracting Features across endpoints, shared helpers, and client routes leaked six bugs on `organisation-features` and forced twelve route components to fetch `/me` independently. Rather than crossing into C# assemblies to cure that, **the same additive boundary is enforced inside one TypeScript package**:

- **`src/core/` owns the universal operations kernel and is strictly feature-blind.** Core implements Organisations and `OrganisationSettings`, `ShiftTypes`, `Workers`, `Roles`, `DomainScopes`, `Spaces`, `Announcements`, `Contacts` (including the pinned `Boss`), `StandingRules`, `ShiftPatterns`, `Shifts` (generation, Cover, Drop, assign, edit, Short, close, history), `Tasks` and `TaskAssignments` for Organisation-wide and `Space` subjects ordered by `Task.Position`, hand-added `Items`, `Checklists` and append-only `ItemOutcomes`, `ShiftNotes`, `Observations` (attached to a `Shift` by default), `Escalations` and threads, org-local transactional `outbox_*`, and `Audit`.
- **Mechanical boundary enforcement (ADR 0016).** ESLint (`no-restricted-imports`) and CI forbid `src/core/` from importing anything under `src/features/*`, and forbid `if (settings.<x>)` inside Core domain logic or Core UI renderers.
- **Declarative `FeatureModule` plugins.** Core exposes `CoreModuleHost`, into which each Feature registers contributions behind explicit extension points:
  - `routes`: Feature HTTP endpoints; Core's router checks active Features on every dispatch and answers `403 feature_not_used` before execution or idempotency-key recording when a Feature is off.
  - `nav`: Destinations added only when their Feature (or compound condition, such as `/admin/products` requiring `horse_records` **or** `supplies`) is active and the Worker holds a defining Domain Scope (ADR 0026).
  - `slots`: HTML injection callbacks into named Core desk/screen slots (`admin_volunteers.tabs`, `admin_volunteers.kpis`, `admin_tasks.subjects`, `admin_whiteboard_read.panels`, `shifts.actions`, `shift_work.badges`, `shift_work.hand_add_subjects`, `shift_work.report`, `home.setup`).
  - Domain hooks matching ADR 0032's extension contract: `rosterGates`, `shiftAuthorityPolicy`, `staffingGapContributors`, `materializationContributors`, `conditionEvaluator`, `tickGuards`, `closeBlockers`, `observationAttachmentPolicy`, and `setupSteps` (used by [ADR 0034](0034-a-new-organisation-starts-with-guided-setup-not-an-empty-home.md)).
- **Closed list of nine additive Features.** All eight Features from [ADR 0031](0031-an-organisation-chooses-its-features-and-a-gate-it-switches-off-is-not-an-override.md) (`compliance`, `medication_authority`, `leads`, `weather`, `supplies`, `board`, `attendance`, `horse_records`) plus **`urgent_sms`** (opt-in, off by default so non-rescue Organisations face no 10DLC paperwork, SMS consent UI, or Urgent Send controls). Starter shapes (`--shape rescue|farm|...`) remain bootstrap presets that initialize `orgs` once — never `if (org.shape === ...)` code branches.
- **Shared schema across every Organisation database (ADR 0031 preserved).** Every `<orgId>.db` runs identical SQL migrations. Unused Feature tables remain empty when a Feature is off, so switching a Feature on later works immediately with zero schema migration, and switching a Feature off hides its screens and disables its gates without deleting historical records.

### 2. Hybrid UI: server-rendered HTML desk slots + local-first offline barn island

Because client and server share one TypeScript language, pure domain derivations (`rostering`, `staffing`, `conditions`, `materialization`, `prep-queue`, `shift-close`) execute identically in both environments with zero DTO transcription and no 26-component A2UI wire protocol:

- **Desk, read, and setup screens are server-rendered HTML with additive slots.** `/`, `/setup`, `/shifts`, `/history`, `/contacts`, `/escalations`, `/me`, and every `/admin/*` Destination render complete HTML on the server, preserving Field Signal tokens and ergonomics (Tailwind CSS, 48 px minimum touch targets, sunlight contrast, no hover-only affordances per ADR 0025). Each Core template calls `renderSlot('<surface>.<slot>', ctx)`, invoking only active Feature contributors. All six subtractive leaks from ADR 0032 disappear structurally: disabled Features render no Waivers tab, no horse threshold forms, no whiteboard `grid` panel, no horse hand-add subject, and no dead `/admin/products` link, and the twelve duplicated `/me` fetches and stale sidebar chrome go away entirely.
- **Barn Work Surfaces run a compact TypeScript offline island.** `/shifts/:shiftId`, `/shifts` offline shell support, and `/board` mount a focused client bundle (~2.2 KB gzipped in our POC) backed by IndexedDB and **Delta-Sync**:
  - `GET /api/v1/sync/snapshot` seeds or refreshes the active Shift's working set (`cacheableOffline`).
  - `GET /api/v1/sync?since=<seq>` pulls compact JSON deltas on reconnect or via **Server-Sent Events (SSE)** for live `/board` and multi-volunteer `/shifts/:shiftId` updates (replacing 80 polling requests/hour on the Board with one long-lived SSE stream).
  - `POST /api/v1/sync` pushes queued `ItemOutcomes`, `Observations`, and `Short` mutations in a single round trip with client-minted UUIDv7 `Idempotency-Key`s (ADR 0005, ADR 0020), showing `Unsent` badges and blocking Shift close locally until committed. Actions marked `NeverQueued` (`Cover`, `Drop`, `ActingLead`, `AddByHand`, `EditShift`) stay direct online mutations.

### 3. One SQLite database per Organisation with Litestream v0.5 replication

ADR 0007 declined SQLite for one reason: losing Postgres row-level security (`app.org_id`) would require error-prone query scoping across every table. **One SQLite database file per Organisation reverses that premise completely** because Caballus already maps every Organisation 1:1 to a hostname and an immutable `orgId` (ADR 0030):

- **On-disk layout and host routing.** A local persistent Docker volume mounts `/data/orgs/`. Each Organisation owns `/data/orgs/<orgId>.db`, named by its immutable `orgId` so a hostname change or rebrand never renames the database. Every HTTP request resolves `Host` against configuration (`RESCUES`, fail-closed `404` for unmapped hosts per ADR 0030) and borrows that Organisation's cached SQLite connection (`PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA busy_timeout = 5000`, `PRAGMA foreign_keys = ON`, `PRAGMA mmap_size = 67108864`).
- **Physical tenant isolation.** Multi-tenancy moves from row-level policies to the filesystem. `org_id` tenant columns, 43 Postgres RLS policies, `SET LOCAL app.org_id`, and dual `caballus_app` / owner roles disappear. A missing `WHERE` clause cannot leak another Organisation's records across files.
- **Write discipline.** Every write opens `BEGIN IMMEDIATE` so writers serialize cleanly on `busy_timeout` instead of upgrading mid-transaction and hitting immediate `SQLITE_BUSY` failures. External network I/O (SMTP, Twilio, vision models, weather APIs) MUST NEVER execute inside a SQLite transaction. Application code does not invoke manual `PRAGMA wal_checkpoint(TRUNCATE)`; Litestream coordinates checkpoints.
- **Litestream v0.5.13+ sidecar container.** In `deploy/docker-compose.yml`, a dedicated `litestream` sidecar shares the local `/data` volume with `app`. Consistent with `deploy/backup.env.tpl` (ADR 0006), **`app` mounts `.env` only and never holds S4 backup keys; `litestream` mounts `backup.env` only**. Using Litestream v0.5 directory watching (`watch: true`), adding a new `<orgId>.db` replicates automatically within seconds with no daemon restart:

  ```yaml
  # deploy/litestream.yml
  access-key-id: ${S4_ACCESS_KEY_ID}
  secret-access-key: ${S4_SECRET_ACCESS_KEY}

  dbs:
    - dir: /data/orgs
      pattern: '*.db'
      watch: true
      meta-dir: /data/litestream-meta
      replica:
        type: s3
        endpoint: https://s3.ca-central-1.s4.mega.io
        bucket: caballus-db-backup
        path: orgs
        force-path-style: true
  ```

- **RPO, PITR, verified restores, and legal retention.** Litestream streams compressed LTX WAL frames continuously (~1-second RPO, down from `deploy/backup.sh`'s 15-minute `pg_dump` window), supports point-in-time recovery (`litestream restore -timestamp ...`), and eliminates the scheduled `pg_dump` script. A lightweight daily host timer preserves ADR 0006's rehearsed restore verification by restoring each org DB to `/tmp/restore-check.db`, running `PRAGMA integrity_check` plus sanity counts (`orgs`, `volunteers`, `audit_entries`), and updating the `/health` freshness stamp. Long-term legal retention beyond rolling compaction (e.g., Releases and Attendance kept 5+ years or indefinitely) is preserved either by disabling remote retention pruning on S4 or archiving a monthly snapshot alongside Litestream.
- **Migrations (ADR 0007 preserved).** Migrations never run at application boot. An explicit one-shot deploy `migrate` command iterates `/data/orgs/*.db`, takes an atomic pre-migration safety snapshot via `VACUUM INTO` (~47 ms per org in our POC), applies pending plain `.sql` migrations inside `BEGIN IMMEDIATE` tracked in `_migrations`, and aborts before traffic cutover if any Organisation DB fails.
- **Provisioning and offboarding.** `bootstrap` creates `/data/orgs/<orgId>.db`, runs migrations, seeds `orgs` + shape preset + founding President/Owner, and prints the `RESCUES` entry; Litestream begins replicating automatically. Exporting or offboarding an Organisation is copying one `.db` file.

### 4. Native per-Organisation auth, existing VPS email, and Outbox-backed SMS

- **Existing VPS email and native per-Organisation OTP / sessions.** Email transport remains on the existing VPS mail setup. Inside each `<orgId>.db`, ~150 lines of native auth replace Better Auth's 3-table wrapper: 6-digit email OTP codes (5-minute lifetime, 5 attempts, SHA-256 hashed) and DB-backed `httpOnly` session rows scoped to the Organisation's hostname. Because each Organisation owns its own SQLite file, ADR 0030's synthetic opaque Account email workaround is no longer needed; session revocation stays a single indexed local read, and Litestream's ~1-second RPO shrinks ADR 0008's post-restore session resurrection window from 15 minutes to ~1 second.
- **Shared Twilio Verify (ADR 0029 unchanged).** Twilio Verify remains one platform-wide service with its existing two Services (`sign-in` and `change-mobile`), exempt from 10DLC queues and isolated from notification `STOP` lists. Once Verify confirms possession of the handset, the server mints a session directly inside that Organisation's `<orgId>.db`.
- **Urgent SMS upgraded for SQLite and multi-Organisation compliance (ADR 0028 amended):**
  - **Opt-in `urgent_sms` Feature.** Core has no Urgent Send checkboxes, reach counts, or `SMS Consent` fields unless `urgent_sms` is enabled for that Organisation.
  - **Org-local transactional outbox (`outbox_sms` / `outbox_email`).** In the existing TypeScript server, `src/server/urgent/send.ts` sends ~60 Twilio HTTP calls inside `mutation`'s database transaction, and `sendStaffingDigest` sends emails the same way. On SQLite, holding external HTTP calls inside a transaction would lock that Organisation's single writer for seconds. Instead:
    1. Transaction 1 (<1 ms) checks the org's rolling 24-hour cap (`120` entries in `outbox_sms`, replacing `src/server/sms.ts`'s volatile global in-memory `sentAt` array with durable per-Organisation state), stamps `shifts.urgent_sent_at` or `announcements.urgent_sent_at`, inserts `pending` rows into `outbox_sms`, and commits immediately.
    2. Outside any transaction, the request drains that batch against Twilio with bounded concurrency (~10 raw `fetch` requests in flight), records `sent` / `failed` in brief micro-commits (and stamps `volunteers.sms_stopped_at` on Twilio `21610`), and returns the loud `sent / failed / stopped` outcome. If the process crashes mid-send, an in-process restart recovery worker drains remaining `pending` rows without double-texting delivered recipients. `sendStaffingDigest` follows the same `outbox_email` pattern.
  - **Per-Organisation sender credentials in `RESCUES`.** Replace `"sms": true` in `deploy/rescues.tpl` with an optional per-Organisation sender block (`accountSid`, `authToken`, `fromNumber` / `messagingServiceSid`) rendered from 1Password. Keeping sender secrets in environment config keeps them out of `<orgId>.db` and therefore out of S4 backups, while preserving isolated 10DLC brands, numbers, and `STOP` lists per Organisation.

### 5. Measured POC evidence and phased migration path

Isolated prototypes verified against our live baseline benchmark suite support this architecture:

- **Sub-millisecond local reads and single-writer headroom:** Local SQLite SSR/delta endpoints measured `0.26–1.62 ms` median latency (`GET /shifts/:id` hybrid SSR + snapshot at `1.62 ms` p50, `GET /api/v1/sync/snapshot` at `1.58 ms` p50), versus `23.01 ms` in the TypeScript Hono + Postgres baseline and `88.8 ms` in `.NET` A2UI. Under 6 concurrent Workers × 100 writes (600 writes total) with `WAL` + `BEGIN IMMEDIATE` + `busy_timeout = 5000`, SQLite sustained **2,074.8 writes/s with 0 `SQLITE_BUSY` errors**.
- **Pre-migration online snapshot cost:** `VACUUM INTO` on a populated org DB completed in **47 ms** (`314 KB` gzipped), compared to `3,837 ms` for a `pg_restore` cycle.
- **Outbox removes writer lock contention:** Moving simulated external fan-out out of the SQLite transaction cut concurrent Worker checklist tick p50 latency from **`1,524 ms` down to `20.18 ms`** (`~75x` faster under concurrent Urgent/digest sends).
- **Barn connectivity efficiency:** The ~2.2 KB gzipped barn island reduced a simulated cold boot on 1-bar signal (`400 kbps`, `400 ms` RTT) from `~6.6 s` (`249 KB` gz) / `~4.6 s` (`163 KB` gz in A2UI) down to **`~0.89 s` (`4.35 KB` gz)**, and batched 15 offline ticks on reconnect into 1 request (`~0.42 s`, `774 B` gz).

Migration executes in four reversible phases from the TypeScript codebase:

1. **Phase 0 — Verification & Static Guardrail:** Smoke-test Litestream v0.5.13+ against the real MEGA S4 bucket (`force-path-style: true`, `watch: true`, `litestream restore -timestamp`); add ESLint `no-restricted-imports` + CI checks establishing the `src/core/` vs `src/features/` boundary.
2. **Phase 1 — Additive Modules, Slots & Outbox:** Introduce `CoreModuleHost`, split existing domain/UI code into `src/core/` and the nine `src/features/*` vertical slices behind HTML slot renderers, migrate Urgent SMS and email digests to `outbox_sms` / `outbox_email`, and move Twilio sender credentials per Organisation into `RESCUES`.
3. **Phase 2 — DB-per-Org SQLite & Native OTP Cutover:** Port repositories and plain `.sql` migrations to SQLite (`_migrations` + `VACUUM INTO` deploy hook), replace Better Auth with native per-Organisation OTP/sessions (retaining Twilio Verify), build the delta-sync barn island for `/shifts/:shiftId` and `/board`, and rehearse a lossless Postgres -> `<orgId>.db` export script verified by row counts and SHA checksums.
4. **Phase 3 — Litestream Cutover & Postgres Retirement:** Deploy `app` + `litestream` sidecar with daily automated `litestream restore` integrity verification, run 14 days of green restore checks, archive the `option-a-dotnet-a2ui` branch, and remove Caballus from the VPS Postgres cluster (leaving `postgres` in `deploy/` solely if sibling stacks `pg-petmeds` and `pg-taskrx` still share it, or moving that service into its own stack).

## Considered options

- **Continuing with `.NET 11 + Aspire + A2UI v1.0` (ADR 0032).** Declined once `overarch` tooling alignment was removed: maintaining two languages, ~39.3k lines of parallel implementation, and an A2UI translation layer buys nothing when modular boundaries and additive UI slots live naturally in TypeScript.
- **Patching subtractive Postgres + TanStack Start.** Declined for the reasons recorded in ADR 0032: without inverting Core vs Features and removing client feature-flag duplication, new Features and Organisation shapes keep leaking across routes and shared helpers.
- **Single shared SQLite database with `org_id` columns.** Declined because a single shared file re-introduces ADR 0007's manual query-scoping hazard without Postgres RLS, creates single-writer contention _between_ unrelated Organisations, and makes exporting or restoring one Organisation harder.
- **Managed edge SQLite (Turso / libSQL) or Convex + Clerk.** Declined under ADR 0006 and ADR 0008: Caballus already runs reliably on one VPS with an existing mail server and MEGA S4 bucket, needs no per-MAU vendor dependency, and keeps backup keys and Volunteer PII in infrastructure the maintainer controls.

## What would make this wrong

- **MEGA S4 exhibits an S3 API incompatibility with Litestream v0.5 LTX compaction/uploads** during Phase 0 smoke testing. Fix before committing: verify Litestream against MEGA S4 first; fallback is Cloudflare R2 / Backblaze B2 for LTX replication, or periodic `VACUUM INTO` + `rclone` synced snapshots if remaining on S4 proves incompatible.
- **Feature conditionals (`if (settings.<x>)`) or `src/features/*` imports creep back into `src/core/`.** Any such breach reproduces ADR 0032's subtractive monolith and must fail CI immediately.
- **External HTTP or SMTP calls remain inside a SQLite transaction.** Any network request run between `BEGIN IMMEDIATE` and `COMMIT` stalls that Organisation's barn ticks until it times out.
- **`/data` is mounted over NFS, SMB, or multi-host shared storage.** SQLite WAL/SHM locks require local POSIX block storage on the same host running `app` and `litestream`.
- **A single Organisation outgrows one SQLite writer.** Horizontal growth across many Organisations scales cleanly by placing different `<orgId>.db` files on additional VPS nodes; only extreme concurrent write volume _inside one Organisation_ (far beyond a barn or farm's shift roster) would force revisiting Postgres for that tenant.
