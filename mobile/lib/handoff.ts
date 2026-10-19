/**
 * 006-smart-handoff — deterministic I-PASS handoff generator (Principle XVI tier 1).
 * Pure SQLite reads/writes + string building. No LLM, no network, ever.
 * Spec: specs/006-smart-handoff/spec.md (FR-1..FR-4).
 */

import { SQLiteDatabase } from 'expo-sqlite';
import { uuid } from './uuid';
import { isLabCritical } from './is_critical';
import { VitalThreshold, getLabThresholds, getVitalThresholds } from './clinical_config';

export type IllnessSeverity = 'stable' | 'watcher' | 'unstable';

/**
 * Persisted severity values are 'stable' | 'watcher' | 'unstable' (FR-1.2).
 * UNTAGGED_SEVERITY is the "not yet tagged at this handoff" sentinel: FR-3's
 * column default backfills pre-existing rows to 'stable' so the migration is
 * safe, but a patient whose severity was never consciously assigned must still
 * trip FR-2.1's "no severity tag" guard rather than silently count as stable.
 */
export const UNTAGGED_SEVERITY = '';

export type HandoffSectionKind =
  | 'illness_severity'
  | 'summary'
  | 'action_list'
  | 'contingency'
  | 'pending_labs';

export interface HandoffSection {
  kind: HandoffSectionKind;
  title: string;
  lines: string[];
}

export interface HandoffActionItem {
  id: string;
  patientId: string;
  task: string;
  owner: string | null;
  dueAt: string | null;
  done: boolean;
}

export interface HandoffContingency {
  id: string;
  patientId: string;
  ifCondition: string;
  thenAction: string;
  source: 'auto' | 'manual';
}

export interface HandoffLab {
  testName: string;
  value: number;
  unit: string;
}

export interface Handoff {
  patientId: string;
  bedNumber: string;
  diagnosis: string;
  severity: IllnessSeverity | null;
  summaryLine: string;
  sections: HandoffSection[];
  actionItems: HandoffActionItem[];
  contingencyLines: HandoffContingency[];
  /** Flagged critical labs whose alert is still unacknowledged (the review backlog). */
  unreviewedCriticalLabs: HandoffLab[];
  /** Subset of unreviewedCriticalLabs currently listed in the pending-labs section. */
  pendingLabs: HandoffLab[];
  unacknowledgedAlerts: string[];
  whatsappText: string;
}

export interface HandoffValidation {
  complete: boolean;
  missing: string[];
}

export interface WardHandoffPatientBlock {
  patientId: string;
  bedNumber: string;
  diagnosis: string;
  severity: IllnessSeverity | null;
  complete: boolean;
  missing: string[];
  /** green | amber | red for the ward screen's completeness dot */
  dot: 'green' | 'amber' | 'red';
}

export interface WardHandoff {
  text: string;
  patients: WardHandoffPatientBlock[];
  totals: { unstable: number; watcher: number; stable: number; total: number };
  /** R3 mitigation: over 15 patients, suggest sharing per-patient chunks. */
  tooLong: boolean;
}

export const SEVERITY_RANK: Record<IllnessSeverity, number> = {
  unstable: 0,
  watcher: 1,
  stable: 2,
};

const SEVERITY_CAPS: Record<IllnessSeverity, string> = {
  stable: 'STABLE',
  watcher: 'WATCHER',
  unstable: 'UNSTABLE',
};

/** WhatsApp signature line (spec FR-1.1). */
const SIGNATURE = '*— Sent via Shift Buddy*';

/** Ward lists over this many patients should be shared in per-patient chunks (R3). */
const WARD_CHUNK_THRESHOLD = 15;

export function severityLabel(severity: IllnessSeverity | null): string {
  return severity ? SEVERITY_CAPS[severity] : 'NOT TAGGED';
}

/* ── FR-1.2: severity tagging ────────────────────────────────────────────── */

export function parseSeverity(raw: string | null | undefined): IllnessSeverity | null {
  switch (raw) {
    case 'stable':
    case 'watcher':
    case 'unstable':
      return raw;
    default:
      return null;
  }
}

/** Sets (or clears) the patient's illness severity tag. `null` clears it. */
export async function setIllnessSeverity(
  db: SQLiteDatabase,
  patientId: string,
  severity: IllnessSeverity | null,
): Promise<void> {
  await db.runAsync(
    'UPDATE patients SET illness_severity = ?, updated_at = ? WHERE id = ?',
    [severity ?? UNTAGGED_SEVERITY, new Date().toISOString(), patientId],
  );
}

/* ── FR-3: action items + contingency plans (write helpers) ──────────────── */

export async function addActionItem(
  db: SQLiteDatabase,
  patientId: string,
  task: string,
  owner: string | null,
  dueAt: string | null,
): Promise<string> {
  const id = uuid();
  await db.runAsync(
    'INSERT INTO action_items (id, patient_id, task, owner, due_at, done, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
    [id, patientId, task, owner, dueAt, new Date().toISOString()],
  );
  return id;
}

export async function deleteActionItem(db: SQLiteDatabase, id: string): Promise<void> {
  await db.runAsync('DELETE FROM action_items WHERE id = ?', [id]);
}

export async function addContingency(
  db: SQLiteDatabase,
  patientId: string,
  ifCondition: string,
  thenAction: string,
  source: 'auto' | 'manual' = 'manual',
): Promise<string> {
  const id = uuid();
  await db.runAsync(
    'INSERT INTO contingency_plans (id, patient_id, if_condition, then_action, source, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, patientId, ifCondition, thenAction, source, new Date().toISOString()],
  );
  return id;
}

export async function deleteContingency(db: SQLiteDatabase, id: string): Promise<void> {
  await db.runAsync('DELETE FROM contingency_plans WHERE id = ?', [id]);
}

/* ── FR-1.3: auto-seeded if–then lines ───────────────────────────────────── */

export interface ContingencySeed {
  ifCondition: string;
  thenAction: string;
}

/** Display labels for vital parameters (an alert's `parameter` is the DB column). */
const VITAL_LABELS: Record<string, string> = {
  heart_rate: 'HR',
  systolic_bp: 'SBP',
  diastolic_bp: 'DBP',
  temperature: 'Temp',
  spo2: 'SpO2',
  respiratory_rate: 'RR',
  blood_sugar: 'sugar',
};

/** Standard ward action per vital parameter and direction. */
const VITAL_ACTIONS: Record<string, { low: string; high: string }> = {
  heart_rate: { low: '12-lead ECG, treat the cause, escalate to registrar if symptomatic', high: 'ECG + electrolytes, treat the underlying cause' },
  systolic_bp: { low: '500 ml crystalloid bolus + call registrar', high: 'recheck BP, inform senior, review antihypertensives' },
  diastolic_bp: { low: 'recheck BP, assess for shock', high: 'assess for hypertensive emergency, inform senior' },
  temperature: { low: 'warm the patient, sepsis screen, recheck', high: 'sepsis screen: cultures + urgent labs before next round' },
  spo2: { low: 'start oxygen, reassess breathing, call registrar', high: 'recheck probe + work of breathing' },
  respiratory_rate: { low: 'watch for sedation/opioid effect, recheck hourly', high: 'oxygen + ABG, escalate to registrar' },
  blood_sugar: { low: 'treat hypoglycaemia (IV/oral glucose), recheck in 15 min', high: 'insulin correctives + hourly sugar chart' },
};

interface ThresholdCrossing {
  op: '<' | '>';
  threshold: number;
}

/**
 * Picks the threshold tier a vital value actually crossed, using the
 * clinical_config thresholds only (CLINICAL_SAFETY §5 — no threshold literals).
 */
function vitalCrossing(thresholds: VitalThreshold, value: number): ThresholdCrossing | null {
  if (thresholds.critLow !== null && value < thresholds.critLow) {
    return { op: '<', threshold: thresholds.critLow };
  }
  if (thresholds.critHigh !== null && value > thresholds.critHigh) {
    return { op: '>', threshold: thresholds.critHigh };
  }
  if (thresholds.warnLow !== null && value < thresholds.warnLow) {
    return { op: '<', threshold: thresholds.warnLow };
  }
  if (thresholds.warnHigh !== null && value > thresholds.warnHigh) {
    return { op: '>', threshold: thresholds.warnHigh };
  }
  return null;
}

/**
 * Maps an alerted parameter/value to the standard if–then line. Thresholds come
 * from clinical_config.ts (via is_critical.ts), never from inline literals.
 * Pure function; returns null when the parameter has no standard line.
 */
export function contingencyFromAlert(parameter: string, value: number): ContingencySeed | null {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return null;

  const vitalThresholds = getVitalThresholds(parameter);
  if (vitalThresholds) {
    const crossing = vitalCrossing(vitalThresholds, numeric);
    const actions = VITAL_ACTIONS[parameter];
    if (!crossing || !actions) return null;
    const label = VITAL_LABELS[parameter] ?? parameter;
    return {
      ifCondition: `If ${label} ${crossing.op} ${crossing.threshold}`,
      thenAction: crossing.op === '<' ? actions.low : actions.high,
    };
  }

  const intervention = isLabCritical(parameter, numeric);
  if (!intervention) return null;

  const lab = getLabThresholds(parameter);
  if (lab && (lab.criticalLow !== null || lab.criticalHigh !== null)) {
    const isLow = lab.criticalLow !== null && numeric < lab.criticalLow;
    const threshold = isLow ? lab.criticalLow! : lab.criticalHigh!;
    return {
      ifCondition: `If ${parameter} ${isLow ? '<' : '>'} ${threshold}`,
      thenAction: intervention.instruction,
    };
  }

  // Special-cased labs in is_critical.ts without a config tier (e.g. 'Hb').
  return {
    ifCondition: `If ${parameter} remains critical (last ${numeric})`,
    thenAction: intervention.instruction,
  };
}

/**
 * FR-1.3 — seeds standard if–then lines for every unacknowledged alert with a
 * matching line. Idempotent: a line is skipped when the same if_condition
 * already exists for the patient. Returns the number of lines inserted.
 */
export async function seedContingencyLines(
  db: SQLiteDatabase,
  patientId: string,
): Promise<number> {
  const alerts = await db.getAllAsync<{ parameter: string; value: number }>(
    'SELECT parameter, value FROM alerts WHERE patient_id = ? AND acknowledged = 0',
    [patientId],
  );

  let inserted = 0;
  for (const alert of alerts) {
    const seed = contingencyFromAlert(alert.parameter, Number(alert.value));
    if (!seed) continue;
    const existing = await db.getFirstAsync<{ id: string }>(
      'SELECT id FROM contingency_plans WHERE patient_id = ? AND if_condition = ?',
      [patientId, seed.ifCondition],
    );
    if (existing) continue;
    await addContingency(db, patientId, seed.ifCondition, seed.thenAction, 'auto');
    inserted += 1;
  }
  return inserted;
}

/* ── FR-1.1: WhatsApp text formatting (pure) ─────────────────────────────── */

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Renders a stored due-at timestamp as a ward-friendly local HH:MM. */
function formatDue(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function actionItemLine(item: HandoffActionItem, index: number): string {
  const owner = item.owner ? ` — ${item.owner}` : '';
  const due = formatDue(item.dueAt);
  return `${index + 1}. ${item.task}${owner}${due ? `, due ${due}` : ''}`;
}

function contingencyLine(plan: HandoffContingency): string {
  return `${plan.ifCondition} → ${plan.thenAction}`;
}

function labLine(lab: HandoffLab): string {
  return `${lab.testName} ${lab.value}${lab.unit ? ` ${lab.unit}` : ''}`;
}

/** FR-1.1 P line: diagnosis + current meds + clinical events in the last 24h. */
function summarizeHospitalCourse(
  diagnosis: string,
  medications: string | null,
  alerts: { message: string; created_at: string }[],
): string {
  const parts = [diagnosis];
  if (medications) parts.push(`on ${medications}`);

  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  const recent = alerts.filter((alert) => {
    const t = Date.parse(alert.created_at);
    return Number.isFinite(t) && t >= dayAgo;
  });
  parts.push(
    recent.length > 0
      ? `24h: ${recent.map((alert) => alert.message).join('; ')}`
      : 'no new clinical events in last 24h',
  );
  return parts.join(' — ');
}

export function activeActionItems(handoff: Handoff): HandoffActionItem[] {
  return handoff.actionItems.filter((item) => !item.done);
}

/**
 * Builds the WhatsApp-format text from a Handoff (possibly after UI edits).
 * Pure: no DB access, so the UI can rebuild the text on every edit.
 */
export function buildWhatsappText(handoff: Handoff): string {
  const actionLines = activeActionItems(handoff).map(actionItemLine);
  const contingencyLines = handoff.contingencyLines.map(contingencyLine);
  const labLines = handoff.pendingLabs.map(labLine);

  return [
    `*Patient* — Bed ${handoff.bedNumber}  | *Severity: ${severityLabel(handoff.severity)}*`,
    `*P — Summary:* ${handoff.summaryLine || '—'}`,
    `*A — Action list:* ${actionLines.length > 0 ? actionLines.join('\n') : '(none recorded)'}`,
    `*S — If–Then:* ${contingencyLines.length > 0 ? contingencyLines.join('\n') : '(none recorded — add an if–then plan)'}`,
    `*Pending labs:* ${labLines.length > 0 ? labLines.join('\n') : '(none flagged)'}`,
    SIGNATURE,
  ].join('\n');
}

function buildSections(handoff: Handoff): HandoffSection[] {
  return [
    { kind: 'illness_severity', title: 'I — Illness severity', lines: [severityLabel(handoff.severity)] },
    { kind: 'summary', title: 'P — Patient summary', lines: handoff.summaryLine ? [handoff.summaryLine] : [] },
    { kind: 'action_list', title: 'A — Action list', lines: activeActionItems(handoff).map(actionItemLine) },
    { kind: 'contingency', title: 'S — Situation awareness & contingency', lines: handoff.contingencyLines.map(contingencyLine) },
    { kind: 'pending_labs', title: 'Pending labs — flagged, unreviewed', lines: handoff.pendingLabs.map(labLine) },
  ];
}

/* ── FR-1.1: generator ───────────────────────────────────────────────────── */

interface PatientRow {
  id: string;
  bed_number: string;
  diagnosis: string;
  current_medications: string | null;
  illness_severity: string | null;
}

interface AlertRow {
  message: string;
  parameter: string;
  value: number;
  created_at: string;
}

interface LabRow {
  test_name: string;
  value: number;
  unit: string;
  is_critical: number;
  recorded_at: string;
}

interface ActionItemRow {
  id: string;
  patient_id: string;
  task: string;
  owner: string | null;
  due_at: string | null;
  done: number;
  created_at: string;
}

interface ContingencyRow {
  id: string;
  patient_id: string;
  if_condition: string;
  then_action: string;
  source: 'auto' | 'manual';
  created_at: string;
}

/**
 * FR-1.1 — generates the I-PASS handoff. Auto-seeds contingency lines from the
 * active-alert engine unless opts.autoSeed === false. Returns null when the
 * patient does not exist.
 */
export async function generateHandoff(
  patientId: string,
  db: SQLiteDatabase,
  opts: { autoSeed?: boolean } = {},
): Promise<Handoff | null> {
  const patient = await db.getFirstAsync<PatientRow>(
    'SELECT id, bed_number, diagnosis, current_medications, illness_severity FROM patients WHERE id = ?',
    [patientId],
  );
  if (!patient) return null;

  const alerts = await db.getAllAsync<AlertRow>(
    'SELECT message, parameter, value, created_at FROM alerts WHERE patient_id = ? AND acknowledged = 0 ORDER BY created_at DESC',
    [patientId],
  );

  if (opts.autoSeed !== false) {
    await seedContingencyLines(db, patientId);
  }

  const actionRows = await db.getAllAsync<ActionItemRow>(
    'SELECT id, patient_id, task, owner, due_at, done, created_at FROM action_items WHERE patient_id = ? AND done = 0 ORDER BY created_at ASC',
    [patientId],
  );
  const actionItems: HandoffActionItem[] = actionRows.map((row) => ({
    id: row.id,
    patientId: row.patient_id,
    task: row.task,
    owner: row.owner,
    dueAt: row.due_at,
    done: row.done === 1,
  }));

  const contingencyRows = await db.getAllAsync<ContingencyRow>(
    'SELECT id, patient_id, if_condition, then_action, source, created_at FROM contingency_plans WHERE patient_id = ? ORDER BY created_at ASC',
    [patientId],
  );
  const contingencyLines: HandoffContingency[] = contingencyRows.map((row) => ({
    id: row.id,
    patientId: row.patient_id,
    ifCondition: row.if_condition,
    thenAction: row.then_action,
    source: row.source,
  }));

  // Latest result per test (most recent wins).
  const latestLabs = new Map<string, LabRow>();
  const allLabs = await db.getAllAsync<LabRow>(
    'SELECT test_name, value, unit, is_critical, recorded_at FROM lab_results WHERE patient_id = ? ORDER BY recorded_at DESC',
    [patientId],
  );
  for (const lab of allLabs) {
    if (!latestLabs.has(lab.test_name)) latestLabs.set(lab.test_name, lab);
  }

  // A critical lab counts as unreviewed while its alert is still unacknowledged.
  const unacknowledgedParameters = new Set(alerts.map((alert) => alert.parameter));
  const unreviewedCriticalLabs: HandoffLab[] = [];
  for (const lab of latestLabs.values()) {
    const trippedThreshold =
      lab.is_critical === 1 || isLabCritical(lab.test_name, lab.value) !== null;
    if (trippedThreshold && unacknowledgedParameters.has(lab.test_name)) {
      unreviewedCriticalLabs.push({ testName: lab.test_name, value: lab.value, unit: lab.unit });
    }
  }

  const handoff: Handoff = {
    patientId: patient.id,
    bedNumber: patient.bed_number,
    diagnosis: patient.diagnosis,
    severity: parseSeverity(patient.illness_severity),
    summaryLine: summarizeHospitalCourse(patient.diagnosis, patient.current_medications, alerts),
    sections: [],
    actionItems,
    contingencyLines,
    unreviewedCriticalLabs,
    pendingLabs: [...unreviewedCriticalLabs],
    unacknowledgedAlerts: alerts.map((alert) => alert.message),
    whatsappText: '',
  };

  handoff.sections = buildSections(handoff);
  handoff.whatsappText = buildWhatsappText(handoff);
  return handoff;
}

/* ── FR-2.1: completeness guard ──────────────────────────────────────────── */

/**
 * FR-2.1 — a handoff is incomplete when any of: no severity tag, zero action
 * items, watcher/unstable with zero contingency lines, or an unreviewed
 * critical lab that is not listed in the pending-labs section.
 */
export function validateHandoff(handoff: Handoff): HandoffValidation {
  const missing: string[] = [];

  if (!handoff.severity) {
    missing.push('Illness severity is not tagged');
  }

  if (activeActionItems(handoff).length === 0) {
    missing.push('No action items added');
  }

  if (
    (handoff.severity === 'watcher' || handoff.severity === 'unstable') &&
    handoff.contingencyLines.length === 0
  ) {
    missing.push(`${SEVERITY_CAPS[handoff.severity]} patient has no contingency (if–then) plan`);
  }

  const unlisted = handoff.unreviewedCriticalLabs.filter(
    (lab) => !handoff.pendingLabs.some((pending) => pending.testName === lab.testName),
  );
  if (unlisted.length > 0) {
    missing.push(`Unreviewed critical labs not listed: ${unlisted.map((l) => l.testName).join(', ')}`);
  }

  return { complete: missing.length === 0, missing };
}

/* ── FR-2.2: override audit trail ────────────────────────────────────────── */

/**
 * FR-2.2 — records an explicit "Send anyway" override of the completeness
 * guard to shadow_events (Principle XIII). Stores only the guard's own messages
 * (no PHI) plus the de-identified patient id.
 */
export async function logHandoffOverride(
  db: SQLiteDatabase,
  patientId: string | null,
  missing: string[],
): Promise<void> {
  await db.runAsync(
    'INSERT INTO shadow_events (id, patient_id, event_type, agent_recommendation, ho_decision, recorded_at) VALUES (?, ?, ?, ?, ?, ?)',
    [
      uuid(),
      patientId,
      'handoff_override',
      JSON.stringify({ missing }),
      'send_anyway',
      new Date().toISOString(),
    ],
  );
}

/* ── FR-2.3: ward-level handoff ──────────────────────────────────────────── */

interface WardPatientRow {
  id: string;
  bed_number: string;
  diagnosis: string;
  illness_severity: string | null;
}

function completenessDot(validation: HandoffValidation): 'green' | 'amber' | 'red' {
  if (validation.complete) return 'green';
  const hasCriticalGap = validation.missing.some((message) =>
    message.startsWith('Unreviewed critical labs not listed'),
  );
  return hasCriticalGap ? 'red' : 'amber';
}

export function severitySortKey(severity: IllnessSeverity | null): number {
  return severity ? SEVERITY_RANK[severity] : SEVERITY_RANK.stable;
}

/** Compact version of the FR-1.1 block for the ward message (no per-patient signature). */
function buildWardBlock(handoff: Handoff): string {
  const actionLines = activeActionItems(handoff).map(actionItemLine);
  const contingencyLines = handoff.contingencyLines.map(contingencyLine);
  const labLines = handoff.pendingLabs.map(labLine);

  return [
    `*Patient* — Bed ${handoff.bedNumber}  | *Severity: ${severityLabel(handoff.severity)}*`,
    `*P — Summary:* ${handoff.summaryLine || '—'}`,
    `*A — Action list:* ${actionLines.length > 0 ? actionLines.join('\n') : '(none recorded)'}`,
    `*S — If–Then:* ${contingencyLines.length > 0 ? contingencyLines.join('\n') : '(none recorded — add an if–then plan)'}`,
    `*Pending labs:* ${labLines.length > 0 ? labLines.join('\n') : '(none flagged)'}`,
  ].join('\n');
}

/**
 * FR-2.3 — aggregates every non-discharged patient into one severity-first
 * (unstable → watcher → stable) ward text, with per-patient completeness dots
 * and ward totals.
 */
export async function generateWardHandoff(db: SQLiteDatabase): Promise<WardHandoff> {
  const rows = await db.getAllAsync<WardPatientRow>(
    "SELECT id, bed_number, diagnosis, illness_severity FROM patients WHERE status != 'discharged'",
  );

  const sorted = [...rows].sort((a, b) => {
    const bySeverity =
      severitySortKey(parseSeverity(a.illness_severity)) -
      severitySortKey(parseSeverity(b.illness_severity));
    return bySeverity !== 0 ? bySeverity : a.bed_number.localeCompare(b.bed_number);
  });

  const patients: WardHandoffPatientBlock[] = [];
  const blocks: string[] = [];

  for (const row of sorted) {
    const handoff = await generateHandoff(row.id, db, { autoSeed: true });
    if (!handoff) continue;

    const validation = validateHandoff(handoff);
    patients.push({
      patientId: row.id,
      bedNumber: row.bed_number,
      diagnosis: row.diagnosis,
      severity: handoff.severity,
      complete: validation.complete,
      missing: validation.missing,
      dot: completenessDot(validation),
    });
    blocks.push(buildWardBlock(handoff));
  }

  const totals = {
    unstable: patients.filter((p) => p.severity === 'unstable').length,
    watcher: patients.filter((p) => p.severity === 'watcher').length,
    stable: patients.filter((p) => p.severity === 'stable').length,
    total: patients.length,
  };

  const header = `*Ward handoff — ${totals.total} patients* (${totals.unstable} unstable, ${totals.watcher} watching)`;
  const body = blocks.length > 0 ? blocks.join('\n\n') : 'No active patients.';
  const text = [header, '', body, SIGNATURE].join('\n');

  return { text, patients, totals, tooLong: patients.length > WARD_CHUNK_THRESHOLD };
}
