import { useEffect, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text as NativeText, View } from 'react-native';
import { FilledIconButton, Host, Row, Text, TextButton } from '@expo/ui/jetpack-compose';
import { defaultMinSize, fillMaxWidth, semantics, size } from '@expo/ui/jetpack-compose/modifiers';
import { PlaybackSeek } from '../PlaybackSeek';
import { readRecordingDocumentActions, type RecordingDocumentActions } from '../savedRecordingDocuments';
import { DetailShell } from './DetailShell';
import { ComposeRecorderGlyph, RecorderGlyph } from './RecorderGlyph.android';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import type { RecordingDetailProps } from './recording-detail';
import { formatRecordingTime, knownRecordingDuration, recordingDate, recordingDayLabel, recordingTimeLabel } from './recording-display';
import { useTheme } from './theme';

function DetailAction({ label, recording, icon, disabled, onPress }: {
  label: string;
  recording: string;
  icon: RecorderGlyphName;
  disabled: boolean;
  onPress: () => void;
}) {
  const { palette, mode, spacing, typography } = useTheme();
  return <Host colorScheme={mode} matchContents={{ vertical: true }} style={{ width: '100%' }}>
    <TextButton onClick={onPress} enabled={!disabled}
      colors={{ contentColor: palette.onSurface, disabledContentColor: palette.onSurfaceVariant }}
      contentPadding={{ start: 0, end: 0, top: spacing.sm, bottom: spacing.sm }}
      modifiers={[fillMaxWidth(), defaultMinSize({ minHeight: 56 }), semantics({ contentDescription: `${label} for ${recording}` })]}>
      <Row modifiers={[fillMaxWidth()]} verticalAlignment="center" horizontalArrangement={{ spacedBy: spacing.lg }}>
        <ComposeRecorderGlyph name={icon} color={disabled ? palette.onSurfaceVariant : palette.onSurface} />
        <Text style={typography.body}>{label}</Text>
      </Row>
    </TextButton>
  </Host>;
}

export function RecordingDetail({
  recording, file, playing, seek, message, disabled, shareDisabled, onBack, onTogglePlayback, onShare, onTranscript, onSummary,
}: RecordingDetailProps) {
  const { palette, mode, spacing, typography } = useTheme();
  const [documents, setDocuments] = useState<RecordingDocumentActions>();
  useEffect(() => {
    let current = true;
    void readRecordingDocumentActions(file).then(
      actions => { if (current) setDocuments(actions); },
      () => { if (current) setDocuments({ transcript: 'Transcript', summary: false }); },
    );
    return () => { current = false; };
  }, [file]);

  const date = recordingDate(recording.createdAt);
  const title = recording.label;
  const time = date && recordingTimeLabel(date, 'minute');
  const dateLabel = date && recordingDayLabel(date, new Date());
  const metadataDuration = recording.durationSeconds;
  const duration = seek?.max ?? metadataDuration;
  const knownDuration = knownRecordingDuration(duration);
  const action = playing ? 'Pause' : 'Play';
  const divider = { height: StyleSheet.hairlineWidth, backgroundColor: palette.outlineVariant };

  return <Modal onRequestClose={onBack}>
    <DetailShell title="Recording" quietTitle backLabel="Back to Library" onBack={onBack}>
      <ScrollView contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingHorizontal: spacing.xxl, paddingTop: spacing.xxl, paddingBottom: spacing.xxxl }}>
        {dateLabel ? <NativeText style={[typography.dayLabel, { color: palette.onSurfaceVariant, marginBottom: spacing.lg }]}>
          {title === time ? dateLabel : `${dateLabel} · ${time}`}
        </NativeText> : null}
        <NativeText accessibilityRole="header" selectable textBreakStrategy="simple"
          style={[typography.title, { color: palette.onSurface, fontWeight: '600' }]}>
          {title}
        </NativeText>
        <NativeText style={[typography.dayLabel, { color: palette.onSurfaceVariant, marginTop: spacing.lg }]}>
          M4A audio · On this device
        </NativeText>

        <View style={[divider, { marginTop: spacing.xxxl }]} />
        <View style={{ marginTop: spacing.md, paddingBottom: spacing.xxxl, alignItems: 'center' }}>
          {knownDuration && duration !== undefined ? <>
            {seek ? <PlaybackSeek {...seek} enabled={!disabled} useRecordingPalette label={`Playback position for ${title}`} />
              : <View style={{ alignSelf: 'stretch', height: 48, justifyContent: 'center' }} importantForAccessibility="no-hide-descendants">
                <View style={{ height: 4, borderRadius: spacing.xs, backgroundColor: palette.surfaceContainerHighest }} />
              </View>}
            <View style={{ alignSelf: 'stretch', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.sm }}>
              <NativeText accessibilityLabel={`Elapsed ${formatRecordingTime(seek?.value ?? 0)}`}
                style={[typography.caption, { color: palette.onSurfaceVariant, fontVariant: ['tabular-nums'] }]}>
                {formatRecordingTime(seek?.value ?? 0)}
              </NativeText>
              <NativeText accessibilityLabel={`Duration ${knownDuration}`}
                style={[typography.caption, { color: palette.onSurfaceVariant, fontVariant: ['tabular-nums'] }]}>
                {formatRecordingTime(duration)}
              </NativeText>
            </View>
          </> : <NativeText style={[typography.caption, { color: palette.onSurfaceVariant }]}>Duration unknown</NativeText>}
          <View style={{ marginTop: spacing.md }}>
            <Host matchContents colorScheme={mode}>
              <FilledIconButton enabled={!disabled} onClick={onTogglePlayback}
                colors={{
                  containerColor: palette.primary,
                  contentColor: palette.onPrimary,
                  disabledContainerColor: palette.surfaceContainerHigh,
                  disabledContentColor: palette.onSurfaceVariant,
                }}
                modifiers={[size(60, 60), semantics({ contentDescription: `${action} ${title}` })]}>
                <ComposeRecorderGlyph
                  name={playing ? 'pause' : 'play_arrow'}
                  color={disabled ? palette.onSurfaceVariant : palette.onPrimary}
                />
              </FilledIconButton>
            </Host>
          </View>
        </View>
        {message ? <View style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.sm,
          backgroundColor: palette.errorContainer,
          borderRadius: 12,
          borderCurve: 'continuous',
          padding: spacing.md,
          marginBottom: spacing.md,
        }}>
          <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
            <RecorderGlyph name="error" color={palette.onErrorContainer} />
          </View>
          <NativeText accessibilityLiveRegion="polite" selectable
            style={[typography.body, { color: palette.onErrorContainer, flexShrink: 1 }]}>{message}</NativeText>
        </View> : null}
        <View style={divider} />
        <DetailAction label="Share audio" recording={title} icon="share" disabled={disabled || shareDisabled} onPress={onShare} />
        {documents ? <DetailAction label={documents.transcript} recording={title} icon="article"
          disabled={disabled} onPress={onTranscript} /> : null}
        {documents?.summary ? <DetailAction label="Open summary" recording={title} icon="article"
          disabled={disabled} onPress={onSummary} /> : null}
      </ScrollView>
    </DetailShell>
  </Modal>;
}
