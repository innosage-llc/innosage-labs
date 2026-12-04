import { playReviewedExcerpt } from './reviewedExcerpt';
import type { SpeakerResult } from './transcriptCompletion';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Platform } from 'react-native';
import { SettingsRow } from './ui/SettingsRow';
import { DeviceProfileManager } from './ui/device-voice/DeviceProfileManager';
import { DeviceMatchNotice, DeviceSpeakerTurns } from './ui/device-voice/DeviceSpeakerTurns';
import { discardExcerpt, deviceProfilesEnabled, localMeetingKey, localProfileOwner, localProfiles, type DeviceProfile } from './DeviceVoice';
import { deviceReaderAccess } from './deviceSpeakerMeeting';
import type { RecordingSummary } from './ui/recording-display';
import type { ProOperation } from './ProClient';
import { voiceService } from './DeviceVoiceNative';
import { services } from './ServiceConfig';

function useLocalOwner() {
  // undefined means the app is covered or the foreground account check is pending.
  const [owner, setOwner] = useState<Awaited<ReturnType<typeof localProfileOwner>> | null>();
  useEffect(() => {
    let generation = 0;
    function refresh() {
      const request = ++generation;
      setOwner(undefined);
      if (AppState.currentState !== 'background' && AppState.currentState !== 'inactive') {
        void localProfileOwner().then(scope => { if (generation === request) setOwner(scope ?? null); })
          .catch(() => { if (generation === request) setOwner(null); });
      }
    }
    refresh();
    const sub = AppState.addEventListener('change', refresh);
    return () => { ++generation; sub.remove(); };
  }, []);
  return owner;
}

export function DeviceVoiceSettings({ recordings, busy, onOpen }: { recordings: readonly RecordingSummary[]; busy: boolean; onOpen?: () => void }) {
  const identity = useLocalOwner();
  const owner = identity?.scope;
  const [openOwner, setOpenOwner] = useState<string>();
  const store = useMemo(() => openOwner ? localProfiles(openOwner) : undefined, [openOwner]);
  useEffect(() => {
    if (identity !== undefined && openOwner && owner !== openOwner) setOpenOwner(undefined);
  }, [identity, owner, openOwner]);
  if (!deviceProfilesEnabled || !voiceService) return null;
  const clips = recordings.filter(r => r.durationSeconds !== undefined && r.durationSeconds >= 2 && r.durationSeconds <= 30);
  const localDevice = Platform.OS === 'web' ? 'this device' : 'this phone';
  return <>
    <SettingsRow title="Voice profiles" value={owner ? `On ${localDevice}` : identity ? 'Set up ' + services[identity.realm].label + ' Pro first' : 'Choose an InnoSage Pro service'} disclosure={!!owner}
      disabled={busy || !owner} onPress={() => { if (owner) { onOpen?.(); setOpenOwner(owner); } }} />
    {openOwner && store ? <DeviceProfileManager key={openOwner} visible={owner === openOwner}
      clips={clips} onList={store.list} onEnroll={store.enroll} onAddSample={store.addSample}
      onDelete={store.remove} onClose={() => setOpenOwner(undefined)} /> : null}
  </>;
}

type ReaderProps = { operation?: ProOperation; restoring: boolean; recordingName: string; uri: string;
  speakers?: SpeakerResult; original: string; hasSavedEdit: boolean; children: ReactNode;
  renderTimestamp?: (start?: string, end?: string) => ReactNode; pauseRecording?: () => void };

export function DeviceVoiceReader({ operation, restoring, recordingName, uri, speakers, original, hasSavedEdit, children, renderTimestamp, pauseRecording }: ReaderProps) {
  const identity = useLocalOwner();
  const owner = identity?.scope;
  const lastLearning = useRef<{ key: string; speaker: string; id: string; token: string } | null>(null);
  const access = useMemo(() => deviceReaderAccess(operation, identity?.realm, identity?.account ?? null, restoring || identity === undefined, original, speakers, voiceService),
    [operation, identity, restoring, original, speakers]);
  const key = useMemo(() => access.meeting ? localMeetingKey(access.operation, recordingName, original, access.numbered) : undefined,
    [access, recordingName, original]);
  const store = useMemo(() => access.scope && owner ? localProfiles(owner) : undefined, [access.scope, owner]);
  const [data, setData] = useState<{ key: string; profiles: DeviceProfile[]; labels: Record<string, string> }>();
  const [failedKey, setFailedKey] = useState<string>();
  useEffect(() => {
    let active = true;
    setData(undefined); setFailedKey(undefined);
    if (key && store) void Promise.all([store.list(), store.assignments(key)])
      .then(([profiles, labels]) => { if (active) setData({ key, profiles, labels }); })
      .catch(() => { if (active) setFailedKey(key); });
    return () => { active = false; };
  }, [key, store]);
  if (!access.meeting || !key || !store || data?.key !== key) {
    const localDevice = Platform.OS === 'web' ? 'this device' : 'this phone';
    const message = access.message ?? (key && failedKey === key
      ? `Could not open the voice profiles on ${localDevice}. Reopen the transcript to try again.` : 'Opening voice profiles…');
    return <><DeviceMatchNotice message={message} />{children}</>;
  }
  const { meeting } = access;
  const plan = speakers?.localMatch;
  return <DeviceSpeakerTurns key={key} turns={meeting.turns} profiles={data.profiles} assignments={data.labels}
    windows={plan?.windows} renderTimestamp={renderTimestamp}
    onPreviewSample={plan ? async (w, signal) => {
      pauseRecording?.();
      const audio = await store.excerptAudio(uri, plan, w);
      try { await playReviewedExcerpt(audio, signal); } finally { discardExcerpt(audio); }
    } : undefined}
    onCreateAndAssign={plan ? async (w, name, consent) => {
      if (!meeting.turns.some(row => row.speakerId === w.speaker)) throw new Error('Speaker unavailable.');
      const created = await store.createAndAssign(key, uri, plan, w, name, consent);
      setData(current => current?.key === key ? {
        ...current, profiles: [...current.profiles, created], labels: { ...current.labels, [w.speaker]: created.id },
      } : current);
    } : undefined}
    onAddReviewedSample={plan ? (w, id, consent) => store.addExcerpt(uri, plan, w, id, consent) : undefined}
    savedEdit={hasSavedEdit ? children : undefined}
    onUndoSamples={async (speaker, id) => {
      const action = lastLearning.current;
      if (!action || action.key !== key || action.speaker !== speaker || action.id !== id) throw new Error('Learning action expired.');
      const count = await store.undoSamples(key, speaker, id, action.token);
      lastLearning.current = null;
      return count;
    }}
    onMatch={plan ? ids => store.match(uri, plan, ids) : undefined} onAssign={async (speaker, id, learn = false) => {
      if (!meeting.turns.some(row => row.speakerId === speaker)) throw new Error('Speaker unavailable.');
      if (learn && id && plan?.windows.some(w => w.speaker === speaker)) {
        const token = await store.beginLearning(key, speaker, id);
        setData(current => current?.key === key ? { ...current, labels: { ...current.labels, [speaker]: id },
          profiles: current.profiles.map(p => p.id === id ? { ...p, learningConsent: true } : p),
        } : current);
        lastLearning.current = { key, speaker, id, token };
        try { return await store.learn(key, speaker, id, uri, plan, token); }
        catch { return 'learning_failed' as const; }
      }
      await store.assign(key, speaker, id);
      const labels = await store.assignments(key);
      setData(current => current?.key === key ? { ...current, labels } : current);
    }} />;
}
