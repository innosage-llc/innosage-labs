import { useEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import {
  Alert, AppState, Image, Linking, Modal, PermissionsAndroid, Pressable, ScrollView, StatusBar,
  StyleSheet, Text, View, useWindowDimensions, type ViewProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { ActionButton } from './ActionButton';
import { DetailShell } from './DetailShell';
import { RecorderGlyph } from './RecorderGlyph';
import { formatRecordingTime, recordingTimeLabel } from './recording-display';
import { useTheme } from './theme';
import type { InterviewVideoControls } from './interview-video';
import { isInterviewVideo, mergeInterviews, type InterviewVideo } from './interviewLibraryModel';
import { sensorGestureIsCurrent, type CaptureInterlock, type SensorGesture } from './interviewCaptureGuard';

type Snapshot = {
  phase: 'idle' | 'recording' | 'saving';
  sensorEpoch: number;
  elapsedMs: number;
  camera: string;
  mic: string;
  preview: boolean;
  cameraBusy: boolean;
  note: string;
  canRetry: boolean;
  committedId: string | null;
  committedDurationMs: number;
};

type InterviewModule = {
  addListener(event: 'captureChanged', listener: (value: Snapshot) => void): { remove(): void };
  enabled: boolean;
  snapshot(): Promise<Snapshot | null>;
  pauseCamera(): Promise<void>;
  leaveVideoMode(): Promise<void>;
  start(mic: boolean, epoch: number): Promise<void>;
  setMicrophone(on: boolean, epoch: number): Promise<void>;
  stop(): Promise<void>;
  retrySave(): Promise<void>;
  listVideos(): Promise<InterviewVideo[]>;
  videoPoster(id: string): Promise<string | null>;
  playVideo(id: string): Promise<boolean>;
  shareVideo(id: string): Promise<boolean>;
  savedVideoUri(id: string): Promise<string | null>;
};

type PreviewHandle = { openCamera(epoch: number): Promise<void> };
const native = requireOptionalNativeModule<InterviewModule>('RecorderInterview');
const AndroidCameraPreview = native?.enabled
  ? requireNativeView<ViewProps & { ref?: Ref<PreviewHandle> }>('RecorderInterview')
  : null;

const initial: Snapshot = {
  phase: 'idle', sensorEpoch: 0, elapsedMs: 0, camera: 'Off', mic: 'Off', preview: false,
  cameraBusy: false, note: '', canRetry: false, committedId: null, committedDurationMs: 0,
};
const cam = PermissionsAndroid.PERMISSIONS.CAMERA;
const mic = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;

export function useInterviewVideo(enabled: boolean, beforeStart: () => void, interlock: CaptureInterlock,
  onCommitted: (video: InterviewVideo) => void): InterviewVideoControls | undefined {
  const { palette, spacing, typography } = useTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [selected, setSelected] = useState(false);
  const [snapshot, setSnapshot] = useState(initial);
  const [videos, setVideos] = useState<InterviewVideo[]>([]);
  const [readyMic, setReadyMic] = useState(true);
  const [inFlight, setInFlight] = useState(false);
  const [notice, setNotice] = useState('');
  const [cameraSettings, setCameraSettings] = useState(false);
  const [terminalFailure, setTerminalFailure] = useState(false);
  const busy = useRef(false);
  const view = useRef<PreviewHandle>(null);
  const autoOpen = useRef<SensorGesture | null>(null);
  const [previewLaidOut, setPreviewLaidOut] = useState(false);
  const appEpoch = useRef(0);
  const latestSnapshot = useRef(initial);
  const claim = useRef<symbol | null>(null);
  const eligibility = useRef(enabled);
  eligibility.current = enabled;
  const onSaved = useRef(onCommitted);
  onSaved.current = onCommitted;
  const ownRecording = useRef(false);
  const seenExport = useRef<string | null>(null);
  const confirming = useRef(false);

  useEffect(() => {
    if (!native?.enabled) return undefined;
    const service = native;
    let mounted = true;
    let nativeEvent = 0;
    const refresh = () => {
      void service.listVideos().then(entries => {
        if (mounted) setVideos(current => mergeInterviews(current, entries));
      }).catch(() => {});
    };
    const apply = (value: Snapshot) => {
      if (!mounted) return;
      const previous = latestSnapshot.current;
      latestSnapshot.current = value;
      setSnapshot(value);
      if (value.committedId && value.committedId !== seenExport.current) {
        seenExport.current = value.committedId;
        const clip: InterviewVideo = {
          id: value.committedId, createdAt: Date.now(), durationMs: value.committedDurationMs,
        };
        if (isInterviewVideo(clip)) {
          setVideos(items => mergeInterviews(items, [clip]));
          refresh();
          if (ownRecording.current) {
            ownRecording.current = false;
            releaseClaim();
            confirming.current = false;
            setTerminalFailure(false);
            setNotice('');
            setReadyMic(true);
            setSelected(false);
            setPreviewLaidOut(false);
            onSaved.current(clip);
          }
        }
      } else if (ownRecording.current && previous.phase !== 'idle' && value.phase === 'idle' && !value.canRetry) {
        // An irrecoverable failure never becomes a successful Library handoff.
        setTerminalFailure(true);
      }
      if (value.canRetry && eligibility.current && claim.current === null) {
        // A stopped take can survive process restart; reopening this screen never restarts sensors.
        claim.current = interlock.tryClaim();
        if (claim.current !== null) {
          ownRecording.current = true;
          setSelected(true);
        }
      }
    };
    const subscription = native.addListener('captureChanged', value => {
      nativeEvent++;
      apply(value);
    });
    void service.snapshot().then(value => { if (value && nativeEvent === 0) apply(value); }).catch(() => {});
    refresh();
    const appState = AppState.addEventListener('change', next => {
      if (next === 'background' || next === 'inactive') {
        appEpoch.current++;
        autoOpen.current = null;
      }
      if (next === 'active') refresh();
    });
    return () => {
      mounted = false;
      autoOpen.current = null;
      releaseClaim();
      subscription.remove();
      appState.remove();
      void service.leaveVideoMode().catch(() => {});
    };
  }, [interlock]);

  useEffect(() => {
    if (enabled && snapshot.canRetry && claim.current === null) {
      claim.current = interlock.tryClaim();
      if (claim.current !== null) {
        ownRecording.current = true;
        setSelected(true);
      }
    }
    if (!enabled && snapshot.phase === 'idle' && !snapshot.canRetry) {
      autoOpen.current = null;
      setSelected(false);
      setPreviewLaidOut(false);
      setReadyMic(true);
      setNotice('');
    }
  }, [enabled, snapshot.phase, snapshot.canRetry, interlock]);

  useEffect(() => {
    if (!enabled || !selected || !previewLaidOut || inFlight || busy.current || !view.current) return;
    const gesture = autoOpen.current;
    if (!gesture) return;
    autoOpen.current = null;
    if (gestureIsCurrent(gesture)) {
      const preview = view.current;
      command(() => preview.openCamera(gesture.nativeEpoch));
    }
  }, [enabled, selected, previewLaidOut, inFlight, snapshot.sensorEpoch]);

  if (!native?.enabled || !AndroidCameraPreview) return undefined;
  const service = native;
  const live = snapshot.phase === 'recording';
  const saving = snapshot.phase === 'saving';
  const recovering = snapshot.canRetry || terminalFailure;
  const visible = selected && enabled;
  const wide = width > height;
  const cameraClosing = snapshot.camera === 'Closing…';
  const cameraOff = snapshot.camera === 'Off';
  const micOn = snapshot.mic === 'On' || snapshot.mic === 'Starting';
  const micClosing = snapshot.mic === 'Closing';

  function command(work: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setInFlight(true);
    setNotice('');
    void work().catch(() => setNotice('That action could not be completed. Try again.')).finally(() => {
      busy.current = false;
      setInFlight(false);
    });
  }

  function currentGesture(): SensorGesture {
    return { nativeEpoch: latestSnapshot.current.sensorEpoch, appEpoch: appEpoch.current };
  }

  function gestureIsCurrent(gesture: SensorGesture) {
    return eligibility.current && sensorGestureIsCurrent(gesture, currentGesture(), AppState.currentState === 'active');
  }

  function releaseClaim(expected = claim.current) {
    if (expected === null) return;
    interlock.release(expected);
    if (claim.current === expected) claim.current = null;
  }

  function leave() {
    if (latestSnapshot.current.phase !== 'idle' || latestSnapshot.current.canRetry) return;
    appEpoch.current++;
    const owned = claim.current;
    autoOpen.current = null;
    setPreviewLaidOut(false);
    ownRecording.current = false;
    setSelected(false);
    setReadyMic(true);
    setNotice('');
    setTerminalFailure(false);
    setCameraSettings(false);
    void service.leaveVideoMode().catch(() => {}).finally(() => releaseClaim(owned));
  }

  function stop() {
    command(() => service.stop());
  }

  function back() {
    const state = latestSnapshot.current;
    if (state.phase === 'saving' || state.canRetry) return; // retain pending sources; no accidental discard
    if (state.phase === 'idle') { leave(); return; }
    if (confirming.current) return;
    confirming.current = true;
    Alert.alert('End recording?', 'Recording continues until you stop. The take saves to Library on this device.', [
      { text: 'Keep recording', style: 'cancel', onPress: () => { confirming.current = false; } },
      { text: 'Stop & save', onPress: () => { confirming.current = false; stop(); } },
    ], { cancelable: true, onDismiss: () => { confirming.current = false; } });
  }

  async function allowCamera() {
    if (await PermissionsAndroid.check(cam)) {
      setCameraSettings(false);
      return true;
    }
    const answer = await PermissionsAndroid.request(cam);
    setCameraSettings(answer === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN);
    if (answer !== PermissionsAndroid.RESULTS.GRANTED) {
      setNotice('Camera not available. You can still record audio only.');
      return false;
    }
    return true;
  }

  function addCamera() {
    if (!enabled || selected) return;
    command(async () => {
      claim.current = interlock.tryClaim();
      if (claim.current === null) return;
      let keep = false;
      try {
        if (latestSnapshot.current.canRetry) {
          ownRecording.current = true;
          setSelected(true);
          keep = true;
          return;
        }
        const gesture = currentGesture();
        if (!(await allowCamera())) return;
        if (!gestureIsCurrent(gesture)) {
          setNotice('Permission is ready. Tap Add camera again when ready.');
          return;
        }
        autoOpen.current = gesture;
        setPreviewLaidOut(false);
        setSelected(true);
        keep = true;
      } finally {
        if (!keep) releaseClaim();
      }
    });
  }

  function cameraAction() {
    if (!enabled || snapshot.cameraBusy || saving || recovering) return;
    if (!cameraOff) { command(() => service.pauseCamera()); return; }
    command(async () => {
      const gesture = currentGesture();
      if (!(await allowCamera()) || !gestureIsCurrent(gesture)) return;
      await view.current?.openCamera(gesture.nativeEpoch);
    });
  }

  function microphoneAction() {
    if (!live) { setReadyMic(value => !value); return; }
    command(async () => {
      const gesture = currentGesture();
      if (!micOn && !(await PermissionsAndroid.check(mic)) &&
          (await PermissionsAndroid.request(mic)) !== PermissionsAndroid.RESULTS.GRANTED) {
        setNotice('Microphone not available. The interview stays muted.');
        return;
      }
      if (!micOn && !gestureIsCurrent(gesture)) return;
      await service.setMicrophone(!micOn, gesture.nativeEpoch);
    });
  }

  function pressRecord() {
    if (live) { stop(); return; }
    if (!snapshot.preview || !enabled || snapshot.cameraBusy || saving || recovering) return;
    command(async () => {
      const gesture = currentGesture();
      if (claim.current === null) return;
      if (readyMic && !(await PermissionsAndroid.check(mic)) &&
          (await PermissionsAndroid.request(mic)) !== PermissionsAndroid.RESULTS.GRANTED) {
        setNotice('Microphone not available. Choose Mute mic to record without sound.');
        return;
      }
      if (!gestureIsCurrent(gesture)) return;
      beforeStart();
      ownRecording.current = true;
      await service.start(readyMic, gesture.nativeEpoch);
    });
  }

  const close = <Pressable accessibilityRole="button" accessibilityLabel={live ? 'End recording' : 'Close camera'}
    testID="interview-close" style={styles.close} onPress={back}>
    <Text style={styles.closeText}>×</Text>
  </Pressable>;
  const shutter = <View style={styles.shutterDestination}>
    <Pressable accessibilityRole="button" accessibilityLabel={live ? 'Stop & save' : 'Record video'}
      testID="interview-shutter" disabled={inFlight || (!live && !snapshot.preview)}
      style={[styles.shutter, (inFlight || (!live && !snapshot.preview)) && styles.disabled]} onPress={pressRecord}>
      <View style={live ? styles.innerStop : styles.innerRecord} />
    </Pressable>
    <Text style={styles.floatLabel}>{live ? 'Stop & save' : 'Record'}</Text>
  </View>;
  const cameraToggle = (live || cameraOff) ? <Floating
    label={cameraOff ? (live ? 'Resume camera' : 'Open camera') : cameraClosing ? 'Closing…' : 'Pause camera'}
    status={cameraClosing ? 'Preview black' : cameraOff ? 'Camera off' : live ? 'Camera on' : undefined}
    icon="library_camera" slashed={!cameraOff} disabled={inFlight || snapshot.cameraBusy}
    id="interview-camera-toggle" onPress={cameraAction} /> : <View style={{ width: 95 }} />;
  const micToggle = <Floating label={(live ? micOn : readyMic) ? 'Mute mic' : 'Unmute mic'}
    status={live ? (micClosing ? 'Mic closing…' : micOn ? 'Mic on' : 'Mic off') : readyMic ? 'Mic ready' : 'Mic off'}
    icon="mic" slashed={!(live ? micOn : readyMic)} disabled={inFlight || micClosing}
    id="interview-mic-toggle" onPress={microphoneAction} />;
  const blackout = !snapshot.preview ? <View testID="interview-blackout" pointerEvents="none"
    style={[StyleSheet.absoluteFill, styles.blackout, wide && { paddingRight: 120 }]}>
    <RecorderGlyph name="library_camera" color="#FFFFFF" />
    <Text accessibilityLiveRegion="polite" style={styles.privacyTitle}>
      {cameraClosing ? 'Camera closing…' : cameraOff ? (live ? 'Camera paused' : 'Camera off') : 'Opening camera…'}
    </Text>
    {cameraClosing ? <Text style={styles.privacyCopy}>Wait for “Camera paused” before showing sensitive details.</Text>
      : cameraOff && live ? <>
        <Text style={styles.privacyCopy}>{micOn ? 'Mic is still recording.' : micClosing ? 'Mic is closing…'
          : 'Mic is off. No picture or sound is being captured.'}</Text>
        <Text style={[styles.privacyCopy, { fontSize: 13 }]}>This part of the video will be black.</Text>
      </> : null}
  </View> : null;
  const displayNote = notice || (!snapshot.preview && !live ? snapshot.note : '');

  const immersive = visible ? saving || recovering ? <View testID="interview-save-screen" style={[
    styles.finish, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 24, backgroundColor: palette.background },
  ]}>
    <StatusBar barStyle={palette.background === '#121212' ? 'light-content' : 'dark-content'} />
    <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[typography.title, { color: palette.text, textAlign: 'center' }]}>
      {saving ? 'Saving video…' : 'Couldn’t save the video'}
    </Text>
    <Text style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>
      {saving ? 'Finishing one MP4 on this device. Library opens when it’s saved.'
        : snapshot.canRetry ? 'This take is still on this device and hasn’t been added to Library.'
          : 'No new recording was added to Library.'}
    </Text>
    {!saving && <Text style={[typography.dayLabel, { color: palette.muted, textAlign: 'center' }]}>{notice || snapshot.note}</Text>}
    {!saving && snapshot.canRetry ? <ActionButton title="Retry save" disabled={inFlight}
      onPress={() => command(() => service.retrySave())} />
      : !saving ? <ActionButton title="Back to Record" onPress={leave} /> : null}
  </View> : <View testID="interview-immersive" style={styles.camera}>
    <StatusBar barStyle="light-content" />
    <AndroidCameraPreview ref={view} onLayout={() => setPreviewLaidOut(true)} style={StyleSheet.absoluteFill} />
    {blackout}
    <View style={{ position: 'absolute', top: insets.top + 8, left: Math.max(18, insets.left + 12) }}>{close}</View>
    <View pointerEvents="none" style={[styles.statusFloat, { top: insets.top + 13 }]}>
      {live && <View style={styles.recDot} />}
      <Text style={styles.statusText}>{live ? 'REC  ' + formatRecordingTime(snapshot.elapsedMs / 1000) : 'Preview only'}</Text>
    </View>
    <View style={wide ? [styles.wideControls, { right: Math.max(15, insets.right + 12),
      top: insets.top + 12, bottom: insets.bottom + 12 }]
      : [styles.portraitControls, { left: Math.max(10, insets.left), right: Math.max(10, insets.right), bottom: insets.bottom + 14 }]}>
      {cameraToggle}{shutter}{micToggle}
    </View>
    {displayNote ? <Text accessibilityLiveRegion="polite" style={[styles.notice,
      { left: insets.left + 16, right: wide ? insets.right + 120 : insets.right + 16,
        bottom: insets.bottom + (wide ? 18 : 144) }]}>{displayNote}</Text> : null}
  </View> : null;

  const readyAccessory = !visible && enabled ? <View style={{ alignItems: 'center', gap: spacing.sm }}>
    <ActionButton title={snapshot.canRetry ? 'Retry pending save' : 'Add camera'} variant="tonal" fullWidth={false}
      disabled={inFlight} onPress={addCamera} />
    {notice ? <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onSurfaceVariant }]}>{notice}</Text> : null}
    {cameraSettings ? <ActionButton title="Open Android settings" variant="text" fullWidth={false}
      onPress={() => { void Linking.openSettings().catch(() => setNotice('Open Settings → Apps → Permissions.')); }} /> : null}
  </View> : null;

  return {
    selected: visible, phase: snapshot.phase, videos, immersive, readyAccessory, back, leave,
    detail: (clip, closeDetail, prepareAudio) =>
      <InterviewDetail key={clip.id} clip={clip} close={closeDetail} service={service} prepareAudio={prepareAudio} />,
  };
}

function Floating({ label, status, icon, disabled, slashed, id, onPress }: {
  label: string; status?: string; icon: 'mic' | 'library_camera'; disabled?: boolean; slashed?: boolean;
  id: string; onPress: () => void;
}) {
  return <Pressable testID={id} accessibilityRole="button" accessibilityLabel={label}
    accessibilityHint={status} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={[styles.floating, disabled && styles.disabled]}>
    <View style={styles.floatIcon}>
      <RecorderGlyph name={icon} color="#FFFFFF" />
      {slashed ? <View style={styles.slash} /> : null}
    </View>
    <Text style={styles.floatLabel}>{label}</Text>
    {status ? <Text style={styles.statusCaption}>{status}</Text> : null}
  </Pressable>;
}

function InterviewDetail({ clip, close, service, prepareAudio }: {
  clip: InterviewVideo; close: () => void; service: InterviewModule;
  prepareAudio?: (clip: InterviewVideo, source: string) => Promise<void>;
}) {
  const [image, setImage] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const mounted = useRef(true);
  const action = useRef(false);
  const { palette, typography, spacing } = useTheme();
  useEffect(() => {
    mounted.current = true;
    void service.videoPoster(clip.id).then(result => { if (mounted.current && result) setImage(result); }).catch(() => {});
    return () => { mounted.current = false; };
  }, [clip.id, service]);
  const when = new Date(clip.createdAt);
  async function openAudio() {
    if (!prepareAudio || action.current) return;
    action.current = true;
    setBusy(true);
    setNote('');
    try {
      const source = await service.savedVideoUri(clip.id);
      if (!source) throw new Error('This local video is not available.');
      if (mounted.current) await prepareAudio(clip, source);
    } catch (error) {
      if (mounted.current) setNote(error instanceof Error ? error.message : 'Could not prepare audio. Try again.');
    } finally {
      action.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function run(share: boolean) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setNote('');
    const work = share ? service.shareVideo(clip.id) : service.playVideo(clip.id);
    void work.then(ok => {
      if (mounted.current && !ok) setNote(share ? 'Could not share this local MP4.' : 'Could not play this local MP4.');
    }).catch(() => {
      if (mounted.current) setNote('This local video is not available.');
    }).finally(() => { action.current = false; if (mounted.current) setBusy(false); });
  }
  const closeDetail = () => { if (!action.current) close(); };
  return <Modal onRequestClose={closeDetail}>
    <DetailShell title="Interview video" backLabel="Back to Library" compactBack onBack={closeDetail} backDisabled={busy}>
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Pressable style={styles.poster} accessibilityRole="button" accessibilityLabel="Play video" disabled={busy}
          testID="interview-play" onPress={() => run(false)}>
          {image && <Image source={{ uri: image }} resizeMode="contain" style={StyleSheet.absoluteFill} />}
          <View style={styles.floatIcon}><RecorderGlyph name="play_arrow" color="#FFFFFF" /></View>
        </Pressable>
        <Text style={[typography.body, { color: palette.onSurfaceVariant }]}>
          Original MP4 · On this device · {formatRecordingTime(clip.durationMs / 1000)}
        </Text>
        <Text style={[typography.dayLabel, { color: palette.muted }]}>{when.toLocaleDateString()} · {recordingTimeLabel(when, 'second')}</Text>
        {note ? <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onErrorContainer }]}>{note}</Text> : null}
        {prepareAudio ? <>
          <ActionButton title="Transcribe audio" variant="primary" disabled={busy} onPress={() => { void openAudio(); }} />
          <Text style={[typography.dayLabel, { color: palette.onSurfaceVariant }]}>
            Prepare audio on this device. Only audio goes to Staging when you confirm. The original MP4 stays here.
          </Text>
        </> : null}
        <ActionButton title="Share" icon="share" variant="tonal" disabled={busy} onPress={() => run(true)} />
      </ScrollView>
    </DetailShell>
  </Modal>;
}

const glass = 'rgba(20,20,20,0.78)';
const styles = StyleSheet.create({
  camera: { flex: 1, backgroundColor: '#000000' },
  close: { width: 48, height: 48, borderRadius: 24, backgroundColor: glass, alignItems: 'center', justifyContent: 'center' },
  closeText: { color: '#FFFFFF', fontSize: 28, lineHeight: 31 },
  blackout: { backgroundColor: '#000000', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40,
    paddingBottom: 40, gap: 12 },
  privacyTitle: { color: '#FFFFFF', fontSize: 25, fontWeight: '700', textAlign: 'center' },
  privacyCopy: { color: '#DEDEDE', fontSize: 15, textAlign: 'center' },
  finish: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 26, gap: 18 },
  statusFloat: { position: 'absolute', alignSelf: 'center', backgroundColor: glass, borderRadius: 99, minHeight: 38,
    paddingHorizontal: 15, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  statusText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  recDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#FF818A' },
  portraitControls: { position: 'absolute', flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-evenly' },
  wideControls: { position: 'absolute', alignItems: 'center', justifyContent: 'space-between' },
  floating: { minWidth: 82, maxWidth: 104, minHeight: 60, alignItems: 'center', gap: 3 },
  floatIcon: { width: 54, height: 54, borderWidth: 1, borderColor: '#FFFFFF44', borderRadius: 27, backgroundColor: glass,
    alignItems: 'center', justifyContent: 'center' },
  slash: { width: 24, height: 2, borderRadius: 1, position: 'absolute', backgroundColor: '#FFFFFF', transform: [{ rotate: '46deg' }] },
  floatLabel: { color: '#FFFFFF', backgroundColor: glass, borderRadius: 99, paddingVertical: 3, paddingHorizontal: 8,
    fontSize: 12, fontWeight: '600', textAlign: 'center' },
  statusCaption: { color: '#FFFFFF', backgroundColor: glass, borderRadius: 99, paddingHorizontal: 5, fontSize: 11 },
  shutterDestination: { alignItems: 'center', gap: 3, minWidth: 83 },
  shutter: { borderColor: '#FFFFFF', borderWidth: 2, width: 72, height: 72, borderRadius: 36, backgroundColor: glass,
    alignItems: 'center', justifyContent: 'center' },
  innerRecord: { height: 48, width: 48, borderRadius: 24, backgroundColor: '#B53944' },
  innerStop: { height: 34, width: 34, borderRadius: 7, backgroundColor: '#FFFFFF' },
  disabled: { opacity: 0.53 },
  notice: { position: 'absolute', borderRadius: 8, backgroundColor: glass, padding: 9, color: '#FFFFFF', textAlign: 'center' },
  poster: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#171717', overflow: 'hidden',
    borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
});
