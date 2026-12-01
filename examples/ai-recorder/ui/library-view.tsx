import { useImperativeHandle, useMemo, useRef, type Ref } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { ActionButton } from './ActionButton';
import { LibraryDisclosure } from './LibraryDisclosure';
import { LibraryAudioIcon } from './library-icons';
import type { CapturePhase } from './navigation';
import { RecorderGlyph } from './RecorderGlyph';
import { knownRecordingDuration, recordingDate, recordingDayLabel, recordingRowText, type RecordingSummary } from './recording-display';
import { useTheme } from './theme';

type LibraryItem =
  | { kind: 'day'; key: string; date: Date | undefined }
  | { kind: 'recording'; key: string; recording: RecordingSummary };

export type LibraryViewHandle = {
  /** Scrolls toward the URI and returns true once its row is visible. */
  locateRecording: (uri: string) => boolean;
};

export type LibraryViewProps = {
  ref?: Ref<LibraryViewHandle>;
  recordings: readonly RecordingSummary[];
  phase: CapturePhase;
  /** Most recently saved capture during the Record-to-Library handoff. */
  highlightedUri?: string;
  importAction?: { onPress: () => void; disabled: boolean; importing: boolean };
  onVisibleRecordingsChange?: (uris: string[]) => void;
  onOpenRecording: (uri: string) => void;
};

function groupByDay(recordings: readonly RecordingSummary[]): LibraryItem[] {
  const sorted = recordings
    .map(recording => ({ recording, date: recordingDate(recording.createdAt) }))
    .sort((a, b) => (b.date?.getTime() ?? -Infinity) - (a.date?.getTime() ?? -Infinity));
  const items: LibraryItem[] = [];
  let previousDay: string | undefined;

  for (const { recording, date } of sorted) {
    const day = date?.toDateString() ?? 'unknown';
    if (day !== previousDay) {
      items.push({ kind: 'day', key: `day:${day}`, date });
      previousDay = day;
    }
    items.push({ kind: 'recording', key: `recording:${recording.uri}`, recording });
  }

  return items;
}

export function LibraryView({
  ref, recordings, phase, highlightedUri, importAction, onVisibleRecordingsChange, onOpenRecording,
}: LibraryViewProps) {
  const { palette, spacing, typography } = useTheme();
  const { fontScale } = useWindowDimensions();
  const ios = Platform.OS === 'ios';
  const largeText = fontScale >= 1.3;
  const data = useMemo(() => groupByDay(recordings), [recordings]);
  const today = new Date();
  const list = useRef<FlatList<LibraryItem>>(null);
  const listReady = useRef(false);
  const visibleUris = useRef(new Set<string>());
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: { item: LibraryItem }[] }) => {
    const next = viewableItems.flatMap(({ item }) => item.kind === 'recording' ? [item.recording.uri] : []);
    if (visibleUris.current.size === next.length && next.every(uri => visibleUris.current.has(uri))) return;
    visibleUris.current = new Set(next);
    onVisibleRecordingsChange?.(next);
  }).current;
  const disabled = phase !== 'idle';

  useImperativeHandle(ref, () => ({
    locateRecording(uri) {
      if (!listReady.current || !list.current) return false;
      const index = data.findIndex(item => item.kind === 'recording' && item.recording.uri === uri);
      if (index < 0) return false;
      if (visibleUris.current.has(uri)) return true;
      list.current.scrollToIndex({ index, animated: false, viewPosition: 0 });
      return false;
    },
  }), [data]);

  return (
    <FlatList
      ref={list}
      style={{ flex: 1 }}
      data={data}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg }}
      keyExtractor={item => item.key}
      onLayout={() => { listReady.current = true; }}
      onViewableItemsChanged={onViewableItemsChanged}
      onScrollToIndexFailed={({ index, averageItemLength }) => {
        list.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
      }}
      ListEmptyComponent={
        ios && importAction ? (
          <View style={{ paddingTop: spacing.xxxl, paddingHorizontal: spacing.md, alignItems: 'center', gap: spacing.md }}>
            <Text accessibilityRole="header" style={[typography.heading, { color: palette.onSurface, textAlign: 'center' }]}>
              Your recordings live here
            </Text>
            <Text style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>
              Import an M4A audio file, or go to Record to make your first recording.
            </Text>
            <View style={{ marginTop: spacing.sm, alignSelf: largeText ? 'stretch' : 'center' }}>
              <ActionButton
                title={importAction.importing ? 'Importing audio…' : 'Import audio'}
                accessibilityLabel={importAction.importing ? 'Importing audio' : 'Import audio'}
                icon="download"
                variant="primary"
                fullWidth={largeText}
                disabled={importAction.disabled}
                onPress={importAction.onPress}
              />
            </View>
          </View>
        ) : (
          <View style={{ paddingTop: spacing.xxl, gap: spacing.sm }}>
            <Text accessibilityRole="header" style={[typography.heading, { color: palette.text }]}>
              {Platform.OS === 'web' ? 'Library preview' : 'Your recordings live here'}
            </Text>
            <Text style={[typography.body, { color: palette.muted }]}>
              {Platform.OS === 'web'
                ? 'Open Recorder on Android or iOS to access recordings stored on that phone.'
                : 'Make a recording or import an M4A file. Playback and transcript choices stay on this device.'}
            </Text>
          </View>
        )
      }
      renderItem={({ item, index }) => {
        if (item.kind === 'day') {
          return (
            <Text
              accessibilityRole="header"
              style={[typography.dayLabel, {
                color: palette.onSurfaceVariant, fontWeight: '600', paddingTop: spacing.lg, paddingBottom: spacing.sm,
              }]}
            >
              {recordingDayLabel(item.date, today)}
            </Text>
          );
        }

        const { label, uri, createdAt, durationSeconds, hasSavedTranscript } = item.recording;
        const { title, time } = recordingRowText(label, recordingDate(createdAt));
        const duration = knownRecordingDuration(durationSeconds);
        const metadata = [time, duration].filter(Boolean);
        const highlighted = uri === highlightedUri;
        const status = highlighted ? 'Just saved' : undefined;
        const transcriptSaved = ios && Boolean(hasSavedTranscript);
        const primaryInk = highlighted ? palette.onSecondaryContainer : palette.onSurface;
        const secondaryInk = highlighted ? palette.onSecondaryContainer : palette.onSurfaceVariant;
        const nextItem = data[index + 1];
        const showIosSeparator = ios && !highlighted && nextItem?.kind === 'recording';

        return (
          <View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[title, ...metadata, transcriptSaved ? 'Transcript saved' : undefined, status].filter(Boolean).join(', ')}
              accessibilityHint="Opens recording details"
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={() => onOpenRecording(uri)}
              android_ripple={{ color: palette.surfaceContainerHighest }}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: ios ? 'center' : 'flex-start',
                gap: spacing.md,
                minHeight: ios ? 56 : 48,
                paddingHorizontal: ios ? spacing.sm : spacing.md,
                paddingVertical: ios ? spacing.md : spacing.sm,
                borderRadius: spacing.md,
                borderCurve: 'continuous',
                backgroundColor: highlighted ? palette.secondaryContainer : pressed ? palette.surfaceContainerHigh : undefined,
                overflow: 'hidden',
              })}
            >
              <LibraryAudioIcon highlighted={highlighted} />
              <View style={{ flex: 1, minWidth: 0, gap: spacing.xs }}>
                <Text
                  textBreakStrategy="simple"
                  style={[
                    typography.heading,
                    { color: primaryInk, fontWeight: '500' },
                  ]}
                >
                  {title}
                </Text>
                {metadata.length > 0 ? ios ? (
                  <Text
                    style={[
                      typography.dayLabel,
                      {
                        color: secondaryInk,
                        fontVariant: ['tabular-nums'],
                      },
                    ]}
                  >
                    {metadata.join(' · ')}
                  </Text>
                ) : (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.sm, rowGap: spacing.xs }}>
                    {time ? (
                      <Text
                        style={[
                          typography.caption,
                          {
                            color: secondaryInk,
                            fontVariant: ['tabular-nums'],
                            flexShrink: 1,
                            maxWidth: '100%',
                          },
                        ]}
                      >
                        {time}
                      </Text>
                    ) : null}
                    {duration ? (
                      <Text
                        style={[
                          typography.caption,
                          {
                            color: secondaryInk,
                            fontVariant: ['tabular-nums'],
                            marginLeft: 'auto',
                            flexShrink: 0,
                            maxWidth: '100%',
                            textAlign: 'right',
                          },
                        ]}
                      >
                        {duration}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
                {transcriptSaved ? (
                  <Text style={[typography.caption, { color: secondaryInk, fontWeight: '500' }]}>
                    Transcript saved
                  </Text>
                ) : null}
                {status ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
                    <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
                      <RecorderGlyph name="check" color={palette.onSecondaryContainer} />
                    </View>
                    <Text accessibilityLiveRegion="polite" style={[typography.caption, { color: palette.onSecondaryContainer, fontWeight: '600', flexShrink: 1 }]}>
                      {status}
                    </Text>
                  </View>
                ) : null}
              </View>
              {ios ? (
                <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
                  <LibraryDisclosure color={secondaryInk} />
                </View>
              ) : null}
            </Pressable>
            {showIosSeparator ? (
              <View
                pointerEvents="none"
                style={{
                  height: StyleSheet.hairlineWidth,
                  backgroundColor: palette.outlineVariant,
                  marginStart: spacing.sm + 40 + spacing.md,
                }}
              />
            ) : null}
          </View>
        );
      }}
    />
  );
}
