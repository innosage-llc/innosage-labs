import { useEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import { AppState, Linking, PermissionsAndroid, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { ViewProps } from 'react-native';
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { ActionButton } from './ActionButton';
import { formatRecordingTime } from './recording-display';
import { useTheme } from './theme';
import type { InterviewVideoControls } from './interview-video';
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
  latestName: string | null;
  latestDurationMs: number;
};

type InterviewModule = {
  addListener(event: 'captureChanged', listener: (value: Snapshot) => void): { remove(): void };
  enabled: boolean;
  snapshot: () => Promise<Snapshot | null>;
  pauseCamera: () => Promise<void>;
  leaveVideoMode: () => Promise<void>;
  start: (mic: boolean, epoch: number) => Promise<void>;
  setMicrophone: (on: boolean, epoch: number) => Promise<void>;
  stop: () => Promise<void>;
  retrySave: () => Promise<void>;
  handoff: (share: boolean) => Promise<void>;
}

type PreviewHandle = { openCamera(epoch: number): Promise<void> };
const native = requireOptionalNativeModule<InterviewModule>('RecorderInterview');
const AndroidCameraPreview = native?.enabled
  ? requireNativeView<ViewProps & { ref?: Ref<PreviewHandle> }>('RecorderInterview')
  : null;

const initial: Snapshot = {
  phase: 'idle', sensorEpoch: 0, elapsedMs: 0, camera: 'Off', mic: 'Off', preview: false,
  cameraBusy: false, note: '', canRetry: false, latestName: null, latestDurationMs: 0,
};
const cam = PermissionsAndroid.PERMISSIONS.CAMERA;
const mic = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;

export function useInterviewVideo(enabled: boolean, beforeStart: () => void, interlock: CaptureInterlock): InterviewVideoControls | undefined {
  const { palette, spacing, typography } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [selected, setSelected] = useState(false);
  const [snapshot, setSnapshot] = useState(initial);
  const [readyMic, setReadyMic] = useState(true);
  const [inFlight, setInFlight] = useState(false);
  const [notice, setNotice] = useState('');
  const [cameraSettings, setCameraSettings] = useState(false);
  const busy = useRef(false);
  const view = useRef<PreviewHandle>(null);
  const autoOpen = useRef<SensorGesture | null>(null);
  const [previewLaidOut, setPreviewLaidOut] = useState(false);
  const appEpoch = useRef(0);
  const latestSnapshot = useRef(initial);
  const claim = useRef<symbol | null>(null);
  const eligibility = useRef(enabled);
  eligibility.current = enabled;
  const ownRecording = useRef(false);
  const seenExport = useRef<string | null>(null);

  useEffect(() => {
    if (!native?.enabled) return undefined;
    let mounted = true;
    const sub = native.addListener('captureChanged', (value) => {
      if (!mounted) return;
      const complete = value.phase === 'idle' && value.latestName && value.latestName !== seenExport.current;
      seenExport.current = value.latestName;
      latestSnapshot.current = value;
      setSnapshot(value);
      if (complete && ownRecording.current) {
        ownRecording.current = false;
        releaseClaim();
        setNotice('');
        setReadyMic(true);
        setSelected(false);
      }
    });
    void native.snapshot().then(value => {
      if (!mounted || !value) return;
      seenExport.current = value.latestName;
      latestSnapshot.current = value;
      setSnapshot(value);
    }).catch(() => {});
    const appState = AppState.addEventListener('change', next => {
      if (next === 'background' || next === 'inactive') {
        appEpoch.current++;
        autoOpen.current = null;
      }
    });
    return () => {
      mounted = false;
      autoOpen.current = null;
      releaseClaim();
      sub.remove();
      appState.remove();
      void native.leaveVideoMode().catch(() => {});
    };
  }, [interlock]);

  useEffect(() => {
    if (!enabled && snapshot.phase === 'idle') {
      autoOpen.current = null;
      setSelected(false);
      setPreviewLaidOut(false);
      setReadyMic(true);
      setNotice('');
    }
  }, [enabled, snapshot.phase]);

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
  const mediaPhase = snapshot.phase;
  const live = mediaPhase === 'recording';
  const saving = mediaPhase === 'saving';
  const visible = selected && enabled;
  const cameraClosing = snapshot.camera === 'Closing…';
  const cameraOff = snapshot.camera === 'Off';
  const micOn = snapshot.mic === 'On' || snapshot.mic === 'Starting';
  const micClosing = snapshot.mic === 'Closing';
  const stack = fontScale >= 1.3;
  const optionRow = { flexDirection: stack ? 'column' as const : 'row' as const, gap: spacing.sm };

  function command(work: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setInFlight(true);
    setNotice('');
    void work().catch(() => setNotice('The camera action could not be completed. Try again.')).finally(() => {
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
    if (latestSnapshot.current.phase !== 'idle') return;
    appEpoch.current++;
    const owned = claim.current;
    autoOpen.current = null;
    setPreviewLaidOut(false);
    ownRecording.current = false;
    setSelected(false);
    setReadyMic(true);
    setNotice('');
    setCameraSettings(false);
    void service.leaveVideoMode().catch(() => {}).finally(() => releaseClaim(owned));
  }

  async function allowCamera() {
    if (await PermissionsAndroid.check(cam)) {
      setCameraSettings(false);
      return true;
    }
    const answer = await PermissionsAndroid.request(cam);
    setCameraSettings(answer === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN);
    if (answer !== PermissionsAndroid.RESULTS.GRANTED) {
      setNotice('Camera not available. You can still choose to record audio only.');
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
        const gesture = currentGesture();
        if (!(await allowCamera())) return;
        if (!gestureIsCurrent(gesture)) {
          setNotice('Camera permission is ready. Tap Add camera again when you are ready.');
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
    if (!enabled || snapshot.cameraBusy || saving) return;
    if (!cameraOff) {
      command(() => service.pauseCamera());
      return;
    }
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
        setNotice('Microphone not available. The interview remains muted.');
        return;
      }
      if (!micOn && !gestureIsCurrent(gesture)) return;
      await service.setMicrophone(!micOn, gesture.nativeEpoch);
    });
  }

  function pressRecord() {
    if (saving) return;
    if (live) { command(() => service.stop()); return; }
    if (!snapshot.preview || !enabled || snapshot.cameraBusy) return;
    command(async () => {
      const gesture = currentGesture();
      if (claim.current === null) return;
      if (readyMic && !(await PermissionsAndroid.check(mic)) &&
          (await PermissionsAndroid.request(mic)) !== PermissionsAndroid.RESULTS.GRANTED) {
        setNotice('Microphone not available. Choose Mute mic to start a video without sound.');
        return;
      }
      if (!gestureIsCurrent(gesture)) return;
      beforeStart();
      ownRecording.current = true;
      await service.start(readyMic, gesture.nativeEpoch);
    });
  }

  const hint = notice || (visible ? snapshot.note : '');
  const noticeNode = hint ? <Text accessibilityLiveRegion="polite"
    style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>{hint}</Text> : null;
  const cameraLabel = cameraClosing ? 'Camera closing…'
    : snapshot.camera === 'Opening' ? 'Opening camera…'
      : snapshot.camera === 'Starting' ? 'Starting camera…'
        : cameraOff ? 'Camera off' : snapshot.camera === 'Recording' ? 'Camera on' : 'Preview only';
  const micLabel = live || saving ? (micClosing ? 'Mic closing…' : snapshot.mic === 'Starting' ? 'Starting mic…' : micOn ? 'Mic on' : 'Mic off')
    : readyMic ? 'Mic ready' : 'Mic off';
  function badge(label: string, active: boolean) {
    return <View style={{ flex: 1, borderRadius: 99, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs,
      backgroundColor: active ? palette.inverseSurface : palette.surfaceContainerHigh }}>
      <Text accessibilityLiveRegion="polite" style={[typography.dayLabel, { textAlign: 'center',
        color: active ? palette.inverseOnSurface : palette.onSurface, fontWeight: '600' }]}>{label}</Text>
    </View>;
  }
  const readyAccessory = !visible && enabled ? <View style={{ alignItems: 'center', gap: spacing.sm }}>
    <ActionButton title="Add camera" variant="outlined" fullWidth={false} disabled={inFlight} onPress={addCamera} />
    {noticeNode}
    {cameraSettings ? <ActionButton title="Open Android settings" variant="text" fullWidth={false}
      onPress={() => { void Linking.openSettings().catch(() => setNotice('Open Settings → Apps → Permissions.')); }} /> : null}
  </View> : null;

  const options = visible ? saving ? <View style={{ gap: spacing.xs }}>
    <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onSurface, textAlign: 'center' }]}>Saving MP4…</Text>
    <Text style={[typography.dayLabel, { color: palette.muted, textAlign: 'center' }]}>Keep this screen open while the video is saved.</Text>
  </View> : <View style={{ gap: spacing.sm, width: '100%' }}>
    <View style={{ aspectRatio: 16 / 9, backgroundColor: '#000000', borderRadius: 16, overflow: 'hidden' }}>
      <AndroidCameraPreview ref={view} onLayout={() => setPreviewLaidOut(true)} style={StyleSheet.absoluteFill} />
      {!snapshot.preview ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, {
        backgroundColor: '#000000', alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.sm, gap: spacing.xs,
      }]}>
        <Text style={[typography.body, { color: '#FFFFFF', fontWeight: '600', textAlign: 'center' }]}>
          {live && cameraOff ? 'Black segment' : cameraLabel}
        </Text>
        {live && cameraOff ? <Text style={[typography.dayLabel, { color: '#DDDDDD', textAlign: 'center' }]}>No camera image is saved here.</Text> : null}
      </View> : null}
    </View>
    <View style={optionRow}>
      {badge(cameraLabel, snapshot.preview && live)}{badge(micLabel, micLabel === 'Mic on')}
    </View>
    <View style={optionRow}>
      <View style={{ flex: 1 }}>
        <ActionButton title={cameraOff ? (live ? 'Resume camera' : 'Open camera') : live ? 'Pause camera' : 'Remove camera'}
          disabled={inFlight || snapshot.cameraBusy} onPress={!live && !cameraOff ? leave : cameraAction} />
      </View>
      <View style={{ flex: 1 }}>
        <ActionButton title={(live ? micOn : readyMic) ? 'Mute mic' : 'Unmute mic'}
          disabled={inFlight || micClosing} onPress={microphoneAction} />
      </View>
    </View>
    {!live && cameraOff ? <ActionButton title="Remove camera" variant="text" disabled={inFlight} onPress={leave} /> : null}
    {noticeNode}
    {!hint && live && !cameraOff ? <Text style={[typography.dayLabel, { color: palette.muted, textAlign: 'center' }]}>
      Pause camera keeps the microphone unchanged.
    </Text> : null}
    {!hint && !live ? <Text style={[typography.dayLabel, { color: palette.muted, textAlign: 'center' }]}>
      Local interview video, up to five minutes.
    </Text> : null}
    {snapshot.canRetry ? <ActionButton title="Retry saving MP4" onPress={() => command(() => service.retrySave())} disabled={inFlight} /> : null}
  </View> : null;

  const savedAccessory = enabled && !visible && snapshot.latestName ? <View style={{
    gap: spacing.sm, padding: spacing.md, borderRadius: 12, backgroundColor: palette.inverseSurface,
  }}>
    <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.inverseOnSurface, fontWeight: '600' }]}>
      Video saved on this device
    </Text>
    <Text style={[typography.dayLabel, { color: palette.inversePrimary }]}>
      MP4{snapshot.latestDurationMs > 0 ? ' · ' + formatRecordingTime(snapshot.latestDurationMs / 1000) : ''}
    </Text>
    {snapshot.note ? <Text style={[typography.dayLabel, { color: palette.inverseOnSurface }]}>{snapshot.note}</Text> : null}
    <View style={optionRow}>
      <View style={{ flex: 1 }}>
        <ActionButton title="Open MP4" onPress={() => command(() => service.handoff(false))} disabled={inFlight} />
      </View>
      <View style={{ flex: 1 }}>
        <ActionButton title="Share MP4" onPress={() => command(() => service.handoff(true))} disabled={inFlight} />
      </View>
    </View>
  </View> : null;

  return {
    selected: visible,
    phase: mediaPhase,
    durationMillis: snapshot.elapsedMs,
    recordDisabled: inFlight || (visible && (!snapshot.preview || snapshot.cameraBusy)),
    options, readyAccessory, savedAccessory,
    pressRecord, leave,
  };
}
