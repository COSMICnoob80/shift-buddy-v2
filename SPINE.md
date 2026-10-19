# SPINE — SHIFT-BUDDY V2

**Purpose:** single source of truth to resume work cold. Read this first in any new session.

- Updated: 2026-10-19
- Repo: local only (not pushed)
- Type: Clinical safety app for medical officers
- Stack: React Native / Expo, TypeScript, clinical guidelines (AKU CPGs)
- Status: **APK built, 3 weeks stale, domain-moat project**

---

## 📊 CURRENT STATE (2026-10-11)

### What's Working
- ✅ APK built: `shift-buddy-v0.5.0-alpha.1.apk` (112MB)
- ✅ Clinical safety docs: `CLINICAL_SAFETY.md`, `AKU Manual of CPGs 2025`
- ✅ API layer: `api/` directory
- ✅ AGENTS.md with project context
- ✅ 6.5G project with substantial code

### What's Stale
- ❌ Last commit: 3 weeks ago (2026-09-23)
- ❌ No recent activity
- ❌ Unknown if APK is installable/tested

### Why This Project Matters
- **Domain moat:** User is a medical officer — can validate clinical correctness no other dev can
- **Brainlab portfolio:** Counts toward "2-3 documented agentic-AI projects" requirement
- **German job track:** Strongest credential project (clinical + AI + mobile)
- **Unique positioning:** Clinical safety is a genuine need, not a clone

---

## 📋 NEXT STEPS

1. **Assess current state** — is the APK installable? Does it work?
2. **Identify what's broken or missing** — user said "a lot of things are broken"
3. **Prioritize fixes** — clinical accuracy > UI > features
4. **Decide:** Is this still a priority? If yes, schedule focused work sessions.
5. **If yes:** Set up studio team (like Rahnuma) and run a proper audit.

---

## 🔴 RED LINES

- **Clinical accuracy is paramount** — wrong medical info can harm patients
- **No credential branding** — user is an MBBS, not a specialist (unless verified)
- **AKU CPGs are the source of truth** — do not contradict established guidelines
- **User testing required** — medical apps need validation by medical professionals

---

## 🧭 CHECKPOINT — 006-smart-handoff (2026-10-19, branch `006-smart-handoff`, local only)

**Why:** at shift change the tool emitted a flat vitals/labs/alerts dump with no structure and
no notion of "complete" — the exact reason key treatment points were being missed.

### Delivered
- `mobile/lib/handoff.ts` — deterministic I-PASS generator (Principle XVI tier 1; no LLM, no
  network): `generateHandoff` (severity · P summary · numbered action list with owner + due ·
  seeded if–then lines · pending unreviewed labs · WhatsApp bold block), `validateHandoff`
  (the share gate + four incompleteness cases), `generateWardHandoff` (severity-sorted ward
  view with per-patient dot + totals), `logHandoffOverride` (shadow_events audit row).
- Auto-seeded if–then lines reuse the active-alert engine; **every threshold comes from
  `clinical_config.ts`** via `getVitalThresholds`/`getLabThresholds` + `is_critical.ts` — zero
  threshold literals (CLINICAL_SAFETY §5).
- FR-3 migration: `action_items`, `contingency_plans`, `patients.illness_severity TEXT NOT NULL
  DEFAULT 'stable'` — additive + idempotent.
- FR-4 screens: `app/patients/[id]/handoff.tsx` (five I-PASS sections, missing chips, gated share
  with confirm-gated "Send anyway", receiver-synthesis reminder card) and `app/handoff/index.tsx`
  (ward view, one share, >15-patient chunking hint). Patient-detail Share now opens the I-PASS
  screen; `generateSummary` stays exported as `@deprecated` (spec §5).

### Verified (facts, not intentions)
- `mobile/__tests__/handoff.test.ts` — 24 tests, all pass: FR-1.1 output shape + bold first 3
  lines, FR-1.3 config-sourced thresholds, FR-2.1 all four incompleteness cases, FR-2.2 override,
  FR-2.3 severity sorting/exclusion, FR-3 idempotent migration.
- Full mobile suite **121/121 pass** · `tsc --noEmit` **exit 0** · `expo lint` **exit 0**.
- App bundles offline: `npx expo export --platform android` **exit 0** (1039 modules → 3.35 MB
  Hermes bundle, 24 assets) — proves the new screens resolve and the JS path needs no network.
- Commits on `006-smart-handoff` (never pushed): T001 red tests → T002 migration → T003 generator
  → T004 screens → T005 deprecation → style tweak → FR-4.1 spinner fix → docs/SPINE/PHR.

### Deviation (documented + reasoned)
- FR-1.2 says `illness_severity ∈ {stable,watcher,unstable}`; the implementation additionally
  allows the empty-string "not tagged" sentinel so FR-2.1's *first* incompleteness case is
  reachable at all (the FR-3 column default backfills every row to `stable`). The column DDL
  itself is verbatim per FR-3.

### Open / deferred
- No v0.6 APK rebuilt; not yet field-tested on a real Android device.
- Deleting an auto-seeded if–then line persists only for that handoff session (it re-seeds on
  re-open while the alert is still unacknowledged).
- `Creatinine` alerts seed no if–then line (no threshold in `clinical_config.ts`).
- ADR still open: I-PASS adoption (raised in PHR 0001).
