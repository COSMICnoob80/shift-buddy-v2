/**
 * 006-smart-handoff — FR-1..FR-3 acceptance tests.
 * Mirrors the existing __tests__ style: hand-rolled fake SQLiteDatabase.
 */

import { runMigrations } from '../lib/db/migrate';
import { SCHEMA_SQL } from '../lib/db/schema';
import {
  Handoff,
  HandoffActionItem,
  HandoffContingency,
  HandoffLab,
  SEVERITY_RANK,
  contingencyFromAlert,
  generateHandoff,
  generateWardHandoff,
  logHandoffOverride,
  validateHandoff,
} from '../lib/handoff';

/* ── fakes ───────────────────────────────────────────────────────────────── */

type Row = Record<string, unknown>;

interface FakeState {
  patients: Row[];
  alerts: Row[];
  actionItems: Row[];
  contingencies: Row[];
  labs: Row[];
  shadowEvents: Row[];
}

function makeDb(seed: Partial<FakeState> = {}) {
  const state: FakeState = {
    patients: seed.patients ?? [],
    alerts: seed.alerts ?? [],
    actionItems: seed.actionItems ?? [],
    contingencies: seed.contingencies ?? [],
    labs: seed.labs ?? [],
    shadowEvents: seed.shadowEvents ?? [],
  };

  const db = {
    getFirstAsync: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM patients')) {
        return state.patients.find((p) => p.id === params[0]) ?? null;
      }
      if (sql.includes('FROM contingency_plans')) {
        return (
          state.contingencies.find(
            (c) => c.patient_id === params[0] && c.if_condition === params[1],
          ) ?? null
        );
      }
      return null;
    }),
    getAllAsync: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('FROM patients')) {
        return state.patients.filter((p) => p.status !== 'discharged');
      }
      if (sql.includes('FROM alerts')) {
        return state.alerts.filter((a) => ((a.acknowledged as number) ?? 0) === 0);
      }
      if (sql.includes('FROM action_items')) {
        return state.actionItems.filter(
          (a) => a.patient_id === params[0] && (a.done as number) === 0,
        );
      }
      if (sql.includes('FROM contingency_plans')) {
        return state.contingencies.filter((c) => c.patient_id === params[0]);
      }
      if (sql.includes('FROM lab_results')) {
        return state.labs.filter((l) => l.patient_id === params[0]);
      }
      return [];
    }),
    runAsync: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT INTO contingency_plans')) {
        state.contingencies.push({
          id: params[0], patient_id: params[1], if_condition: params[2],
          then_action: params[3], source: params[4], created_at: params[5],
        });
      } else if (sql.includes('INSERT INTO action_items')) {
        state.actionItems.push({
          id: params[0], patient_id: params[1], task: params[2], owner: params[3],
          due_at: params[4], done: 0, created_at: params[5],
        });
      } else if (sql.includes('INSERT INTO shadow_events')) {
        state.shadowEvents.push({
          id: params[0], patient_id: params[1], event_type: params[2],
          agent_recommendation: params[3], ho_decision: params[4], recorded_at: params[5],
        });
      }
      return { changes: 1, lastInsertRowId: 0 };
    }),
  };

  return { db, state };
}

function action(id: string): HandoffActionItem {
  return { id, patientId: 'p1', task: 'Repeat ABG', owner: 'Dr Ali', dueAt: null, done: false };
}

function cont(id: string): HandoffContingency {
  return { id, patientId: 'p1', ifCondition: 'If SBP < 90', thenAction: 'call registrar', source: 'auto' };
}

function lab(testName: string, value: number): HandoffLab {
  return { testName, value, unit: 'mmol/L' };
}

/** Builds a Handoff object directly so validateHandoff can be probed in isolation. */
function mkHandoff(overrides: Partial<Handoff> = {}): Handoff {
  const base: Handoff = {
    patientId: 'p1',
    bedNumber: '5A',
    diagnosis: 'DKA',
    severity: 'stable',
    summaryLine: 'DKA — no new clinical events in last 24h',
    sections: [],
    actionItems: [],
    contingencyLines: [],
    unreviewedCriticalLabs: [],
    pendingLabs: [],
    unacknowledgedAlerts: [],
    whatsappText: '',
  };
  return { ...base, ...overrides };
}

/* ── FR-1.1 output shape ─────────────────────────────────────────────────── */

describe('FR-1.1 generateHandoff output shape', () => {
  const now = new Date().toISOString();

  function seededDb() {
    return makeDb({
      patients: [{
        id: 'p1', bed_number: '5A', diagnosis: 'DKA', current_medications: 'Insulin',
        illness_severity: 'watcher', status: 'active',
      }],
      alerts: [
        { parameter: 'systolic_bp', value: 85, message: 'SBP 85 mmHg critical', created_at: now, acknowledged: 0 },
        { parameter: 'K+', value: 6.4, message: 'K+ 6.4 mmol/L critical', created_at: now, acknowledged: 0 },
      ],
      actionItems: [{
        id: 'a1', patient_id: 'p1', task: 'Repeat ABG', owner: 'Dr Ali',
        due_at: '2026-10-19T18:00:00', done: 0, created_at: now,
      }],
      labs: [{ patient_id: 'p1', test_name: 'K+', value: 6.4, unit: 'mmol/L', is_critical: 1, recorded_at: now }],
    });
  }

  it('renders the five I-PASS sections in order', async () => {
    const { db } = seededDb();
    const h = await generateHandoff('p1', db as never);
    expect(h).not.toBeNull();
    expect(h!.severity).toBe('watcher');
    expect(h!.sections.map((s) => s.kind)).toEqual([
      'illness_severity', 'summary', 'action_list', 'contingency', 'pending_labs',
    ]);
  });

  it('bolds the first three lines of the WhatsApp block', async () => {
    const { db } = seededDb();
    const h = await generateHandoff('p1', db as never);
    const lines = h!.whatsappText.split('\n');
    expect(lines[0]).toBe('*Patient* — Bed 5A  |  *Severity: WATCHER*');
    expect(lines[1].startsWith('*P — Summary:*')).toBe(true);
    expect(lines[2].startsWith('*A — Action list:*')).toBe(true);
    for (const line of lines.slice(0, 3)) {
      expect(line).toMatch(/\*[^*]+\*/);
    }
  });

  it('includes action owner + due time, seeded if–then, pending labs and signature', async () => {
    const { db } = seededDb();
    const h = await generateHandoff('p1', db as never);
    const text = h!.whatsappText;
    expect(text).toContain('Repeat ABG');
    expect(text).toContain('Dr Ali');
    expect(text).toMatch(/due \d{2}:\d{2}/);
    expect(text).toContain('*S — If–Then:*');
    expect(text).toContain('If SBP < 90'); // seeded from clinical_config crit_low
    expect(text).toContain('*Pending labs:*');
    expect(text).toContain('K+ 6.4');
    expect(text).toContain('Sent via Shift Buddy');
  });

  it('returns null for an unknown patient', async () => {
    const { db } = makeDb();
    expect(await generateHandoff('missing', db as never)).toBeNull();
  });

  it('auto-seeds contingency lines idempotently', async () => {
    const { db, state } = seededDb();
    await generateHandoff('p1', db as never);
    const first = state.contingencies.length;
    expect(first).toBeGreaterThan(0);
    await generateHandoff('p1', db as never);
    expect(state.contingencies.length).toBe(first);
  });
});

/* ── FR-1.3 thresholds come from clinical_config, never literals ─────────── */

describe('FR-1.3 contingencyFromAlert sources thresholds from clinical_config', () => {
  it('SBP 85 → if SBP < 90 (crit_low)', () => {
    expect(contingencyFromAlert('systolic_bp', 85)).toEqual({
      ifCondition: 'If SBP < 90', thenAction: expect.any(String),
    });
  });

  it('HR 135 → if HR > 130 (crit_high)', () => {
    expect(contingencyFromAlert('heart_rate', 135)).toEqual({
      ifCondition: 'If HR > 130', thenAction: expect.any(String),
    });
  });

  it('K+ 6.4 → if K+ > 6 (lab critical_high)', () => {
    expect(contingencyFromAlert('K+', 6.4)).toEqual({
      ifCondition: 'If K+ > 6', thenAction: expect.any(String),
    });
  });

  it('normal values → null', () => {
    expect(contingencyFromAlert('heart_rate', 80)).toBeNull();
    expect(contingencyFromAlert('systolic_bp', 120)).toBeNull();
  });

  it('parameter without thresholds → null', () => {
    expect(contingencyFromAlert('gcs', 15)).toBeNull();
  });
});

/* ── FR-2.1 completeness guard: the four incompleteness cases ────────────── */

describe('FR-2.1 validateHandoff', () => {
  it('case 1 — no severity tag is incomplete', () => {
    const v = validateHandoff(mkHandoff({ severity: null, actionItems: [action('a1')], contingencyLines: [cont('c1')] }));
    expect(v.complete).toBe(false);
    expect(v.missing.join(' | ')).toMatch(/severity/i);
  });

  it('case 2 — zero action items is incomplete', () => {
    const v = validateHandoff(mkHandoff({ severity: 'stable', actionItems: [] }));
    expect(v.complete).toBe(false);
    expect(v.missing.join(' | ')).toMatch(/action item/i);
  });

  it('case 3 — watcher with no if–then plan is incomplete', () => {
    const v = validateHandoff(mkHandoff({ severity: 'watcher', actionItems: [action('a1')], contingencyLines: [] }));
    expect(v.complete).toBe(false);
    expect(v.missing.join(' | ')).toMatch(/contingency/i);
  });

  it('case 3b — unstable with no if–then plan is incomplete', () => {
    const v = validateHandoff(mkHandoff({ severity: 'unstable', actionItems: [action('a1')], contingencyLines: [] }));
    expect(v.missing.join(' | ')).toMatch(/contingency/i);
  });

  it('case 3c — stable is allowed zero contingency lines', () => {
    const v = validateHandoff(mkHandoff({ severity: 'stable', actionItems: [action('a1')] }));
    expect(v).toEqual({ complete: true, missing: [] });
  });

  it('case 4 — unreviewed critical lab not listed is incomplete', () => {
    const v = validateHandoff(mkHandoff({
      severity: 'stable', actionItems: [action('a1')],
      unreviewedCriticalLabs: [lab('K+', 6.4)], pendingLabs: [],
    }));
    expect(v.complete).toBe(false);
    expect(v.missing.join(' | ')).toContain('K+');
  });

  it('complete when every requirement is met', () => {
    const v = validateHandoff(mkHandoff({
      severity: 'watcher', actionItems: [action('a1')], contingencyLines: [cont('c1')],
      unreviewedCriticalLabs: [lab('K+', 6.4)], pendingLabs: [lab('K+', 6.4)],
    }));
    expect(v).toEqual({ complete: true, missing: [] });
  });
});

/* ── FR-2.2 override logging ─────────────────────────────────────────────── */

describe('FR-2.2 logHandoffOverride', () => {
  it('records the override to shadow_events', async () => {
    const { db, state } = makeDb();
    await logHandoffOverride(db as never, 'p1', ['No action items added']);
    expect(state.shadowEvents).toHaveLength(1);
    expect(state.shadowEvents[0].event_type).toBe('handoff_override');
    expect(state.shadowEvents[0].ho_decision).toBe('send_anyway');
    expect(state.shadowEvents[0].patient_id).toBe('p1');
  });
});

/* ── FR-2.3 ward handoff: severity-first sorting ─────────────────────────── */

describe('FR-2.3 generateWardHandoff', () => {
  it('sorts unstable → watcher → stable and excludes discharged patients', async () => {
    const { db } = makeDb({
      patients: [
        { id: 'p1', bed_number: '1', diagnosis: 'Stable pt', illness_severity: 'stable', status: 'active' },
        { id: 'p2', bed_number: '3', diagnosis: 'Unstable pt', illness_severity: 'unstable', status: 'active' },
        { id: 'p3', bed_number: '2', diagnosis: 'Watcher pt', illness_severity: 'watcher', status: 'active' },
        { id: 'p4', bed_number: '4', diagnosis: 'Gone', illness_severity: 'stable', status: 'discharged' },
      ],
    });

    const ward = await generateWardHandoff(db as never);

    expect(ward.patients.map((b) => b.patientId)).toEqual(['p2', 'p3', 'p1']);
    expect(ward.totals).toEqual({ unstable: 1, watcher: 1, stable: 1, total: 3 });
    expect(ward.text).toContain('3 patients');
    expect(ward.text).toContain('1 unstable');
    expect(ward.text).toContain('1 watching');
    expect(ward.patients.every((b) => b.dot === 'amber')).toBe(true);
    expect(ward.tooLong).toBe(false);
  });

  it('flags a too-long ward list for chunked sharing over 15 patients', async () => {
    const patients = Array.from({ length: 16 }, (_, i) => ({
      id: `p${i}`, bed_number: String(i + 1), diagnosis: 'Dx', illness_severity: 'stable', status: 'active',
    }));
    const { db } = makeDb({ patients });
    const ward = await generateWardHandoff(db as never);
    expect(ward.tooLong).toBe(true);
    expect(ward.totals.total).toBe(16);
  });

  it('severity ranks order unstable before watcher before stable', () => {
    expect(SEVERITY_RANK.unstable).toBeLessThan(SEVERITY_RANK.watcher);
    expect(SEVERITY_RANK.watcher).toBeLessThan(SEVERITY_RANK.stable);
  });
});

/* ── FR-3 additive, idempotent migration ────────────────────────────────── */

describe('FR-3 migration', () => {
  function migrationDb() {
    const executed: string[] = [];
    const tables = new Set<string>();
    const columns = new Set<string>();
    const db = {
      execAsync: jest.fn(async (sql: string) => {
        const col = /ALTER TABLE patients ADD COLUMN (\w+)/.exec(sql);
        if (col) {
          if (columns.has(col[1])) throw new Error(`duplicate column name: ${col[1]}`);
          columns.add(col[1]);
        }
        const tbl = /CREATE TABLE IF NOT EXISTS (\w+)/.exec(sql);
        if (tbl) tables.add(tbl[1]);
        executed.push(sql);
      }),
      getFirstAsync: jest.fn(async () => ({ cnt: 1 })),
      prepareAsync: jest.fn(),
    };
    return { db, executed, tables, columns };
  }

  it('declares the v0.6 tables additively', () => {
    expect(SCHEMA_SQL).toContain('CREATE TABLE IF NOT EXISTS action_items');
    expect(SCHEMA_SQL).toContain('CREATE TABLE IF NOT EXISTS contingency_plans');
    expect(SCHEMA_SQL).toMatch(/if_condition TEXT NOT NULL/);
    expect(SCHEMA_SQL).toMatch(/then_action TEXT NOT NULL/);
  });

  it('adds illness_severity NOT NULL DEFAULT stable', async () => {
    const { db, executed } = migrationDb();
    await runMigrations(db as never);
    expect(
      executed.some((s) => /ALTER TABLE patients ADD COLUMN illness_severity TEXT NOT NULL DEFAULT 'stable'/.test(s)),
    ).toBe(true);
  });

  it('is idempotent — run twice, unchanged schema, no throw', async () => {
    const { db, tables, columns } = migrationDb();
    await runMigrations(db as never);
    const firstTables = [...tables].sort();
    const firstColumns = [...columns].sort();

    await expect(runMigrations(db as never)).resolves.toBeUndefined();

    expect([...tables].sort()).toEqual(firstTables);
    expect([...columns].sort()).toEqual(firstColumns);
  });
});
