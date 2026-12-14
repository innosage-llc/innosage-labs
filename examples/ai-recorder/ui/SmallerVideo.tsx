import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { ActionButton } from './ActionButton';
import { ChoiceMark } from './device-voice/ChoiceMark';
import { DetailShell } from './DetailShell';
import type { SavedVideoService } from './InterviewDetail';
import { isInterviewVideo, type InterviewVideo } from './interviewLibraryModel';
import { useTheme } from './theme';

const profiles = [
  { label: 'Higher detail', bits: 2.5, hint: 'Preserves more detail in a larger file.' },
  { label: 'Balanced', bits: 2, hint: 'Keeps the full duration and resolution.' },
  { label: 'Smaller file', bits: 1.5, hint: 'Reduces fine detail to save more space.' },
];

export function videoSize(bytes: number) {
  return bytes < 1e6 ? Math.ceil(bytes / 1000) + ' KB' : (bytes / 1e6).toFixed(1) + ' MB';
}

export function SmallerVideo({ clip, service, close, onCreated, busy, setBusy }: {
  clip: InterviewVideo; service: SavedVideoService; close(): void; onCreated(copy: InterviewVideo): void;
  busy: boolean; setBusy(value: boolean): void;
}) {
  const { palette, typography, spacing } = useTheme();
  const [profile, setProfile] = useState(profiles[1]);
  const [error, setError] = useState('');
  const [percent, setPercent] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const job = useRef(false);
  useEffect(() => () => {
    if (job.current) {
      job.current = false;
      service.cancelSmallerVideo(clip.id);
    }
  }, [clip.id, service]);

  async function create() {
    if (job.current) return;
    job.current = true;
    setBusy(true);
    setPercent(0);
    setCancelling(false);
    setError('');
    const timer = setInterval(() => {
      if (job.current) setPercent(service.smallerVideoProgress(clip.id));
    }, 350);
    try {
      const copy = await service.createSmallerVideo(clip.id, profile.bits);
      if (!job.current) return;
      if ('error' in copy) {
        if (copy.error === 'cancelled') return;
        if (copy.error === 'notSmaller') {
          setError('This setting did not reduce the file size. No copy was saved.');
          return;
        }
        throw new Error();
      }
      if (copy.id === clip.id || !isInterviewVideo(copy)) throw new Error();
      onCreated(copy);
    } catch {
      if (job.current) setError('Could not create a smaller video. Check device storage and try again. The original is unchanged.');
    } finally {
      clearInterval(timer);
      if (job.current) setBusy(false);
      job.current = false;
    }
  }
  const body = [typography.body, { color: palette.onSurfaceVariant }];
  return <DetailShell title="Create a smaller video" backLabel="Back to video" compactBack onBack={close} backDisabled={busy}>
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
      {clip.sizeBytes ? <Text style={body}>Original · {videoSize(clip.sizeBytes)}</Text> : null}
      <Text style={body}>The new MP4 will appear as a separate recording in your Library. The original stays unchanged.</Text>
      {busy ? <>
        <Text accessibilityLiveRegion="polite" style={[typography.title, { color: palette.onSurface }]}>
          {cancelling ? 'Cancelling…' : percent === 100 ? 'Saving to Library…' : 'Creating smaller video · ' + percent + '%'}
        </Text>
        <Text style={body}>Keep Recorder open. Processing stays on this device.</Text>
        <ActionButton title="Cancel conversion" variant="outlined" disabled={cancelling || percent === 100}
          onPress={() => { setCancelling(true); service.cancelSmallerVideo(clip.id); }} />
      </> : <>
        <Text accessibilityRole="header" style={[typography.title, { color: palette.onSurface }]}>Video quality</Text>
        <View accessibilityRole="radiogroup" style={{ gap: spacing.xs }}>
          {profiles.map(option => <Pressable key={option.label} accessibilityRole="radio" accessibilityLabel={option.label}
            accessibilityState={{ checked: option === profile }} onPress={() => { setProfile(option); setError(''); }}
            style={({ pressed }) => ({
              flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 48,
              paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: spacing.sm,
              backgroundColor: option === profile || pressed ? palette.surface : palette.background,
            })}>
            <Text style={[typography.body, { color: palette.onSurface, flex: 1 }]}>{option.label}</Text>
            <View importantForAccessibility="no-hide-descendants" pointerEvents="none">
              <ChoiceMark selected={option === profile} enabled />
            </View>
          </Pressable>)}
        </View>
        <Text style={body}>{profile.hint} Processed on this device.</Text>
        {error ? <Text accessibilityRole="alert" style={[typography.body, { color: palette.onErrorContainer }]}>{error}</Text> : null}
        <ActionButton title="Create smaller video" variant="primary" onPress={() => { void create(); }} />
        <ActionButton title="Cancel" variant="text" onPress={close} />
      </>}
    </ScrollView>
  </DetailShell>;
}
