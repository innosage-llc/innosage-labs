import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform, ScrollView, Text, View } from 'react-native';
import { Host, ListItem, Text as NativeText } from '@expo/ui';
import { ActionButton } from './ActionButton';
import { RecordControl } from './RecordControl';
import { RecorderGlyph } from './RecorderGlyph';
import type { CapturePhase } from './navigation';
import { hasSavedFeedback } from './recordFeedback';
import { formatRecordingTime, knownRecordingDuration, recordingDate, recordingTimeLabel, type RecordingSummary } from './recording-display';
import { useTheme } from './theme';

export type RecordViewProps = {
  phase: CapturePhase;
  message: string;
  durationMillis: number;
  savedUri?: string;
  savedRecording?: RecordingSummary;
  onPressRecord: () => void;
  onViewInLibrary: () => void;
};

export function RecordView({
  phase, message, durationMillis, savedUri, savedRecording, onPressRecord, onViewInLibrary,
}: RecordViewProps) {
  const { mode, palette, spacing, typography } = useTheme();
  const [viewportHeight, setViewportHeight] = useState(0);
  const [controlHeight, setControlHeight] = useState(0);
  const [statusHeight, setStatusHeight] = useState(0);
  const recording = phase === 'recording';
  const saved = hasSavedFeedback(phase, savedUri, message);
  const android = Platform.OS === 'android';
  useEffect(() => {
    if (android && saved) AccessibilityInfo.announceForAccessibility('Last recording saved');
  }, [android, saved, savedUri]);
  const savedDate = recordingDate(savedRecording?.createdAt);
  const savedTime = savedDate ? recordingTimeLabel(savedDate, 'minute') : undefined;
  const savedDuration = knownRecordingDuration(savedRecording?.durationSeconds);
  const elapsed = formatRecordingTime(durationMillis / 1000);
  const hasStatus = recording || Boolean(message && !saved);
  // Reserve room for the status above the Android button without shifting the capture target.
  const anchor = (viewportHeight - controlHeight) * (android ? 0.45 : 0.5);
  const top = Math.max(spacing.lg, anchor - (android && hasStatus ? statusHeight + spacing.md : 0));

  return (
    <ScrollView
      style={{ flex: 1 }}
      onLayout={({ nativeEvent }) => setViewportHeight(nativeEvent.layout.height)}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        paddingHorizontal: spacing.lg,
        paddingTop: top,
        paddingBottom: spacing.xxl,
        gap: spacing.lg,
      }}
    >
      <View
        onLayout={android ? undefined : ({ nativeEvent }) => setControlHeight(nativeEvent.layout.height)}
        style={{ alignItems: 'center', gap: spacing.md }}
      >
        {hasStatus ? <View style={{ alignItems: 'center', alignSelf: 'stretch', gap: spacing.md }}
          onLayout={android ? ({ nativeEvent }) => setStatusHeight(nativeEvent.layout.height) : undefined}>
          {recording ? <>
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
              backgroundColor: palette.liveContainer,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.xs,
              borderRadius: 999,
            }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: palette.onLiveContainer }} />
              <Text accessibilityLiveRegion="polite" style={[typography.dayLabel, { color: palette.onLiveContainer, fontWeight: '600' }]}>
                Recording
              </Text>
            </View>
            <Text
              selectable
              accessibilityLabel={`Recording duration ${elapsed}`}
              style={{ color: palette.onSurface, fontSize: 44, lineHeight: 52, fontVariant: ['tabular-nums'], fontWeight: '500' }}
            >
              {elapsed}
            </Text>
          </> : null}
          {message && !saved ? (
            <View style={{
              alignSelf: 'stretch',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: spacing.sm,
              backgroundColor: palette.errorContainer,
              borderRadius: 12,
              borderCurve: 'continuous',
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
            }}>
              <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
                <RecorderGlyph name="error" color={palette.onErrorContainer} />
              </View>
              <Text accessibilityLiveRegion="polite" selectable style={[typography.body, { color: palette.onErrorContainer, flexShrink: 1 }]}>
                {message}
              </Text>
            </View>
          ) : null}
        </View> : null}
        <View onLayout={android ? ({ nativeEvent }) => setControlHeight(nativeEvent.layout.height) : undefined}>
          <RecordControl phase={phase} onPress={onPressRecord} />
        </View>
      </View>
      {saved && android ? (
        <View style={{ marginTop: spacing.xl, borderRadius: 12, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: palette.inverseSurface, flexDirection: 'row', alignItems: 'center', paddingLeft: spacing.md }}>
          <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
            <RecorderGlyph name="check" color={palette.inverseOnSurface} />
          </View>
          <View style={{ flex: 1 }}>
            <Host matchContents={{ vertical: true }} colorScheme={mode}>
              <ListItem onPress={onViewInLibrary} testID="last-recording-saved"
                colors={{ containerColor: palette.inverseSurface, contentColor: palette.inverseOnSurface, supportingContentColor: palette.inversePrimary }}
                supportingText={[savedTime, savedDuration].filter(Boolean).join(' · ') || undefined}
                trailing={<NativeText textStyle={{ color: palette.inversePrimary, fontWeight: '600' }}>View in Library</NativeText>}>
                <NativeText textStyle={{ fontWeight: '600', color: palette.inverseOnSurface }}>Last recording saved</NativeText>
              </ListItem>
            </Host>
          </View>
        </View>
      ) : saved ? (
        <View style={{ gap: spacing.sm }}>
          <View style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'center',
            gap: spacing.sm,
            backgroundColor: palette.inverseSurface,
            borderRadius: 12,
            borderCurve: 'continuous',
            paddingHorizontal: spacing.lg,
            paddingVertical: spacing.md,
          }}>
            <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
              <RecorderGlyph name="check" color={palette.inverseOnSurface} />
            </View>
            <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.inverseOnSurface, fontWeight: '600', flexShrink: 1 }]}>
              {message}
            </Text>
          </View>
          <ActionButton title="View in Library" icon="folder" variant="tonal" onPress={onViewInLibrary} />
        </View>
      ) : android && recording ? null : (
        <Text style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>
          {Platform.OS === 'web'
            ? 'Recording and file import are available in the Android and iOS apps. This browser supports Record, Library and Settings navigation.'
            : 'Recordings are stored on this device.'}
        </Text>
      )}
    </ScrollView>
  );
}
