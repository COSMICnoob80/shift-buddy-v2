import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SQLiteDatabase } from 'expo-sqlite';
import { getDb } from '../../../lib/db';
import { shareViaWhatsapp } from '../../../lib/share';
import {
  Handoff,
  IllnessSeverity,
  addActionItem,
  addContingency,
  buildWhatsappText,
  deleteActionItem,
  deleteContingency,
  generateHandoff,
  logHandoffOverride,
  setIllnessSeverity,
  validateHandoff,
} from '../../../lib/handoff';
import { Colors, useTheme } from '../../../theme/ThemeProvider';

type ThemeColors = typeof Colors.light;

const SEVERITIES: IllnessSeverity[] = ['stable', 'watcher', 'unstable'];

/** Parses a "HH:MM" clock entry into today's ISO timestamp (or null). */
function dueFromClock(clock: string): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(clock.trim());
  if (!match) return null;
  const due = new Date();
  due.setHours(Number(match[1]), Number(match[2]), 0, 0);
  return due.toISOString();
}

export default function HandoffScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [db, setDb] = useState<SQLiteDatabase | null>(null);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [loading, setLoading] = useState(true);
  const [receiverRepeated, setReceiverRepeated] = useState(false);
  const [taskDraft, setTaskDraft] = useState({ task: '', owner: '', due: '' });
  const [planDraft, setPlanDraft] = useState({ ifCondition: '', thenAction: '' });
  const { colors } = useTheme();

  const styles = useMemo(() => createStyles(colors), [colors]);

  const load = useCallback(
    async (database: SQLiteDatabase, patientId: string, autoSeed: boolean) => {
      setHandoff(await generateHandoff(patientId, database, { autoSeed }));
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    getDb().then(async (database) => {
      if (cancelled) return;
      setDb(database);
      await load(database, id, true);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [id, load]);

  // Refresh without re-seeding so a line the HO deleted stays deleted.
  const refresh = useCallback(async () => {
    if (!db) return;
    await load(db, id, false);
  }, [db, id, load]);

  const validation = useMemo(
    () => (handoff ? validateHandoff(handoff) : { complete: false, missing: [] }),
    [handoff],
  );
  const text = useMemo(() => (handoff ? buildWhatsappText(handoff) : ''), [handoff]);

  async function chooseSeverity(severity: IllnessSeverity | null) {
    if (!db || !handoff) return;
    await setIllnessSeverity(db, id, severity);
    setHandoff({ ...handoff, severity });
  }

  function editSummary(value: string) {
    if (!handoff) return;
    setHandoff({ ...handoff, summaryLine: value });
  }

  function togglePendingLab(testName: string) {
    if (!handoff) return;
    const listed = handoff.pendingLabs.some((lab) => lab.testName === testName);
    const pendingLabs = listed
      ? handoff.pendingLabs.filter((lab) => lab.testName !== testName)
      : [...handoff.pendingLabs, ...handoff.unreviewedCriticalLabs.filter((lab) => lab.testName === testName)];
    setHandoff({ ...handoff, pendingLabs });
  }

  async function submitTask() {
    if (!db || !handoff) return;
    const task = taskDraft.task.trim();
    if (!task) return;
    await addActionItem(db, id, task, taskDraft.owner.trim() || null, dueFromClock(taskDraft.due));
    setTaskDraft({ task: '', owner: '', due: '' });
    await refresh();
  }

  async function removeTask(itemId: string) {
    if (!db) return;
    await deleteActionItem(db, itemId);
    await refresh();
  }

  async function submitPlan() {
    if (!db || !handoff) return;
    const ifCondition = planDraft.ifCondition.trim();
    const thenAction = planDraft.thenAction.trim();
    if (!ifCondition || !thenAction) return;
    await addContingency(db, id, ifCondition, thenAction, 'manual');
    setPlanDraft({ ifCondition: '', thenAction: '' });
    await refresh();
  }

  async function removePlan(planId: string) {
    if (!db) return;
    await deleteContingency(db, planId);
    await refresh();
  }

  function confirmSendAnyway() {
    Alert.alert(
      'Handoff incomplete',
      `Missing: ${validation.missing.join('; ')}.\n\nSend anyway? This override is recorded.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Send anyway',
          style: 'destructive',
          onPress: async () => {
            if (db) await logHandoffOverride(db, id, validation.missing);
            await shareViaWhatsapp(text);
          },
        },
      ],
    );
  }

  if (loading) {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  if (!handoff) {
    return (
      <View style={[styles.container, styles.center]}>
        <Text style={{ color: colors.textSecondary }}>Patient not found.</Text>
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={[styles.heading, { color: colors.text }]}>
        I-PASS handoff — Bed {handoff.bedNumber}
      </Text>
      <Text style={[styles.subheading, { color: colors.textSecondary }]}>{handoff.diagnosis}</Text>

      {validation.complete ? (
        <View style={[styles.chipRow]}>
          <Text style={[styles.chip, styles.chipOk]}>Complete — ready to send</Text>
        </View>
      ) : (
        <View style={styles.chipRow}>
          {validation.missing.map((item) => (
            <Text key={item} style={[styles.chip, styles.chipMissing]}>
              {item}
            </Text>
          ))}
        </View>
      )}

      <Text style={[styles.sectionTitle, { color: colors.text }]}>I — Illness severity</Text>
      <View style={styles.severityRow}>
        {[...SEVERITIES, null].map((severity) => {
          const active = handoff.severity === severity;
          return (
            <Pressable
              key={severity ?? 'untagged'}
              style={[
                styles.severityBtn,
                { borderColor: colors.border },
                active && { backgroundColor: colors.primary, borderColor: colors.primary },
              ]}
              onPress={() => chooseSeverity(severity)}
            >
              <Text style={[styles.severityText, { color: active ? colors.background : colors.text }]}>
                {severity ? severity.toUpperCase() : 'NOT TAGGED'}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={[styles.sectionTitle, { color: colors.text }]}>P — Patient summary</Text>
      <TextInput
        style={[styles.input, styles.multiline, { backgroundColor: colors.inputBackground, color: colors.text, borderColor: colors.inputBorder }]}
        value={handoff.summaryLine}
        onChangeText={editSummary}
        multiline
      />

      <Text style={[styles.sectionTitle, { color: colors.text }]}>A — Action list</Text>
      {handoff.actionItems.length === 0 ? (
        <Text style={[styles.emptyLine, { color: colors.textSecondary }]}>No action items yet.</Text>
      ) : (
        handoff.actionItems.map((item, index) => (
          <View key={item.id} style={styles.itemRow}>
            <Text style={[styles.itemText, { color: colors.text }]}>
              {index + 1}. {item.task}
              {item.owner ? ` — ${item.owner}` : ''}
            </Text>
            <Pressable style={styles.removeBtn} onPress={() => removeTask(item.id)}>
              <Text style={styles.removeText}>X</Text>
            </Pressable>
          </View>
        ))
      )}
      <View style={styles.addRow}>
        <TextInput
          style={[styles.input, styles.grow, { backgroundColor: colors.inputBackground, color: colors.text, borderColor: colors.inputBorder }]}
          placeholder="Task"
          placeholderTextColor={colors.textTertiary}
          value={taskDraft.task}
          onChangeText={(value) => setTaskDraft((prev) => ({ ...prev, task: value }))}
        />
        <TextInput
          style={[styles.input, styles.owner, { backgroundColor: colors.inputBackground, color: colors.text, borderColor: colors.inputBorder }]}
          placeholder="Owner"
          placeholderTextColor={colors.textTertiary}
          value={taskDraft.owner}
          onChangeText={(value) => setTaskDraft((prev) => ({ ...prev, owner: value }))}
        />
        <TextInput
          style={[styles.input, styles.due, { backgroundColor: colors.inputBackground, color: colors.text, borderColor: colors.inputBorder }]}
          placeholder="HH:MM"
          placeholderTextColor={colors.textTertiary}
          value={taskDraft.due}
          onChangeText={(value) => setTaskDraft((prev) => ({ ...prev, due: value }))}
        />
        <Pressable style={[styles.addBtn, { backgroundColor: colors.primary }]} onPress={submitTask}>
          <Text style={[styles.addBtnText, { color: colors.background }]}>+</Text>
        </Pressable>
      </View>

      <Text style={[styles.sectionTitle, { color: colors.text }]}>S — Situation awareness & contingency</Text>
      {handoff.contingencyLines.length === 0 ? (
        <Text style={[styles.emptyLine, { color: colors.textSecondary }]}>
          No if–then plans. Watcher/unstable patients need at least one.
        </Text>
      ) : (
        handoff.contingencyLines.map((plan) => (
          <View key={plan.id} style={styles.itemRow}>
            <Text style={[styles.itemText, { color: colors.text }]}>
              {plan.ifCondition} → {plan.thenAction}
              <Text style={{ color: colors.textTertiary }}> ({plan.source})</Text>
            </Text>
            <Pressable style={styles.removeBtn} onPress={() => removePlan(plan.id)}>
              <Text style={styles.removeText}>X</Text>
            </Pressable>
          </View>
        ))
      )}
      <View style={styles.addRow}>
        <TextInput
          style={[styles.input, styles.grow, { backgroundColor: colors.inputBackground, color: colors.text, borderColor: colors.inputBorder }]}
          placeholder="If…"
          placeholderTextColor={colors.textTertiary}
          value={planDraft.ifCondition}
          onChangeText={(value) => setPlanDraft((prev) => ({ ...prev, ifCondition: value }))}
        />
        <TextInput
          style={[styles.input, styles.grow, { backgroundColor: colors.inputBackground, color: colors.text, borderColor: colors.inputBorder }]}
          placeholder="Then…"
          placeholderTextColor={colors.textTertiary}
          value={planDraft.thenAction}
          onChangeText={(value) => setPlanDraft((prev) => ({ ...prev, thenAction: value }))}
        />
        <Pressable style={[styles.addBtn, { backgroundColor: colors.primary }]} onPress={submitPlan}>
          <Text style={[styles.addBtnText, { color: colors.background }]}>+</Text>
        </Pressable>
      </View>

      <Text style={[styles.sectionTitle, { color: colors.text }]}>Pending labs (unreviewed)</Text>
      {handoff.unreviewedCriticalLabs.length === 0 ? (
        <Text style={[styles.emptyLine, { color: colors.textSecondary }]}>No flagged unreviewed labs.</Text>
      ) : (
        handoff.unreviewedCriticalLabs.map((lab) => {
          const listed = handoff.pendingLabs.some((pending) => pending.testName === lab.testName);
          return (
            <Pressable key={lab.testName} style={styles.itemRow} onPress={() => togglePendingLab(lab.testName)}>
              <Text style={[styles.itemText, { color: colors.text }]}>
                {listed ? '☑' : '☐'} {lab.testName} {lab.value} {lab.unit}
              </Text>
            </Pressable>
          );
        })
      )}

      <View style={[styles.synthesisCard, { backgroundColor: colors.infoBg, borderColor: colors.info }]}>
        <Text style={[styles.synthesisTitle, { color: colors.text }]}>S — Synthesis by receiver</Text>
        <Text style={[styles.synthesisPrompt, { color: colors.textSecondary }]}>
          Receiver repeats: what did you hear? Which actions are theirs? Ask questions before you leave.
        </Text>
        <Pressable
          style={[styles.synthesisToggle, { borderColor: colors.info }]}
          onPress={() => setReceiverRepeated((prev) => !prev)}
        >
          <Text style={{ color: colors.text, fontWeight: '600' }}>
            {receiverRepeated ? '☑ Receiver repeated back' : '☐ Receiver repeated back'}
          </Text>
        </Pressable>
      </View>

      <Pressable
        style={({ pressed }) => [
          styles.shareBtn,
          { backgroundColor: validation.complete ? colors.primary : colors.border },
          pressed && { opacity: 0.8 },
        ]}
        disabled={!validation.complete}
        onPress={() => shareViaWhatsapp(text)}
      >
        <Text
          style={[
            styles.shareBtnText,
            { color: validation.complete ? colors.background : colors.textSecondary },
          ]}
        >
          Share to WhatsApp
        </Text>
      </Pressable>

      {!validation.complete && (
        <Pressable
          style={({ pressed }) => [styles.overrideBtn, { borderColor: colors.danger }, pressed && { opacity: 0.8 }]}
          onPress={confirmSendAnyway}
        >
          <Text style={[styles.overrideText, { color: colors.danger }]}>Send anyway (logged override)</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    center: { alignItems: 'center', justifyContent: 'center' },
    content: { padding: 16, paddingBottom: 48 },
    heading: { fontSize: 20, fontWeight: '800' },
    subheading: { fontSize: 13, marginTop: 2, marginBottom: 12 },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 },
    chip: { fontSize: 12, fontWeight: '600', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, overflow: 'hidden' },
    chipOk: { backgroundColor: colors.successBg, color: colors.success },
    chipMissing: { backgroundColor: colors.warningBg, color: colors.warning },
    sectionTitle: { fontSize: 15, fontWeight: '700', marginTop: 18, marginBottom: 8 },
    severityRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    severityBtn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
    severityText: { fontSize: 12, fontWeight: '700' },
    input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14 },
    multiline: { minHeight: 60, textAlignVertical: 'top' },
    emptyLine: { fontSize: 13, fontStyle: 'italic', marginBottom: 6 },
    itemRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
    itemText: { flex: 1, fontSize: 14, lineHeight: 20 },
    removeBtn: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.errorBg, alignItems: 'center', justifyContent: 'center' },
    removeText: { color: colors.danger, fontWeight: '700' },
    addRow: { flexDirection: 'row', gap: 6, marginTop: 8, alignItems: 'center' },
    grow: { flex: 1 },
    owner: { width: 88 },
    due: { width: 68 },
    addBtn: { width: 36, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    addBtnText: { fontSize: 18, fontWeight: '700' },
    synthesisCard: { borderWidth: 1, borderRadius: 10, padding: 12, marginTop: 20 },
    synthesisTitle: { fontSize: 15, fontWeight: '700' },
    synthesisPrompt: { fontSize: 13, marginTop: 4, lineHeight: 18 },
    synthesisToggle: { borderWidth: 1, borderRadius: 8, padding: 10, marginTop: 10, alignItems: 'center' },
    shareBtn: { borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginTop: 24 },
    shareBtnText: { fontSize: 16, fontWeight: '700' },
    overrideBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center', marginTop: 10 },
    overrideText: { fontSize: 14, fontWeight: '600' },
  });
}
