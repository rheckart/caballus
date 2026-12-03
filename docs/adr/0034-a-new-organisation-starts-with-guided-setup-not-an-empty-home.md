---
status: accepted
extends: 0026 (plain Workers never see setup Destinations they cannot act on; Home stays calm when empty), 0031 (setup adapts to the Organisation's chosen Features and surfaces new steps when a Feature is switched on later), 0033 (setup steps compose additively through `FeatureModule` contributors rather than hardcoded conditionals in Core)
---

# A new Organisation starts with Guided Setup, not an empty Home

When `bootstrap` creates a new client Organisation today and its founding President or Owner signs in, `/` (`src/routes/index.tsx`) drops them straight onto the barn dashboard:

> _"Nothing needs you right now — no shift coming up, nothing posted, nothing short and nothing open."_

Beside that sits a **"Post an announcement"** form — useful on a running rescue's wall, meaningless on day zero — and an Admin sidebar listing up to fourteen flat, unordered Destinations (`src/shared/navigation.ts`). A new client has no indication of what must be configured first, which steps depend on earlier records, or that **Whiteboard Read** (`/admin/whiteboard-read`) can populate half of a barn from photographs in minutes.

Those dependencies are real blockers today:

- On `--shape farm`, `bootstrap` deliberately creates **zero Shift Types** (`src/server/auth/bootstrap.ts`), so opening _Shift patterns_ hits an immediate dead end until Shift Types exist.
- Space-scoped Tasks and Horse placements want _Spaces_ first; Feed Schedules and Days-of-Supply readings depend on _Products_; recording a Worker's Release requires a published _Release Version_ when `release_required` is on; and recurring Shifts require _Shift Patterns_.

One vocabulary line stays strict ([`CONTEXT.md`](../../CONTEXT.md)): in Caballus, **Orientation** means a rescue intake event for a Worker, and _"onboarding"_ is avoided to prevent conflating the two. This capability is therefore **Organisation Setup** (`/setup`).

## The decision

### 1. Setup readiness is derived from live domain tables, not a separate wizard state

Step completion is computed dynamically from real domain records (`COUNT` of active `shift_types`, `tasks`, `spaces`, `shift_patterns`, `volunteers`, `release_versions`, `horses`, `products`, `contacts`, barn coordinates, and so on). Creating records inside `/setup`, through normal `/admin/*` screens, via `bootstrap`, or through **Whiteboard Read** automatically checks off the corresponding setup steps with zero dual-state drift.

Only two small persisted attributes live on `orgs`:

- **`setup_dismissed_at` / `setup_dismissed_by`:** Audited timestamp set when an Officer dismisses the post-readiness setup card on `/` (reopening `/setup` later always remains possible from Admin navigation).
- **`setup_skipped_steps`:** Audited set of optional step IDs explicitly marked _"Not right now"_ (such as Contacts, Supplies readings, or an optional fast path) so non-essential steps do not nag indefinitely. Prerequisite steps cannot be skipped.

### 2. Audience split and Home behavior (honoring ADR 0026)

- **Setup-capable Officers (holding `grants`, `roster`, or `horse_care`):**
  - **Before operational readiness** — defined as lacking the minimum Core operational bar (`>= 1` non-retired `ShiftType`, `>= 1` `Task` or enabled `horse_records` feeding work, and `>= 1` `ShiftPattern` or upcoming `Shift`) while `setup_dismissed_at IS NULL` and the Organisation has **zero historical closed Shifts** — visiting `/` lands directly on **Guided Setup** (`/setup`) instead of _"Nothing needs you right now"_ and the empty announcement composer.
  - **After operational readiness (partial setup):** `/` returns to the normal daily Home dashboard and renders a compact, dismissible progress card in Core's `home.setup` slot (_"5 of 7 setup steps complete — Finish setup"_) until remaining active-Feature steps are satisfied, skipped, or dismissed.
  - **Enabling a Feature later:** When an established Organisation turns on a Feature in `/admin/settings` (for example, a farm enabling `horse_records` or `compliance` months later), `/setup` surfaces only the newly active incomplete steps and `/admin/settings` links directly to _"Set up <Feature>"_, never hijacking `/` away from active barn shifts.
- **Plain Workers (no admin Domain Scopes):** Never see `/setup` or setup progress chrome (ADR 0026). If a plain Worker signs in before any Shift is scheduled, Home shows one calm sentence: _"<Organisation Name> is still getting set up — your upcoming shifts will appear here once scheduled."_

### 3. Additive, dependency-ordered stages via `ISetupStepContributor`

Following [ADR 0033](0033-one-typescript-monolith-additive-features-and-sqlite-per-organisation.md), Core defines an `ISetupStepContributor` extension hook and owns only universal Core setup steps. Active `FeatureModule` plugins inject their steps into the appropriate stage with explicit `dependsOn` links; disabled Features emit nothing at all.

| Stage                    | Step                                                                                                      | Owner                             | Required scope                     | Prerequisite & requirement                                                                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| **1. How you work**      | Review Organisation details, timezone & active Features                                                   | Core                              | `grants`                           | Recommended first; lets a client adjust beyond initial `rescue`/`farm` presets                   |
| **2. Basics**            | _Fast path:_ **Read the whiteboard** (`hay`, `contacts`, `rules`, plus `grid` when `horse_records` is on) | Core (+ `horse_records` slot)     | `horse_care` / `roster`            | Optional shortcut; auto-checks imported items                                                    |
| **2. Basics**            | Name your Shift Types                                                                                     | Core                              | `roster`                           | **Required.** Pre-seeded on `rescue` preset; offers one-tap starter suggestions on `farm` preset |
| **2. Basics**            | Add Spaces                                                                                                | Core                              | `horse_care`                       | Optional/skippable for Organisation-wide-only chore farms                                        |
| **2. Basics**            | Create Tasks / Chores (Org-wide or per-Space)                                                             | Core                              | `horse_care`                       | **Required** unless `horse_records` carries care work                                            |
| **2. Basics**            | Add Contacts & pin the `Boss` + Standing Rules                                                            | Core                              | `roster`                           | Optional/skippable                                                                               |
| **2. Basics**            | Publish first `Release Version`                                                                           | `compliance` (`release_required`) | `roster`                           | **Required before recording Worker Releases**                                                    |
| **2. Basics**            | Catalogue `Products`                                                                                      | `horse_records` or `supplies`     | `horse_care` / `supplies`          | Prerequisite for Feed Schedules and Days of Supply                                               |
| **2. Basics**            | Add Horses & Feed Schedules                                                                               | `horse_records`                   | `horse_care`                       | Depends on Spaces and Products                                                                   |
| **2. Basics**            | Place barn & set Condition Thresholds                                                                     | `weather`                         | `horse_care`                       | Required for weather-gated Conditions when `weather` is on                                       |
| **2. Basics**            | Record starting Days-of-Supply readings                                                                   | `supplies`                        | `supplies`                         | Depends on Products                                                                              |
| **2. Basics**            | Enrol barn `Board` tablet                                                                                 | `board`                           | `roster`                           | Depends on `horse_records` and `boardToken` configuration                                        |
| **2. Basics**            | Check `Urgent SMS` sender & consent readiness                                                             | `urgent_sms`                      | `grants`                           | Surfaces whether per-Org Twilio sender is live in `RESCUES` or pending 10DLC approval            |
| **3. People & schedule** | Add Workers (email or mobile)                                                                             | Core                              | `roster`                           | Recommended; ordered after Release Version when `compliance` is active                           |
| **3. People & schedule** | Create first Shift Pattern & generate Shifts                                                              | Core                              | `roster`                           | **Required for operational readiness.** Depends on Shift Types                                   |
| **4. Dry run**           | Preview your first Shift Work Surface                                                                     | Core                              | `roster` / `horse_care` / `grants` | Optional capstone opening `/shifts/:shiftId`                                                     |

### 4. Inline quick steps, deep links with return bar, zero duplicate writes

- **No duplicate business logic or write paths:** Compact foundational steps (reviewing Features, naming initial Shift Types, adding initial Spaces, Tasks, Contacts, or Workers) render inline forms inside `/setup` that submit to the **exact same** Core/Feature handlers, validation rules, and audit trail as `/admin/*`.
- **Deep links preserve setup context:** Multi-part screens (`admin/whiteboard-read`, `admin/horses`, `admin/shift-patterns`, `admin/thresholds`) open from `/setup` with `?from=setup`, displaying a slim top bar (_"Back to Setup — X of Y done"_) instead of duplicating complex screens.
- **Disabled and explained prerequisites (ADR 0011):** Steps whose `dependsOn` prerequisite is unmet stay visible, disabled, and annotated with why (for example, _"Name at least one Shift Type first"_ on Shift Patterns, or _"Catalogue a Product first"_ on Days of Supply).
- **Non-blocking navigation:** The Admin sidebar remains unlocked throughout so an experienced Coordinator can move freely between `/setup` and `/admin/*` at any time.

## Considered options

- **Tooltip or modal overlay tour on `/`:** Declined. Overlays work poorly on phones in sunlight, cannot enforce real data prerequisite order (e.g., Shift Types before Shift Patterns), and vanish without tracking what still blocks a live Shift.
- **Hard-blocking wizard locking out Admin screens until finished:** Declined. Setting up a barn often spans multiple sessions or starts with photographing whiteboards (`admin/whiteboard-read`), and a Coordinator should never be trapped out of `/admin/*`.
- **Pre-seeding dummy/demo records ("Sample Horse", "Demo Chore"):** Declined. Caballus keeps an append-only Audit log and treats retired or departed records as durable history; fake rows pollute real records and risk surviving into live Shifts. Instead, empty steps offer explicit one-tap starter templates (such as _Morning Chores_ / _Evening Feed_) that submit real user-confirmed records.
- **Separate persisted `setup_steps` completion table:** Declined because adding records via `bootstrap`, `/admin/*`, or Whiteboard Read would drift from a manually toggled checklist.

## What would make this wrong

- **Established live Organisations landing on `/setup` after an upgrade:** Redirecting `/` to `/setup` must stay strictly gated on `hasClosedShift === false && setup_dismissed_at === null` so deploying new setup steps or new Features never hijacks `/` for an active barn.
- **Setup-specific write endpoints bypassing Core/Feature validation or auditing:** Every mutation initiated from `/setup` must execute through the same domain service as `/admin/*`.
- **Disabled Features appearing in `/setup`:** Any Feature not enabled on `orgs` must contribute zero steps via `FeatureModule.setupSteps`.
- **Pre-inserting fake demo records into operational tables.**
- **Calling Organisation Setup "Orientation" or "Onboarding" in routes or copy,** colliding with `CONTEXT.md`'s definition of Worker Orientation.
