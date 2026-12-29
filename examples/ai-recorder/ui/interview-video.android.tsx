import { discardOnStop } from '../nativeContinuation';
import { useEffect, useRef, useState } from 'react';
import type { Ref } from 'react';
import {
  Alert, AppState, Linking, PermissionsAndroid, Platform, Pressable, StatusBar,
  StyleSheet, Text, View, useWindowDimensions, type ViewProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { Host, Icon } from '@expo/ui/jetpack-compose';
import MobileIcon from '@expo/material-symbols/mobile.xml';
import { ActionButton } from './ActionButton';
import { AddCameraButton } from './AddCameraButton';
import { InterviewDetail, type SavedVideoService } from './InterviewDetail';
import { RecorderGlyph } from './RecorderGlyph';
import { formatRecordingTime } from './recording-display';
import { useTheme } from './theme';
import type { InterviewVideoControls } from './interview-video';
import { isInterviewVideo, mergeInterviews, type InterviewVideo } from './interviewLibraryModel';
import { canStartCameraTake, sensorGestureIsCurrent, type CaptureInterlock, type SensorGesture } from './interviewCaptureGuard';

type Snapshot = {
  phase: 'idle' | 'recording' | 'saving';
  sensorEpoch: number;
  elapsedMs: number;
  camera: string;
  mic: string;
  preview: boolean;
  cameraBusy: boolean;
  note: string;
  stopReason?: string;
  warning: string;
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
  cameraPermissionSheet(pending: boolean, epoch: number): Promise<void>;
  pauseCamera(): Promise<void>;
  leaveVideoMode(): Promise<void>;
  continueVideo(mic: boolean, epoch: number, id: string): Promise<void>;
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
  cameraBusy: false, note: '', warning: '', canRetry: false, committedId: null, committedDurationMs: 0,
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
  const appEpoch = useRef(0);
  const latestSnapshot = useRef(initial);
  const claim = useRef<symbol | null>(null);
  const eligibility = useRef(enabled);
  eligibility.current = enabled;
  const continuation = useRef<string | undefined>(undefined);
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
          continuation.current = undefined;
          onSaved.current(clip);
          if (value.stopReason) Alert.alert('Recording saved', value.stopReason);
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
      }
      if (next === 'active') refresh();
    });
    return () => {
      mounted = false;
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
          setSelected(true);
          setTerminalFailure(true);
          setNotice(snapshot.failureMessage ?? 'No new MP4 saved.');
        } else if (claim.current === null) interlock.release(owner);
      }
    }
    if (!enabled && snapshot.phase === 'idle' && !snapshot.canRetry) {
      setSelected(false);
      setReadyMic(true);
      setNotice('');
    }
  }, [enabled, snapshot.phase, snapshot.canRetry, snapshot.failureId, snapshot.failureMessage, interlock]);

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
    continuation.current = undefined;
    retryDeferred.current = latestSnapshot.current.canRetry;
    appEpoch.current++;
    const owned = claim.current;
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
      ...(continuation.current ? [{ text: 'Discard this attempt', style: 'destructive' as const, onPress: () => {
        confirming.current = false;
        try { discardOnStop(continuation.current!); stop(); }
        catch { setNotice('Could not discard. Free some space and try again.'); }
      }}] : []),
      { text: 'Stop & save', onPress: () => { confirming.current = false; stop(); } },
    ], { cancelable: true, onDismiss: () => { confirming.current = false; } });
  }

  async function allowCamera(gesture: SensorGesture) {
    if (await PermissionsAndroid.check(cam)) {
      setCameraSettings(false);
      return true;
    }
    if (!gestureIsCurrent(gesture)) return false;
    if (live) await service.cameraPermissionSheet(true, gesture.nativeEpoch);
    const answer = await PermissionsAndroid.request(cam).finally(async () => {
      if (live) await service.cameraPermissionSheet(false, gesture.nativeEpoch);
    });
    setCameraSettings(answer === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN);
    if (answer !== PermissionsAndroid.RESULTS.GRANTED) {
      setNotice('Camera not available. You can record with the microphone only.');
      return false;
    }
    return true;
  }

  function addCamera() {
    if (!enabled || selected || busy.current || claim.current !== null) return;
    claim.current = interlock.tryClaim();
    if (claim.current === null) return;
    retryDeferred.current = false;
    setNotice('');
    setReadyMic(true);
    setSelected(true);
    // Arm only. Requesting mic access here avoids closing an already opened
    // preview with a system permission dialog when Record is tapped.
    if (!snapshot.canRetry) command(async () => {
      if (!(await PermissionsAndroid.check(mic)) && eligibility.current && AppState.currentState === 'active' &&
          (await PermissionsAndroid.request(mic)) !== PermissionsAndroid.RESULTS.GRANTED) {
        setReadyMic(false);
        setNotice('Microphone access is off. Turn on the camera to record silent video.');
        return;
      }
      // Optional drawer control. Android 13+ still discloses the foreground service
      // under Active apps, even without this permission. Record is always explicit.
      if (Number(Platform.Version) >= 33 && AppState.currentState === 'active' &&
          !(await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) &&
          (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) !== PermissionsAndroid.RESULTS.GRANTED) {
        setNotice('Recording notifications are off. The mic can still record when you leave. Return to Recorder to stop and save.');
      }
    });
  }

  function cameraAction() {
    if (!enabled || snapshot.cameraBusy || saving || recovering) return;
    if (!cameraOff) { command(() => service.pauseCamera()); return; }
    command(async () => {
      const gesture = currentGesture();
      if (!(await allowCamera(gesture))) return;
      if (!gestureIsCurrent(gesture)) {
        setNotice('Permission granted. Tap the camera button again when ready.');
        return;
      }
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

  const ready = !snapshot.cameraBusy && canStartCameraTake(snapshot.preview, cameraOff && readyMic);
  const shutterDisabled = inFlight || (!live && !ready);

  function pressRecord() {
    if (live) { stop(); return; }
    if (!ready || !enabled || saving || recovering) return;
    command(async () => {
      const gesture = currentGesture();
      if (claim.current === null) return;
      if (readyMic && !(await PermissionsAndroid.check(mic)) &&
          (await PermissionsAndroid.request(mic)) !== PermissionsAndroid.RESULTS.GRANTED) {
        setNotice('Microphone not available. Open the camera and mute the mic to record without sound.');
        return;
      }
      if (!gestureIsCurrent(gesture)) {
        setNotice('Check your inputs, then tap Record when ready.');
        return;
      }
      beforeStart();
      if (continuation.current) await service.continueVideo(readyMic, gesture.nativeEpoch, continuation.current);
      else await service.start(readyMic, gesture.nativeEpoch);
    });
  }

  const close = <Pressable accessibilityRole="button" accessibilityLabel={live ? 'End recording' : 'Close camera'}
    testID="interview-close" style={styles.close} onPress={back}>
    <Text style={styles.closeText}>×</Text>
  </Pressable>;
  const shutter = <View style={styles.shutterDestination}>
    <Pressable accessibilityRole="button" accessibilityLabel={live ? 'Stop & save' : 'Record video'}
      testID="interview-shutter" disabled={shutterDisabled}
      style={[styles.shutter, shutterDisabled && styles.disabled]} onPress={pressRecord}>
      <View style={live ? styles.innerStop : styles.innerRecord} />
    </Pressable>
    <Text style={styles.floatLabel}>{live ? 'Stop & save' : 'Record'}</Text>
    {!live && <Text style={styles.statusCaption}>Up to 90 min · space permitting</Text>}
    {!live && readyMic && !cameraOff && <Text style={styles.statusCaption}>Mic can continue outside Recorder</Text>}
  </View>;
  const cameraToggle = <Floating
    label={cameraOff ? (live ? 'Resume camera' : 'Open camera') : cameraClosing ? 'Closing…' : live ? 'Pause camera' : 'Turn camera off'}
    status={cameraClosing ? 'Preview black' : cameraOff ? 'Camera off' : snapshot.preview ? 'Camera on' : 'Opening…'}
    icon="library_camera" slashed={cameraOff || cameraClosing} disabled={inFlight || snapshot.cameraBusy}
    id="interview-camera-toggle" onPress={cameraAction} />;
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
      </> : cameraOff ? <Text style={styles.privacyCopy}>{readyMic
        ? 'Record with sound and a black picture, or turn on the camera. If background recording is available, the mic keeps recording when you lock or leave. The camera turns off and stays off.'
        : 'Turn on the camera or mic to record.'}</Text> : null}
  </View> : null;
  const displayNote = notice || (live ? snapshot.warning : snapshot.note);

  const immersive = visible ? saving || recovering ? <View testID="interview-save-screen" style={[
    styles.finish, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 24, backgroundColor: palette.background },
  ]}>
    <StatusBar barStyle={palette.background === '#121212' ? 'light-content' : 'dark-content'} />
    <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[typography.title, { color: palette.text, textAlign: 'center' }]}>
      {saving ? 'Saving video…' : 'Couldn’t save the video'}
    </Text>
    <Text style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>
      {saving ? [snapshot.stopReason, 'Finishing one MP4 on this device. Library opens when it’s saved.'].filter(Boolean).join(' ')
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
    <AndroidCameraPreview ref={view} style={StyleSheet.absoluteFill} />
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
    {displayNote || (cameraSettings && !live) ? <View style={[styles.notice,
      { left: insets.left + 16, right: wide ? insets.right + 120 : insets.right + 16,
        bottom: insets.bottom + (wide ? 18 : 144) }]}>
      {displayNote ? <Text accessibilityLiveRegion="polite" style={styles.noticeText}>{displayNote}</Text> : null}
      {cameraSettings && !live && <Pressable accessibilityRole="button" style={{ padding: 12 }}
        onPress={() => { void Linking.openSettings().catch(() => setNotice('Open Settings → Apps → Permissions.')); }}>
        <Text style={styles.noticeText}>Open Android settings</Text>
      </Pressable>}
    </View> : null}
  </View> : null;

  const cameraHome = enabled && !visible && !snapshot.canRetry ? {
    heading: notice ? null : <View style={{ alignItems: 'center', gap: spacing.sm, paddingBottom: spacing.xxxl + spacing.sm }}>
      <Text accessibilityRole="header" style={[typography.title, { color: palette.onSurface, textAlign: 'center' }]}>Ready to record</Text>
      <Text style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>Start with audio, or add a camera.</Text>
    </View>,
    actions: <View style={{ alignItems: 'center', paddingTop: spacing.md, gap: spacing.sm }}>
      <Text style={[typography.body, { fontWeight: '600', color: palette.onSurface }]}>Record audio</Text>
      <View style={{ marginTop: spacing.xxxl }}>
        <AddCameraButton disabled={inFlight} onPress={addCamera} />
      </View>
      {notice ? <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>{notice}</Text> : null}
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
    openContinuation: id => {
      if (snapshot.canRetry || selected || busy.current || claim.current !== null) return;
      continuation.current = id;
      addCamera();
    },
    forgetTake: id => setVideos(items => items.filter(clip => clip.id !== id)),
    acknowledgeCommit: id => { service.claimVideoCommit(id); },
    selected: visible, phase: snapshot.phase, videos, immersive, cameraHome, readyAccessory, back, leave,
    detail: (clip, closeDetail, onCopy, prepareAudio, continuation) =>
      <InterviewDetail key={clip.id} clip={clip} continuation={continuation} close={closeDetail} service={service} prepareAudio={prepareAudio}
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
  notice: { position: 'absolute', borderRadius: 8, backgroundColor: glass, padding: 9 },
  noticeText: { color: '#FFFFFF', textAlign: 'center' },
});
