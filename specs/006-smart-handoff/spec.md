# 006-smart-handoff — SPEC.md

> **Constitution:** v0.3.0 | **Principles in scope:** XII (offline), XV (ward, one hand), XVI (deterministic tier 1 — no LLM in clinical path)
> **Rule:** Code that contradicts this spec is a bug.

---

## §0 Delivery Context (Principle XV)

| Dimension | Constraint |
|---|---|
| **Physical setting** | Ward-side shift change, standing, 1–2 minutes per patient |
| **Network** | HARD offline-first — generation/sharing never touches network |
| **Share target** | WhatsApp text share (existing flow), bold via `*asterisks*` |
| **Model tier** | Deterministic code only (Principle XVI tier 1). No cloud, no on-device LLM |

---

## §1 Problem (from the developer's own ward experience, 2026-10-18)

The current Handover Builder (`mobile/lib/summary.ts`) produces a flat vitals/labs/alerts
dump. Despite best effort at shift change, team members miss key treatment points because
the tool does not enforce any structure and does not know what "complete" looks like.

## §2 Harvest Summary (feature-harvesting, first run 2026-10-18)

**References studied:**

1. **I-PASS handoff protocol** (AHRQ TeamSTEPPS; I-PASS Institute; Starmer et al. NEJM 2014).
   Gold standard for physician signout — multicenter evidence of reduced medical errors
   (~23% preventable-adverse-event reduction with the Bundle). Structure per patient:
   - **I**llness severity — one word: stable / "watcher" / unstable
   - **P**atient summary — summary statement, events leading to admission, hospital course
     and ongoing assessment
   - **A**ction list — to-do items with timeline and ownership
   - **S**ituation awareness & contingency planning — "if–then" plans ("if SBP < 90 →
     call registrar + 500 ml crystalloid")
   - **S**ynthesis by receiver — receiver restates key actions, asks questions (closed loop)
2. **Handoff AI** (iOS, nurses) — interaction pattern worth copying: clinicians log data
   throughout the shift with almost no friction; at shift end, one tap generates a
   structured report from what was already logged; urgent findings are auto-highlighted;
   one-tap copy/share to any app. Voice notes and AI drafting are its differentiators but
   are OUT OF SCOPE here (voice = planned feature of this app; LLM = forbidden by tier).

**Legal note:** references used as published protocols and publicly documented app
behavior; no binary decompilation was needed or performed (targets are an iOS app we
cannot analyze and a public, freely published clinical protocol).

## §3 Functional Requirements

### FR-1: I-PASS structured handoff generator (deterministic)
- **FR-1.1** `mobile/lib/handoff.ts` — `generateHandoff(patientId, db, opts)` returning a
  typed `HandoffSection[]` AND a WhatsApp-format string. WhatsApp output shape:
  ```
  *Patient* — Bed X  | *Severity: WATCHER*
  *P — Summary:* AI:hospital course one-liner populated from diagnosis + last 24h alerts
  *A — Action list:* numbered, each with owner + due time (from new action_items table)
  *S — If–Then:* contingency lines (from new contingency_plans table; ≥1 required
        for watcher/unstable, auto-seeded from the active-alert engine)
  *Pending labs:* flagged unreviewed results with names/values
  *— Sent via Shift Buddy*
  ```
- **FR-1.2** Severity tagging: patients table gains `illness_severity` ∈
  {stable, watcher, unstable} defaulting to `stable`; setter appears in the patient
  review screen. Unstable/watcher ordering drives ward-level sorting.
- **FR-1.3** Auto-seeded contingency lines: reuse `is_critical.ts` thresholds — any
  patient whose latest vitals/labs tripped an alert gets the matching standard "if–then"
  line pre-filled from `clinical_config.ts` (editable before send; deletion allowed).

### FR-2: Completeness guard (the actual "we always miss something" fix)
- **FR-2.1** `validateHandoff(handoff)` → `{ complete: boolean; missing: string[] }`.
  A patient handoff is incomplete if ANY of: no severity tag, zero action items,
  watcher/unstable with zero contingency lines, or unreviewed critical lab not listed.
- **FR-2.2** Share button blocked (inline banner listing `missing`) until
  `complete === true` — user can explicitly override ("Send anyway") only after a
  confirmation prompt. Override CHAPTERS are recorded to `shadow_events`.
- **FR-2.3** Ward-level shift handoff: `generateWardHandoff(db)` aggregates ALL
  non-discharged patients sorted severity-first (unstable → watcher → stable), each in
  FR-1.1 format as a compact block, plus ward totals (X watching, Y unstable).

### FR-3: schema migration (v0.5 → 0.6, additive only)
- New tables `action_items(id, patient_id, task, owner, due_at, done, created_at)` and
  `contingency_plans(id, patient_id, if_condition, then_action, source ∈ {auto, manual},
  created_at)`.
- `ALTER TABLE patients ADD COLUMN illness_severity TEXT NOT NULL DEFAULT 'stable'`.
- Migration in `lib/db/migrate.ts` following the existing pattern; must be idempotent.

### FR-4: minimal UI (expo-router)
- **FR-4.1** `app/patients/[id]/handoff.tsx` replaces the raw-summary flow: shows the five
  I-PASS sections in editable order, inline `missing` checklist chip, share button
  (WhatsApp) enabled only per FR-2.2, synthesis step shown as a checklist reminder card
  ("Receiver repeats: what did you hear?") — the fifth S is a spoken practice prompt,
  not a form.
- **FR-4.2** `app/handoff/index.tsx` (ward handoff): generate button, patient blocks,
  per-patient completeness dot (green/amber/red), one share for the whole text.

## §4 Non-goals / Out of scope
- Voice input, OCR, ADMO notes, any LLM, any network call, cloud sync.
- Storing patient names in logs (existing PHI redaction pipeline must keep passing).
- Renaming or deleting existing flows — the old `generateSummary` stays exported for
  callers until this feature ships, then is superseded (deprecation in tasks).

## §5 Acceptance criteria
- [ ] `npm test` passes including new tests: `__tests__/handoff.test.ts` covering
      FR-1.1 output shape, FR-2.1 all four incompleteness cases, FR-2.3 severity sorting,
      FR-3 idempotent migration (run migrate twice, same schema).
- [ ] PHP-redaction/logging tests still pass (no patient names in log paths touched).
- [ ] Generated WhatsApp text renders bold correctly for the first 3 lines of each block.
- [ ] App still builds (`npx expo export` typecheck at minimum) and works fully offline.
- [ ] Old behavior (flat summary) remains reachable via deprecated path.

## §6 Risks
- R1: Extra fields slow down entry during a busy shift → mitigated: severity is one tap,
  action items optional-but-guarded, contingency lines auto-seeded.
- R2: Validation nagging trains users to overuse "Send anyway" → mitigated: override
  counter logged to shadow_events for review instead of hard blocking.
- R3: WhatsApp length limits for 20-patient ward lists → ward text uses compact severity
  blocks; over 15 patients it suggests sharing per-patient chunks.
