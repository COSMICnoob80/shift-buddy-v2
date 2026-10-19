---
id: 0001
title: Feature harvest I-PASS smart handoff spec
stage: spec
date: 2026-10-19
surface: agent
model: z-ai/glm-5.3-flash
feature: 006-smart-handoff
branch: 005-mobile-offline-pivot (006-smart-handoff branch created by soldier)
user: cosmicnoob
command: chat (Hermes desktop, voice-dictated)
labels: [handover, I-PASS, feature-harvesting, patient-safety]
links:
  spec: specs/006-smart-handoff/spec.md
  ticket: null
  adr: TBD (I-PASS adoption — suggestion raised)
  pr: null
files:
  - specs/006-smart-handoff/spec.md
  - history/prompts/006-smart-handoff/0001-feature-harvest-i-pass-smart-handoff-spec.spec.prompt.md
tests:
  - (pending) mobile/__tests__/handoff.test.ts — soldier-dispatched in background
---

## Prompt

"Yeah, sure go ahead and try to build the smart shifts up in shift body we do I'm working as a medical officer right now And we face a lot of problems despite trying our best whenever we give over to the check during the changing of shifts about the patient Still we miss out key points regarding the patient treatment despite giving in all of our best and it really blacks all of us who are working in" (voice-dictated; intent: build smart shift handoff in shift-buddy-v2 to stop missed key points at shift change)

## Response snapshot

Confirmed repo pain: `mobile/lib/summary.ts` is a stub producing a flat vitals/labs/alerts WhatsApp dump — no illness severity, no action list, no contingency, no synthesis, no completeness check. Applied the new standing feature-harvesting policy (first live run): studied I-PASS (AHRQ TeamSTEPPS gold standard; Starmer NEJM 2014 evidence) and Handoff AI (nurse app interaction pattern: log-during-shift → one-tap structured generate → urgent flags → one-tap share). Wrote specs/006-smart-handoff/spec.md: FR-1 deterministic I-PASS generator auto-populated from SQLite state, FR-2 completeness guard (share blocked until severity + action items + contingency for watcher/unstable + pending labs present; logged override), FR-3 additive migration (action_items, contingency_plans, patients.illness_severity), FR-4 minimal expo-router UI (per-patient + ward-level handoff). No REA decompilation needed — references are a published protocol and public app behavior. Soldier dispatched via delegate_task (deleg_6efdf7f1) for implementation + tests on branch 006-smart-handoff.

## Outcome

- ✅ Impact: New feature spec fulfilling the user's core clinical pain; first exercise of feature-harvesting policy end-to-end
- 🧪 Tests: pending soldier delivery (handoff.test.ts covering FR-1.1, FR-2.1 four cases, FR-2.3 sorting, FR-3 idempotent migration)
- 📁 Files: specs/006-smart-handoff/spec.md (new), this PHR
- 🔁 Next prompts: verify soldier diff + tests; ADR decision on I-PASS adoption; real-device trial with user's ward data (synthetic)
- 🧠 Reflection: Harvest-noted that the biggest product win is UX frictionlessness (data flows from what's already logged), not new inputs

## Evaluation notes (flywheel)

- Failure modes observed: REA not usable on iOS-only reference app (Handoff AI) — flagged honestly, used public documentation instead
- Graders run and results (PASS/FAIL): pending — soldier output will be verified by parent against §5 acceptance criteria
- Prompt variant (if applicable): voice-dictated speech→text, intent reconstructed and confirmed before dispatch
- Next experiment (smallest change to try): after ship, measure "Send anyway" override rate from shadow_events as the miss-point proxy
