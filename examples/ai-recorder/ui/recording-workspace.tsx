import type { ReactNode } from 'react';
import { Image, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { PlaybackSeek } from '../PlaybackSeek';
import type { PlaybackSeekProps } from '../PlaybackSeek.types';
import { PlayButton } from './RecordingDetailControls';
import { recordingButtonSizing } from './recording-button-sizing';
import { formatRecordingTime, recordingDate, recordingTimeLabel, type RecordingSummary } from './recording-display';
import { useTheme } from './theme';
import type { ReaderControls } from './reader-controls';
import type { LocalAudioCopy } from '../localAudioRecoveryPolicy';

export type RecordingPane = 'transcript' | 'summary';
export type WebRecordingNavigation = {
  canSwitch(): boolean;
  back(): void;
  backLabel: string;
  backDisabled: boolean;
};

export type WebRecordingPresentation = {
  prepareAudio?(signal: AbortSignal, resumeBoundAudio: boolean): Promise<import('../recorderFiles').File>;
  audioNeedsProof?: boolean;
  registerNavigation(navigation: WebRecordingNavigation): () => void;
  renderDetail(props: {
    title: string;
    onBack(): void;
    backLabel: string;
    backDisabled?: boolean;
    readerControls?: ReaderControls;
    localAudioOperation?: { id?: string; blocked: boolean; copy?: LocalAudioCopy };
    workspaceHeader?: { metadata: string; player: ReactNode; share: RecordingWorkspace['share'] };
    children: ReactNode;
  }): ReactNode;
  renderTabs(props: {
    pane: RecordingPane;
    summary: boolean;
    disabled: boolean;
    onSelect(pane: RecordingPane): void;
  }): ReactNode;
};

export type RecordingWorkspace = {
  clip?: import('./interviewLibraryModel').InterviewVideo;
  player: ReactNode;
  seekTo?: (seconds: number) => void;
  duration?: number;
  pause: () => void;
  share: { label: string; disabled?: boolean; icon?: 'share' | 'download'; onPress: () => void };
  remove?: () => void;
  disabled?: boolean;
  message?: string;
  web?: WebRecordingPresentation;
};

export function recordingProvenance(recording?: RecordingSummary, presentation?: 'web-library') {
  const recorded = recordingDate(recording?.recordedAt);
  const date = recorded ?? recordingDate(recording?.createdAt);
  const label = date?.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  if (presentation === 'web-library') {
    const imported = !recorded && recording?.uri.startsWith('recorder-local:/recordings/Import-');
    const origin = recording?.smallerVideo ? 'Created' : imported ? 'Imported' : undefined;
    return [[origin, label].filter(Boolean).join(' '),
      recorded && recordingTimeLabel(recorded, 'minute'), 'On this device'].filter(Boolean).join(' · ');
  }
  return [label, date && recordingTimeLabel(date, 'minute'), 'On this device'].filter(Boolean).join(' · ');
}

export function RecordingDetailTabs({ pane, summary, disabled, onSelect }: {
  pane: RecordingPane; summary: boolean; disabled: boolean; onSelect: (pane: RecordingPane) => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const tabs: { key: RecordingPane; title: string }[] = [{ key: 'transcript', title: 'Transcript' }];
  if (summary) tabs.push({ key: 'summary', title: 'Summary' });
  return <View accessibilityRole="tablist" style={{
    flexDirection: 'row', paddingHorizontal: spacing.xl, borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: palette.outlineVariant,
  }}>
    {tabs.map(({ key, title }) => {
      const selected = pane === key;
      return <Pressable key={key} accessibilityRole="tab" accessibilityLabel={title}
        accessibilityState={{ selected, disabled }} disabled={disabled} onPress={() => onSelect(key)}
        android_ripple={{ color: palette.surfaceContainerHighest }}
        style={({ pressed }) => ({
          flex: summary ? 1 : undefined, minHeight: 48, paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
          alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? palette.surfaceContainerLow : undefined,
        })}>
        <Text style={[typography.body, { textAlign: 'center', color: selected ? palette.onSurface : palette.secondary,
          fontWeight: selected ? '600' : '400' }]}>{title}</Text>
        {selected ? <View pointerEvents="none" style={{
          position: 'absolute', bottom: 0, start: spacing.md, end: spacing.md, height: 3,
          borderTopLeftRadius: 3, borderTopRightRadius: 3, backgroundColor: palette.onSurface,
        }} /> : null}
      </Pressable>;
    })}
  </View>;
}

export function RecordingActionButton({ title, variant, onPress }: {
  title: string;
  variant: 'primary' | 'outlined';
  onPress: () => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const { androidTarget, target, labelMinHeight, labelHorizontalPadding } = recordingButtonSizing;
  const targetSize = Platform.OS === 'android' ? androidTarget : target;
  const primary = variant === 'primary';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress}
      style={{ alignSelf: 'flex-start', justifyContent: 'center', minWidth: targetSize, minHeight: targetSize, maxWidth: '100%' }}>
      {({ pressed }) => (
        <View style={{
          minHeight: labelMinHeight, paddingHorizontal: labelHorizontalPadding, paddingVertical: spacing.xs,
          alignItems: 'center', justifyContent: 'center',
          borderRadius: Platform.OS === 'web' ? 10 : labelMinHeight / 2,
          borderWidth: primary ? 0 : 1, borderColor: palette.outline,
          backgroundColor: primary ? palette.primary : pressed ? palette.surfaceContainerHigh : 'transparent',
          opacity: primary && pressed ? 0.85 : 1,
        }}>
          <Text style={[typography.body, {
            color: primary ? palette.onPrimary : palette.onSurface, fontWeight: '600', textAlign: 'center',
          }]}>
            {title}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

export function RecordingEmptyState({ kind, onAction, children, webLibrary }: {
  kind: RecordingPane; onAction?: () => void; children?: ReactNode; webLibrary?: boolean;
}) {
  const { palette, spacing, typography } = useTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const isTranscript = kind === 'transcript';
  const artwork = isTranscript
    ? require('../assets/recording-detail/listening.png')
    : require('../assets/recording-detail/summary.png');
  const tight = width <= 340 || height < 660 || fontScale >= 1.3;
  return <View style={{ flexGrow: 1, justifyContent: webLibrary ? 'flex-start' : 'center', alignItems: 'center', paddingVertical: webLibrary ? spacing.sm : spacing.xl }}>
    <Image testID={`recording-${kind}-artwork`} source={artwork} resizeMode="contain" accessible={false} accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants" aria-hidden style={{ width: tight ? 77 : 96, height: tight ? 64 : 80 }} />
    <Text accessibilityRole="header" style={[typography.recordingEmptyHeading, {
      color: palette.onSurface, textAlign: 'center', marginTop: 14,
    }]}>
      {isTranscript ? webLibrary ? 'No transcript yet' : 'Read along with your recording' : 'Get the key points'}
    </Text>
    {!isTranscript || onAction ? <Text style={[typography.body, { color: palette.secondary, textAlign: 'center', marginTop: spacing.sm, maxWidth: webLibrary ? 430 : 332 }]}>
      {isTranscript ? webLibrary ? 'Your audio stays here until you choose to send it.' : 'Audio is sent to InnoSage when you start transcription.' : 'Create a transcript first. Then turn it into a short summary.'}
    </Text> : null}
    {onAction ? children : children ? <View style={{ width: '100%', maxWidth: 332, marginTop: spacing.md, gap: spacing.xl }}>
      {children}
    </View> : null}
    {onAction ? <View testID="compact-recording-action" style={{ maxWidth: '100%', marginTop: spacing.xl }}>
      <RecordingActionButton title={isTranscript ? 'Send audio and transcribe' : 'Go to Transcript'} onPress={onAction}
        variant={isTranscript ? 'primary' : 'outlined'} />
    </View> : null}
  </View>;
}

export function CompactRecordingPlayer({ title, playing, duration, seek, disabled, onToggle }: {
  title: string; playing: boolean; duration?: number; seek?: Omit<PlaybackSeekProps, 'enabled' | 'label'>;
  disabled: boolean; onToggle: () => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const stacked = width <= 340 || fontScale >= 1.3;
  const max = seek?.max ?? duration;
  const total = max && Number.isFinite(max) && max > 0 ? formatRecordingTime(Math.max(1, Math.round(max))).padStart(5, '0') : '—';
  const elapsed = formatRecordingTime(seek?.value ?? 0).padStart(5, '0');
  const timeStyle = [typography.caption, { color: palette.secondary, fontVariant: ['tabular-nums' as const] }];
  return <View testID="compact-recording-player" style={{
    flexDirection: 'row', alignItems: 'center', minHeight: 56,
    marginHorizontal: spacing.xl, paddingHorizontal: spacing.sm, gap: spacing.md,
    borderRadius: 10, borderCurve: 'continuous', backgroundColor: palette.surfaceContainerLow,
  }}>
    <PlayButton playing={playing} title={title} disabled={disabled} onPress={onToggle} />
    <View style={{ flex: 1, minWidth: 0 }}>
      {seek ? <View style={stacked ? undefined : { marginBottom: -10 }}>
        <PlaybackSeek {...seek} enabled={!disabled} useRecordingPalette label={`Playback position for ${title}`} />
      </View> : <View aria-hidden style={{ height: 25, justifyContent: 'center' }}>
        <View style={{ height: 4, backgroundColor: palette.outlineVariant, borderRadius: 2 }} />
      </View>}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: spacing.sm,
        paddingBottom: stacked ? spacing.sm : spacing.xs }} pointerEvents="none">
        <Text accessibilityLabel={`Elapsed ${elapsed}`} style={timeStyle}>{elapsed}</Text>
        <Text accessibilityLabel={total === '—' ? 'Duration unavailable' : `Duration ${total}`} style={timeStyle}>{total}</Text>
      </View>
    </View>
  </View>;
}
