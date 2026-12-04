import { useImperativeHandle, useMemo, useRef, type Ref } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { ActionButton } from './ActionButton';
import { LibraryDisclosure } from './LibraryDisclosure';
import { LibraryRecordingIcon, libraryTileSize } from './library-icons';
import type { CapturePhase } from './navigation';
import { RecorderGlyph } from './RecorderGlyph';
import { libraryRecordingMetadata, recordingDate, recordingDayLabel, type RecordingSummary } from './recording-display';
import { useTheme } from './theme';

type LibraryItem =
  | { kind: 'day'; key: string; date: Date | undefined }
  | { kind: 'recording'; key: string; recording: RecordingSummary };

// WebM is also used by the browser's audio recorder.
const videoFilename = /\.(mp4|mov|m4v)$/i;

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
  const secondaryInk = palette.secondary;
  const secondaryText = [typography.dayLabel, styles.secondaryText, { color: secondaryInk }];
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
              {Platform.OS === 'web' ? 'No recordings yet' : 'Your recordings live here'}
            </Text>
            <Text style={[typography.body, { color: palette.muted }]}>
              {Platform.OS === 'web'
                ? 'Record a meeting in this browser to find it here.'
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
              style={[secondaryText, {
                paddingTop: index === 0 ? spacing.lg : spacing.xl, paddingBottom: spacing.xs,
              }]}
            >
              {recordingDayLabel(item.date, today)}
            </Text>
          );
        }

        const { uri, label, hasSavedTranscript } = item.recording;
        const { title, time, duration } = libraryRecordingMetadata(item.recording);
        const video = videoFilename.test(label.trim()) || videoFilename.test(uri);
        const highlighted = uri === highlightedUri;
        const metadata = ([
          highlighted
            ? { key: 'status', glyph: undefined, value: 'Just saved', label: undefined }
            : { key: 'time', glyph: 'recording_clock' as const, value: time, label: 'Recorded at' },
          { key: 'duration', glyph: 'audio_note' as const, value: duration, label: video ? 'Duration' : 'Audio duration' },
        ] as const).filter(({ value }) => value !== undefined);
        const nextItem = data[index + 1];
        const showIosSeparator = ios && !highlighted && nextItem?.kind === 'recording';

        return (
          <View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[
                label,
                video ? 'Video recording' : undefined,
                ...metadata.map(({ label: prefix, value }) => prefix ? `${prefix} ${value}` : value),
                hasSavedTranscript ? 'Transcript saved' : undefined,
              ].filter(Boolean).join(', ')}
              accessibilityHint="Opens recording details"
              accessibilityState={{ disabled }}
              disabled={disabled}
              onPress={() => onOpenRecording(uri)}
              android_ripple={{ color: palette.surfaceContainerHighest }}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.md,
                minHeight: 68,
                paddingHorizontal: spacing.lg,
                paddingVertical: 10,
                borderRadius: spacing.md,
                borderCurve: 'continuous',
                backgroundColor: pressed ? palette.surfaceContainerHigh : highlighted ? palette.surfaceContainerLow : undefined,
                overflow: 'hidden',
              })}
            >
              <LibraryRecordingIcon video={video} />
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  textBreakStrategy="simple"
                  style={[styles.recordingTitle, { color: palette.onSurface }]}
                >
                  {title}
                </Text>
                {metadata.length > 0 ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.md, rowGap: spacing.xs }}>
                    {metadata.map(({ key, glyph, value }) => (
                      <View key={key} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs, maxWidth: '100%', flexShrink: 0 }}>
                        {glyph ? (
                          <View pointerEvents="none" accessible={false} aria-hidden>
                            <RecorderGlyph name={glyph} color={secondaryInk} />
                          </View>
                        ) : null}
                        <Text accessibilityLiveRegion={key === 'status' ? 'polite' : undefined} style={[secondaryText, styles.metadataValue]}>
                          {value}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                {hasSavedTranscript ? (
                  <Text style={[typography.caption, { color: secondaryInk, fontWeight: '500' }]}>
                    Transcript saved
                  </Text>
                ) : null}
              </View>
              {ios ? (
                <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants" style={{ alignSelf: 'center' }}>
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
                  marginStart: spacing.lg + libraryTileSize + spacing.md,
                }}
              />
            ) : null}
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  recordingTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '500',
    includeFontPadding: false,
  },
  secondaryText: {
    fontVariant: ['tabular-nums'],
    includeFontPadding: false,
  },
  metadataValue: {
    flexShrink: 1,
  },
});
