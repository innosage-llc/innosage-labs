import type { ReactNode } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { PlaybackSeek } from '../PlaybackSeek';
import type { PlaybackSeekProps } from '../PlaybackSeek.types';
import { PlayButton, PlaybackSpeed, NativeRecordingTabs } from './RecordingDetailControls';
import { useRecordingWaveform, type RecordingSpeed } from './recording-playback';
import type { File } from '../recorderFiles';
import type { ReaderCommand } from './reader-controls';
import { recordingButtonSizing } from './recording-button-sizing';
import { ActionButton } from './ActionButton';
import { formatRecordingTime, recordingDate, recordingTimeLabel, type RecordingSummary } from './recording-display';
import { useTheme } from './theme';
import type { ReaderControls } from './reader-controls';
import type { LocalAudioCopy } from '../localAudioRecoveryPolicy';

export type RecordingPane = 'transcript' | 'summary' | 'markers';
export type WebRecordingNavigation = {
  canSwitch(): boolean;
  back(): void;
  backLabel: string;
  backDisabled: boolean;
};

export type WebRecordingPresentation = {
  handoff?(source: string): import('./reader-controls').MediaHandoff;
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
    markers?: boolean;
    disabled: boolean;
    onSelect(pane: RecordingPane): void;
  }): ReactNode;
};

export type RecordingWorkspace = {
  continueRecording?: () => void;
  markerPlayer?: { position: number; currentPosition(): number; available(): boolean };
  sessions?: {
    timeline: import('../continuation').Timeline;
    files: (File | undefined)[];
    audioForVideo?: (index: number) => NonNullable<NonNullable<RecordingWorkspace['native']>['video']>;
    selected?: number;
    select?: (index: number) => void;
  };
  clip?: import('./interviewLibraryModel').InterviewVideo;
  player: ReactNode;
  seekTo?: (seconds: number) => void;
  duration?: number;
  pause: () => void;
  share: { label: string; disabled?: boolean; icon?: 'share' | 'download'; onPress: () => void };
  remove?: () => void;
  disabled?: boolean;
  message?: string;
  native?: {
    metadata?: string;
    position: number;
    currentPosition: () => number;
    available: () => boolean;
    smaller?: ReaderCommand;
    video?: {
      unavailable?: string;
      prepareAudio?: (signal: AbortSignal, resumeBoundAudio: boolean) => Promise<File>;
    };
  };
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

export function RecordingDetailTabs({ pane, summary, markers = false, disabled, onSelect }: {
  pane: RecordingPane; summary: boolean; markers?: boolean; disabled: boolean; onSelect: (pane: RecordingPane) => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const tabs: { key: RecordingPane; title: string }[] = [{ key: 'transcript', title: 'Transcript' }];
  if (summary) tabs.push({ key: 'summary', title: 'Summary' });
  if (markers) tabs.push({ key: 'markers', title: 'Markers' });
  if (Platform.OS === 'ios' && markers) return <NativeRecordingTabs pane={pane} disabled={disabled} onSelect={onSelect} />;
  const scrollable = markers && (fontScale >= 1.35 || (width <= 360 && fontScale >= 1.15));
  const rowStyle = {
    marginHorizontal: markers ? spacing.lg : 0, marginVertical: markers ? 6 : 0,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.outlineVariant,
  };
  const row = <View accessibilityRole="tablist" style={[{
    flexDirection: 'row', flexGrow: scrollable ? 1 : undefined, paddingHorizontal: markers ? 0 : spacing.xl,
  }, scrollable ? undefined : rowStyle]}>
    {tabs.map(({ key, title }) => {
      const selected = pane === key;
      return <Pressable key={key} accessibilityRole="tab" accessibilityLabel={title}
        accessibilityState={{ selected, disabled }} disabled={disabled} onPress={() => onSelect(key)}
        android_ripple={{ color: palette.surfaceContainerHighest }}
        style={({ pressed }) => ({
          flex: summary && !scrollable ? 1 : undefined, flexGrow: scrollable ? 1 : undefined, minWidth: 48, minHeight: 48,
          paddingHorizontal: scrollable ? spacing.sm : spacing.md, paddingVertical: spacing.sm,
          alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? palette.surfaceContainerLow : undefined,
        })}>
        <Text numberOfLines={markers ? 1 : undefined} style={[typography.body, { textAlign: 'center', color: selected ? palette.onSurface : palette.secondary,
          fontWeight: selected ? '600' : '400' }]}>{title}</Text>
        {selected ? <View pointerEvents="none" style={{
          position: 'absolute', bottom: 0, width: '60%', alignSelf: 'center', height: 3,
          borderTopLeftRadius: 3, borderTopRightRadius: 3, backgroundColor: palette.onSurface,
        }} /> : null}
      </Pressable>;
    })}
  </View>;
  return scrollable ? <ScrollView horizontal style={[rowStyle, { flexGrow: 0 }]}
    contentContainerStyle={{ flexGrow: 1 }}>{row}</ScrollView> : row;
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

export function RecordingEmptyState({ kind, onAction, children, webLibrary, mobile, actionTitle, actionDisabled, video, unavailable }: {
  kind: RecordingPane; onAction?: () => void; children?: ReactNode; webLibrary?: boolean;
  mobile?: boolean; actionTitle?: string; actionDisabled?: boolean; video?: boolean; unavailable?: string;
}) {
  const { palette, spacing, typography } = useTheme();
  const { width, height, fontScale } = useWindowDimensions();
  const isTranscript = kind === 'transcript';
  const isMarkers = kind === 'markers';
  const artwork = isTranscript ? require('../assets/recording-detail/listening.png')
    : isMarkers ? require('../assets/recording-detail/markers.png')
    : require('../assets/recording-detail/summary.png');
  const heading = isTranscript ? (webLibrary ? 'No transcript yet' : 'Read along with your recording')
    : isMarkers ? 'Find the moments that matter' : 'Get the key points';
  const guidance = unavailable ?? (isMarkers ? 'Save the current playback position so you can jump back to it later.'
    : !isTranscript ? 'Create a transcript first. Then turn it into a short summary.'
    : mobile ? (video ? "Review where the video's audio will be sent before starting transcription."
      : 'Review where your audio will be sent before starting transcription.')
    : webLibrary ? 'Your audio stays here until you choose to send it.' : 'Audio is sent to InnoSage when you start transcription.');
  const tight = width <= 340 || height < 660 || fontScale >= 1.3;
  return <View style={{ flexGrow: 1, justifyContent: webLibrary ? 'flex-start' : 'center', alignItems: 'center', paddingVertical: webLibrary ? spacing.sm : spacing.xl }}>
    <Image testID={`recording-${kind}-artwork`} source={artwork} resizeMode="contain" accessible={false} accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants" aria-hidden style={{ width: tight ? 77 : 96, height: tight ? 64 : 80 }} />
    <Text accessibilityRole="header" style={[typography.recordingEmptyHeading, {
      color: palette.onSurface, textAlign: 'center', marginTop: 14,
    }]}>
      {heading}
    </Text>
    {mobile || !isTranscript || onAction ? <Text style={[typography.body, { color: palette.secondary, textAlign: 'center', marginTop: spacing.sm, maxWidth: webLibrary ? 430 : 332 }]}>
      {guidance}
    </Text> : null}
    {onAction ? children : children ? <View style={{ width: '100%', maxWidth: 332, marginTop: spacing.md, gap: spacing.xl }}>
      {children}
    </View> : null}
    {onAction ? <View testID="compact-recording-action" style={{ maxWidth: '100%', marginTop: spacing.xl }}>
      {mobile ? <ActionButton title={actionTitle ?? (isTranscript ? 'Transcribe audio' : 'Go to Transcript')}
        variant="primary" fullWidth={false} disabled={actionDisabled} onPress={onAction} />
        : <RecordingActionButton title={isTranscript ? 'Send audio and transcribe' : 'Go to Transcript'} onPress={onAction}
          variant={isTranscript ? 'primary' : 'outlined'} />}
    </View> : null}
  </View>;
}

export function CompactRecordingPlayer({ title, playing, duration, seek, disabled, onToggle, sourceUri, speed, onSpeed }: {
  title: string; playing: boolean; duration?: number; seek?: Omit<PlaybackSeekProps, 'enabled' | 'label'>;
  disabled: boolean; onToggle: () => void; sourceUri?: string;
  speed?: RecordingSpeed; onSpeed?: (value: RecordingSpeed) => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const stacked = width <= 340 || fontScale >= 1.3;
  const max = seek?.max ?? duration;
  const peaks = useRecordingWaveform(sourceUri);
  const progress = seek && max ? seek.value / max : 0;
  const peak = peaks ? Math.max(0.02, ...peaks) : 1;
  const mobile = speed !== undefined && !!onSpeed;
  const durationLabel = max && Number.isFinite(max) && max > 0 ? formatRecordingTime(Math.max(1, Math.round(max))) : undefined;
  const total = (mobile ? durationLabel : durationLabel?.padStart(5, '0')) ?? '—';
  const currentLabel = formatRecordingTime(seek?.value ?? 0);
  const elapsed = mobile ? currentLabel : currentLabel.padStart(5, '0');
  const timeStyle = [typography.caption, { color: palette.secondary, fontVariant: ['tabular-nums' as const] }];
  return <View testID="compact-recording-player" style={{
    flexDirection: 'row', alignItems: 'center', minHeight: mobile ? 72 : 56,
    marginHorizontal: mobile ? spacing.lg : spacing.xl, marginVertical: mobile ? 6 : 0,
    paddingHorizontal: spacing.sm, gap: mobile ? spacing.xs : spacing.md,
    borderRadius: mobile ? 16 : 10, borderCurve: 'continuous', backgroundColor: palette.surfaceContainerLow,
  }}>
    <PlayButton playing={playing} title={title} disabled={disabled} onPress={onToggle} recording={mobile} />
    <View style={{ flex: 1, minWidth: 0 }}>
      {seek ? <View style={!mobile && !stacked ? { marginBottom: -10 } : undefined}>
        {mobile && peaks ? <View testID="recording-waveform" pointerEvents="none" aria-hidden style={{
          position: 'absolute', top: 0, bottom: 0, start: 6, end: 6, gap: stacked ? 1 : 2,
          flexDirection: 'row', alignItems: 'center',
        }}>
          {peaks.map((value, index) => <View key={index} style={{
            flex: 1, height: 2 + Math.round(28 * value / peak), borderRadius: 2,
            backgroundColor: index / peaks.length <= progress ? palette.primary : palette.secondary,
          }} />)}
        </View> : null}
        <PlaybackSeek {...seek} enabled={!disabled} useRecordingPalette waveform={mobile && !!peaks}
          label={`Playback position for ${title}`} />
      </View> : <View aria-hidden style={{ height: 25, justifyContent: 'center' }}>
        <View style={{ height: 4, backgroundColor: palette.outlineVariant, borderRadius: 2 }} />
      </View>}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: spacing.sm,
        paddingBottom: stacked ? spacing.sm : spacing.xs }} pointerEvents="none">
        <Text accessibilityLabel={`Elapsed ${currentLabel.padStart(5, '0')}`} style={timeStyle}>{elapsed}</Text>
        <Text accessibilityLabel={total === '—' ? 'Duration unavailable' : `Duration ${total}`} style={timeStyle}>{total}</Text>
      </View>
    </View>
    {mobile ? <PlaybackSpeed value={speed} onSelect={onSpeed} disabled={disabled} /> : null}
  </View>;
}
