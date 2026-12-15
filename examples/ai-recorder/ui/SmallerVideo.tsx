import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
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
  const job = useRef<{ cancelled: boolean } | null>(null);
  const didNotShrink = useRef(new Set<number>());
  useEffect(() => () => {
    if (job.current) {
      job.current = null;
      service.cancelSmallerVideo(clip.id);
    }
  }, [clip.id, service]);

  async function create() {
    if (job.current) return;
    const attempt = { cancelled: false };
    job.current = attempt;
    setBusy(true);
    setPercent(0);
    setCancelling(false);
    setError('');
    const timer = setInterval(() => {
      if (job.current) setPercent(service.smallerVideoProgress(clip.id));
    }, 350);
    let copy: InterviewVideo | { error: string };
    try {
      copy = await service.createSmallerVideo(clip.id, profile.bits);
    } catch {
      copy = { error: 'failed' };
    } finally {
      clearInterval(timer);
    }
    if (job.current !== attempt) return;
    job.current = null;
    setBusy(false);

    if ('error' in copy) {
      if (attempt.cancelled || copy.error === 'cancelled') return;
      if (copy.error === 'notSmaller') {
        didNotShrink.current.add(profile.bits);
        const next = profiles.find(p => p.bits < profile.bits && !didNotShrink.current.has(p.bits));
        // Present once per completed job. Selecting a preset never starts a conversion.
        Alert.alert('No copy saved',
          'This setting didn’t reduce the file size. Your original video is unchanged.\n\n' +
          (next ? `“${next.label}” may save space by reducing fine detail.`
            : 'You can still play or share the original from the video screen.'),
          next ? [
            { text: 'Back to settings', style: 'cancel' },
            { text: `Select ${next.label}`, onPress: () => setProfile(next) },
          ] : [{ text: 'OK' }],
          { cancelable: false });
        return;
      }
    } else if (copy.id !== clip.id && isInterviewVideo(copy)) {
      onCreated(copy);
      return;
    }
    setError('Could not create a smaller video. Check device storage and try again. The original is unchanged.');
  }
  const body = [typography.body, { color: palette.onSurfaceVariant }];
  return <DetailShell title="Create a smaller video" backLabel="Back to video" compactBack onBack={close} backDisabled={busy}>
    <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
      {clip.sizeBytes ? <Text style={body}>Original · {videoSize(clip.sizeBytes)}</Text> : null}
      <Text style={body}>If the MP4 is smaller, Recorder saves it as a separate video in your Library. The original stays unchanged.</Text>
      {busy ? <>
        <Text accessibilityLiveRegion="polite" style={[typography.title, { color: palette.onSurface }]}>
          {cancelling ? 'Cancelling…' : percent === 100 ? 'Saving to Library…' : 'Creating smaller video · ' + percent + '%'}
        </Text>
        <Text style={body}>Keep Recorder open. Processing stays on this device.</Text>
        <ActionButton title="Cancel conversion" variant="outlined" disabled={cancelling || percent === 100}
          onPress={() => {
            if (!job.current || job.current.cancelled) return;
            job.current.cancelled = true;
            setCancelling(true);
            service.cancelSmallerVideo(clip.id);
          }} />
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
