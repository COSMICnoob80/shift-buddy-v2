import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { SQLiteDatabase } from 'expo-sqlite';
import { getDb } from '../../lib/db';
import { shareViaWhatsapp } from '../../lib/share';
import { WardHandoff, generateWardHandoff } from '../../lib/handoff';
import { Colors, useTheme } from '../../theme/ThemeProvider';

type ThemeColors = typeof Colors.light;

export default function WardHandoffScreen() {
  const [db, setDb] = useState<SQLiteDatabase | null>(null);
  const [ward, setWard] = useState<WardHandoff | null>(null);
  const [busy, setBusy] = useState(false);
  const { colors } = useTheme();

  const styles = useMemo(() => createStyles(colors), [colors]);

  useEffect(() => {
    getDb().then(setDb);
  }, []);

  const generate = useCallback(async () => {
    if (!db) return;
    setBusy(true);
    setWard(await generateWardHandoff(db));
    setBusy(false);
  }, [db]);

  useEffect(() => {
    if (db) generate();
  }, [db, generate]);

  const dotColor = useCallback(
    (dot: 'green' | 'amber' | 'red') =>
      dot === 'green' ? colors.success : dot === 'red' ? colors.danger : colors.warning,
    [colors],
  );

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Pressable
        style={({ pressed }) => [styles.generateBtn, { backgroundColor: colors.primary }, pressed && { opacity: 0.8 }]}
        onPress={generate}
      >
        <Text style={[styles.generateText, { color: colors.background }]}>
          {busy ? 'Generating…' : 'Generate ward handoff'}
        </Text>
      </Pressable>

      {busy && !ward && <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 24 }} />}

      {ward && (
        <>
          <Text style={[styles.totals, { color: colors.text }]}>
            {ward.totals.total} patients · {ward.totals.unstable} unstable · {ward.totals.watcher} watching
          </Text>

          {ward.tooLong && (
            <View style={[styles.hint, { backgroundColor: colors.warningBg, borderColor: colors.warning }]}>
              <Text style={{ color: colors.warning, fontSize: 13 }}>
                Over 15 patients — share per-patient blocks instead of one long message.
              </Text>
            </View>
          )}

          {ward.patients.length === 0 && (
            <Text style={[styles.empty, { color: colors.textSecondary }]}>No active patients.</Text>
          )}

          {ward.patients.map((patient) => (
            <Pressable
              key={patient.patientId}
              style={[styles.block, { backgroundColor: colors.surface, borderColor: colors.border }]}
              onPress={() => router.push({ pathname: '/patients/[id]/handoff', params: { id: patient.patientId } })}
            >
              <View style={styles.blockHeader}>
                <View style={[styles.dot, { backgroundColor: dotColor(patient.dot) }]} />
                <Text style={[styles.bed, { color: colors.text }]}>Bed {patient.bedNumber}</Text>
                <Text style={[styles.severity, { color: colors.textSecondary }]}>
                  {(patient.severity ?? 'not tagged').toUpperCase()}
                </Text>
              </View>
              <Text style={[styles.diagnosis, { color: colors.text }]}>{patient.diagnosis}</Text>
              {!patient.complete && (
                <Text style={[styles.missing, { color: colors.warning }]}>{patient.missing.join(' · ')}</Text>
              )}
            </Pressable>
          ))}

          <Pressable
            style={({ pressed }) => [styles.shareBtn, { backgroundColor: colors.primary }, pressed && { opacity: 0.8 }]}
            onPress={() => shareViaWhatsapp(ward.text)}
          >
            <Text style={[styles.shareText, { color: colors.background }]}>Share ward handoff to WhatsApp</Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    content: { padding: 16, paddingBottom: 40 },
    generateBtn: { borderRadius: 10, paddingVertical: 14, alignItems: 'center' },
    generateText: { fontSize: 16, fontWeight: '700' },
    totals: { fontSize: 16, fontWeight: '700', marginTop: 18, marginBottom: 10 },
    hint: { borderWidth: 1, borderRadius: 8, padding: 10, marginBottom: 12 },
    empty: { fontSize: 14, fontStyle: 'italic', marginTop: 12 },
    block: { borderWidth: 1, borderRadius: 10, padding: 12, marginBottom: 10 },
    blockHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    dot: { width: 10, height: 10, borderRadius: 5 },
    bed: { fontSize: 15, fontWeight: '700', flex: 1 },
    severity: { fontSize: 12, fontWeight: '700' },
    diagnosis: { fontSize: 14, marginTop: 4 },
    missing: { fontSize: 12, marginTop: 4 },
    shareBtn: { borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginTop: 16 },
    shareText: { fontSize: 16, fontWeight: '700' },
  });
}
