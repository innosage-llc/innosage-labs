import { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { File } from '../recorderFiles';
import { recordingPlayhead, type RecordingMarker } from '../recordingMarkers';
import { recordingDeletionPending } from '../recordingDeletion';
import { appendMarker, loadMarkers, watchMarkers } from '../recordingMarkerStorage';
import { inCompletionLane } from '../transcriptCompletion';
import { ActionButton } from './ActionButton';
import { formatRecordingTime } from './recording-display';
import { RecordingEmptyState } from './recording-workspace';
import { useTheme } from './theme';

export function RecordingMarkers({ recording, position, currentPosition, duration, disabled, available, seekTo }: {
  recording: File;
  position: number;
  currentPosition: () => number;
  duration?: number;
  disabled: boolean;
  available: () => boolean;
  seekTo?: (seconds: number) => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const [markers, setMarkers] = useState<RecordingMarker[]>([]);
  const [reading, setReading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const savingRef = useRef(false);
  const uri = recording.uri;
  const lane = new File(recording.parentDirectory, recording.name + '.original.txt').uri;
  useEffect(() => {
    let open = true;
    setReading(true);
    const refresh = () => void inCompletionLane(lane, () => loadMarkers(recording)).then(result => {
      if (open) { setMarkers(result); setProblem(''); }
    }).catch(() => {
      if (open) setProblem('Could not read the saved markers.');
    }).finally(() => { if (open) setReading(false); });
    const unsubscribe = watchMarkers(recording, refresh);
    refresh();
    return () => { open = false; unsubscribe(); };
  }, [uri]);

  async function add() {
    if (savingRef.current || disabled || reading || !available()) return;
    const seconds = recordingPlayhead(currentPosition(), duration);
    savingRef.current = true;
    setSaving(true);
    setProblem('');
    try {
      const updated = await inCompletionLane(lane, async () => {
        if (!available() || recordingDeletionPending(recording)) throw new Error();
        return appendMarker(recording, { id: randomUUID(), seconds });
      });
      setMarkers(updated);
    } catch {
      setProblem('Could not save the marker. Try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const title = `Add marker at ${formatRecordingTime(position)}`;
  const blocked = disabled || reading || saving || !available();
  return <View style={{ flex: 1 }}>
    {problem ? <Text accessibilityRole="alert" style={[typography.body, {
      color: palette.onErrorContainer, backgroundColor: palette.errorContainer, padding: spacing.sm, marginHorizontal: spacing.lg,
    }]}>{problem}</Text> : null}
    <ScrollView contentContainerStyle={{ flexGrow: 1, paddingHorizontal: spacing.lg, paddingVertical: spacing.md }}>
      {markers.length ? <>
        {markers.map(marker => {
          const time = formatRecordingTime(marker.seconds);
          return <ActionButton key={marker.id} title={time} accessibilityLabel={`Seek to marker at ${time}`}
            variant="text" disabled={disabled || !seekTo}
            onPress={() => seekTo?.(marker.seconds)} />;
        })}
        <View style={{ alignItems: 'flex-start', marginTop: spacing.md }}>
          <ActionButton title={title} fullWidth={false} disabled={blocked} onPress={() => { void add(); }} />
        </View>
      </> : <RecordingEmptyState kind="markers" mobile actionTitle={title}
        actionDisabled={blocked} onAction={() => { void add(); }} />}
    </ScrollView>
  </View>;
}
