import { useEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import {
  Alert, AppState, Linking, PermissionsAndroid, Pressable, StatusBar,
  StyleSheet, Text, View, useWindowDimensions, type ViewProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { Host, Icon } from '@expo/ui/jetpack-compose';
import MobileIcon from '@expo/material-symbols/mobile.xml';
import { ActionButton } from './ActionButton';
import { InterviewDetail, type SavedVideoService } from './InterviewDetail';
import { RecorderGlyph } from './RecorderGlyph';
import { formatRecordingTime } from './recording-display';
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
  failureId: string | null;
  failureMessage: string | null;
};

type InterviewModule = SavedVideoService & {
  addListener(event: 'captureChanged', listener: (value: Snapshot) => void): { remove(): void };
  enabled: boolean;
  snapshot(): Promise<Snapshot | null>;
  hasVideoCommit(id: string): boolean;
  claimVideoCommit(id: string): boolean;
  claimVideoFailure(id: string): boolean;
  pauseCamera(): Promise<void>;
  leaveVideoMode(): Promise<void>;
  start(mic: boolean, epoch: number): Promise<void>;
  setMicrophone(on: boolean, epoch: number): Promise<void>;
  stop(): Promise<void>;
  retrySave(): Promise<void>;
};

type PreviewHandle = { openCamera(epoch: number): Promise<void> };
const native = requireOptionalNativeModule<InterviewModule>('RecorderInterview');
const AndroidCameraPreview = native?.enabled
  ? requireNativeView<ViewProps & { ref?: Ref<PreviewHandle> }>('RecorderInterview')
  : null;

const initial: Snapshot = {
  phase: 'idle', sensorEpoch: 0, elapsedMs: 0, camera: 'Off', mic: 'Off', preview: false,
  failureId: null, failureMessage: null,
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
  const offered = useRef<string | null>(null);
  const onSaved = useRef(onCommitted);
  onSaved.current = onCommitted;
  const retryDeferred = useRef(false);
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
      latestSnapshot.current = value;
      setSnapshot(value);
      if (value.committedId) {
        const clip: InterviewVideo = {
          id: value.committedId, createdAt: Date.now(), durationMs: value.committedDurationMs,
        };
        // Activity recreation can replace this hook during export. Ownership
        // of the pending commit lives with the process, not a stale hook ref.
        if (isInterviewVideo(clip) && offered.current !== clip.id && service.hasVideoCommit(clip.id)) {
          offered.current = clip.id;
          setVideos(items => mergeInterviews(items, [clip]));
          refresh();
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
      if (!value.canRetry) retryDeferred.current = false;
      if ((value.canRetry || value.phase === 'saving') && !retryDeferred.current
        && eligibility.current && claim.current === null) {
        // A stopped take can survive process restart; reopening this screen never restarts sensors.
        claim.current = interlock.tryClaim();
        if (claim.current !== null) {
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
    if (enabled && (snapshot.canRetry || snapshot.phase === 'saving') && !retryDeferred.current && claim.current === null) {
      claim.current = interlock.tryClaim();
      if (claim.current !== null) {
        setSelected(true);
      }
    }
    // A replacement Activity may first see only the final idle snapshot.
    // Consume the pending error only after a screen can actually display it.
    if (enabled && snapshot.phase === 'idle' && snapshot.failureId && !snapshot.canRetry && native?.enabled) {
      const owner = claim.current ?? interlock.tryClaim();
      if (owner !== null) {
        if (native.claimVideoFailure(snapshot.failureId)) {
          claim.current = owner;
          autoOpen.current = null;
          setSelected(true);
          setTerminalFailure(true);
          setNotice(snapshot.failureMessage ?? 'No new MP4 saved.');
        } else if (claim.current === null) interlock.release(owner);
      }
    }
    if (!enabled && snapshot.phase === 'idle' && !snapshot.canRetry) {
      autoOpen.current = null;
      setSelected(false);
      setPreviewLaidOut(false);
      setReadyMic(true);
      setNotice('');
    }
  }, [enabled, snapshot.phase, snapshot.canRetry, snapshot.failureId, snapshot.failureMessage, interlock]);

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
    if (latestSnapshot.current.phase !== 'idle' || busy.current) return;
    // Keep the frozen private draft reachable from Record without forcing
    // another encoder attempt or blocking audio and the rest of Library.
    retryDeferred.current = latestSnapshot.current.canRetry;
    appEpoch.current++;
    const owned = claim.current;
    autoOpen.current = null;
    setPreviewLaidOut(false);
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
    if (state.phase === 'saving') return;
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
          retryDeferred.current = false;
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
    {!live && <Text style={styles.statusCaption}>Up to 5 min</Text>}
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
  const displayNote = notice || (!live ? snapshot.note : '');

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
    {!saving && snapshot.canRetry && <ActionButton title="Retry save" disabled={inFlight}
      onPress={() => command(() => service.retrySave())} />}
    {!saving && <ActionButton title="Back to Record" variant={snapshot.canRetry ? 'text' : 'tonal'}
      disabled={inFlight} onPress={leave} />}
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

  // A compact Compose Host aligns itself to the start. Center a content-sized
  // wrapper instead, without changing the alignment of other Material buttons.
  const cameraHome = enabled && !visible && !snapshot.canRetry ? {
    heading: notice ? null : <View style={{ alignItems: 'center', gap: spacing.sm, paddingBottom: spacing.xxxl + spacing.sm }}>
      <Text accessibilityRole="header" style={[typography.title, { color: palette.onSurface, textAlign: 'center' }]}>Ready to record</Text>
      <Text style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>Start with audio, or add a camera.</Text>
    </View>,
    actions: <View style={{ alignItems: 'center', paddingTop: spacing.md, gap: spacing.sm }}>
      <Text style={[typography.body, { fontWeight: '600', color: palette.onSurface }]}>Record audio</Text>
      <View style={{ marginTop: spacing.xxxl }}>
        <ActionButton title="Add camera" icon="library_camera" fullWidth={false} disabled={inFlight} onPress={addCamera} />
      </View>
      {notice ? <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>{notice}</Text> : null}
      {cameraSettings ? <View><ActionButton title="Open Android settings" variant="text" fullWidth={false}
        onPress={() => { void Linking.openSettings().catch(() => setNotice('Open Settings → Apps → Permissions.')); }} /></View> : null}
    </View>,
    footer: <View style={{ flexGrow: 1, justifyContent: 'flex-end', alignItems: 'center' }}>
      <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 48, paddingHorizontal: spacing.lg }}>
        <Host style={{ width: 16, height: 16 }}><Icon source={MobileIcon} size={16} tint={palette.onSurfaceVariant} /></Host>
        <Text style={[typography.dayLabel, { flexShrink: 1, color: palette.onSurfaceVariant }]}>Recordings stay on this device.</Text>
      </View>
    </View>,
  } : undefined;
  const readyAccessory = enabled && !visible && snapshot.canRetry ? <View style={{ alignSelf: 'center', gap: spacing.sm }}>
    <ActionButton title="Retry pending save" fullWidth={false} disabled={inFlight} onPress={addCamera} />
    {notice ? <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onSurfaceVariant }]}>{notice}</Text> : null}
  </View> : null;

  return {
    importVideo: service.importVideo && (async (cacheName, label) => {
      const clip = await service.importVideo!(cacheName, label);
      if (clip) setVideos(items => mergeInterviews(items, [clip]));
      return clip;
    }),
    acknowledgeCommit: id => { service.claimVideoCommit(id); },
    selected: visible, phase: snapshot.phase, videos, immersive, cameraHome, readyAccessory, back, leave,
    detail: (clip, closeDetail, onCopy, prepareAudio) =>
      <InterviewDetail key={clip.id} clip={clip} close={closeDetail} service={service} prepareAudio={prepareAudio}
        onCreated={copy => { setVideos(items => mergeInterviews(items, [copy])); onCopy(copy); }}
        onRemoved={() => { setVideos(items => items.filter(item => item.id !== clip.id)); closeDetail(); }} />,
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
});
