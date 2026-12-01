import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { File } from 'expo-file-system';
import { PlaybackSeek } from '../PlaybackSeek';
import type { PlaybackSeekProps } from '../PlaybackSeek.types';
import { ActionButton } from './ActionButton';
import { DetailShell } from './DetailShell';
import { RecorderGlyph } from './RecorderGlyph';
import { RecordingActions } from './recording-actions';
import { RecordingDeleteAction } from './RecordingDeleteAction';
import { formatRecordingTime, knownRecordingDuration, recordingDuration, type RecordingSummary } from './recording-display';
import { useTheme } from './theme';

export type RecordingDetailProps = {
  recording: RecordingSummary;
  file: File;
  playing: boolean;
  seek?: Omit<PlaybackSeekProps, 'enabled' | 'label'>;
  message?: string;
  disabled: boolean;
  shareDisabled: boolean;
  onBack: () => void;
  onTogglePlayback: () => void;
  onShare: () => void;
  onDelete?: () => void;
  onTranscript: () => void;
  onSummary: () => void;
};

export function RecordingDetail({
  recording, playing, seek, message, disabled, shareDisabled, onBack, onTogglePlayback, onShare, onDelete, onTranscript,
}: RecordingDetailProps) {
  const { palette, spacing, typography } = useTheme();
  const activeSeek = seek && Number.isFinite(seek.max) && seek.max > 0 ? seek : undefined;
  const duration = knownRecordingDuration(recording.durationSeconds) ?? recordingDuration(activeSeek?.max);
  const action = playing ? 'Pause' : 'Play';

  return (
    <Modal onRequestClose={onBack}>
      <DetailShell title="Recording details" backLabel="Back to Library" onBack={onBack}>
        <ScrollView
          style={{ flex: 1 }}
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        >
          <Text
            accessibilityRole="header"
            selectable
            textBreakStrategy="simple"
            style={[typography.title, { color: palette.onSurface }]}
          >
            {recording.label}
          </Text>
          {activeSeek ? (
            <View style={{ gap: spacing.xs }}>
              <PlaybackSeek {...activeSeek} enabled={!disabled} label={`Playback position for ${recording.label}`} />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.sm }}>
                <Text style={[typography.body, { color: palette.onSurface, fontVariant: ['tabular-nums'] }]}>
                  {formatRecordingTime(activeSeek.value)}
                </Text>
                <Text style={[typography.body, { color: palette.onSurfaceVariant, fontVariant: ['tabular-nums'] }]}>
                  {duration}
                </Text>
              </View>
            </View>
          ) : (
            <Text style={[typography.body, { color: palette.onSurfaceVariant }]}>{duration}</Text>
          )}
          {message ? (
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
              backgroundColor: palette.errorContainer,
              borderRadius: 12,
              borderCurve: 'continuous',
              padding: spacing.md,
            }}>
              <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
                <RecorderGlyph name="error" color={palette.onErrorContainer} />
              </View>
              <Text accessibilityLiveRegion="polite" selectable style={[typography.body, { color: palette.onErrorContainer, flexShrink: 1 }]}>
                {message}
              </Text>
            </View>
          ) : null}
          <RecordingActions
            label={recording.label}
            disabled={disabled}
            shareDisabled={shareDisabled}
            onShare={onShare}
            onTranscript={onTranscript}
          />
          {onDelete ? (
            <View style={{ paddingTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.outlineVariant }}>
              <RecordingDeleteAction
                label={recording.label}
                disabled={disabled || shareDisabled}
                onDelete={onDelete}
              />
            </View>
          ) : null}
        </ScrollView>
        <View style={{
          padding: spacing.lg,
          backgroundColor: palette.surfaceContainerLow,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: palette.outlineVariant,
        }}>
          <ActionButton
            title={action}
            icon={playing ? 'pause' : 'play_arrow'}
            accessibilityLabel={`${action} ${recording.label}`}
            variant="primary"
            disabled={disabled}
            onPress={onTogglePlayback}
          />
        </View>
      </DetailShell>
    </Modal>
  );
}
