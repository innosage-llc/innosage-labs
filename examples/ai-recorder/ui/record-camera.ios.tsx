import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Linking, Text, View } from 'react-native';
import { Host, Image } from '@expo/ui/swift-ui';
import { requireOptionalNativeModule } from 'expo';
import type { CameraOptions, RecordCamera } from './record-camera';
import { AddCameraButton } from './AddCameraButton';
import { ActionButton } from './ActionButton';
import { useTheme } from './theme';

type Access = { cameraBlocked: boolean; micBlocked: boolean };
type CameraModule = {
  access(): Access | null;
  request(camera: boolean): Promise<boolean>;
  open(audio: boolean, continuation: string | null): Promise<'saved' | 'silent' | 'cancelled' | 'storage' | 'unavailable' | 'failed'>;
};
const native = requireOptionalNativeModule<CameraModule>('RecorderInterview');
const access = () => native?.access() ?? undefined;

// System permission sheets briefly deactivate the app. Never continue an
// initial open after it has actually been sent to the background.
function afterSheet(): Promise<boolean> {
  if (AppState.currentState !== 'inactive') return Promise.resolve(AppState.currentState === 'active');
  return new Promise(resolve => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'inactive') return;
      finish(state === 'active');
    });
    const timeout = setTimeout(() => finish(false), 3000);
    function finish(active: boolean) {
      subscription.remove();
      clearTimeout(timeout);
      resolve(active);
    }
  });
}

export function useRecordCamera({ interlock, ready, beforeOpen, message }: CameraOptions): RecordCamera | undefined {
  const { mode, palette, spacing, typography } = useTheme();
  const [permissions, setPermissions] = useState(access);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState('');
  const background = useRef(0);
  const enabled = !!permissions;
  const confirm = useCallback((label: string) => {
    setReceipt(label);
    AccessibilityInfo.announceForAccessibility(label);
  }, []);
  const audioSaved = useCallback(() => confirm('Audio saved on this iPhone'), [confirm]);
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(() => setReceipt(''), 3000);
    return () => clearTimeout(timer);
  }, [receipt]);
  useEffect(() => {
    if (!enabled) return;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'background') background.current++;
      if (state === 'active') setPermissions(access());
    });
    return () => subscription.remove();
  }, [enabled]);

  if (!permissions) return undefined;
  const { cameraBlocked, micBlocked } = permissions;
  function settings() {
    setReceipt('');
    void Linking.openSettings().catch(() => message('Open Settings on this iPhone and select AI Recorder.'));
  }
  async function open(id?: string) {
    if (!native || busy || !ready() || AppState.currentState !== 'active') return false;
    const claim = interlock.tryClaim();
    if (!claim) return false;
    const generation = background.current;
    setBusy(true);
    setReceipt('');
    try {
      beforeOpen();
      const audio = await native.request(false);
      if (!await afterSheet() || background.current !== generation || !ready()) return false;
      if (!audio && !access()?.micBlocked) return false;
      const result = await native.open(audio, id?.slice(0, -4) ?? null);
      if (id && (result === 'saved' || result === 'silent')) return true;
      if (result === 'saved') confirm('Video saved on this iPhone');
      else if (result === 'silent') confirm('Silent video saved on this iPhone');
      else if (result === 'failed') message('Video could not be finalized. Check available space before trying again.');
      else if (result === 'storage') message('Could not open video storage. Check available space and try again.');
      else if (result !== 'cancelled') message('Camera unavailable. Try again when the app is active.');
    } catch {
      message('Could not open the camera. Please try again.');
    } finally {
      setPermissions(access());
      interlock.release(claim);
      setBusy(false);
    }
    return false;
  }

  const title = micBlocked ? 'Microphone access is off' : cameraBlocked ? 'Camera access is off' : 'Ready to record';
  const subtitle = cameraBlocked && micBlocked ? 'Allow access in Settings to start recording.'
    : micBlocked ? 'You can still record silent video.'
    : cameraBlocked ? 'You can still record audio.' : 'Start with audio, or add a camera.';
  const ink = receipt ? palette.success : palette.onSurfaceVariant;
  const link = <View><ActionButton title="Open Settings" fullWidth={false} variant="text" onPress={settings} /></View>;
  return {
    busy, open, audioSaved, clear: () => setReceipt(''),
    home: {
      heading: <View style={{ alignItems: 'center', gap: spacing.sm, paddingBottom: spacing.xxxl + spacing.sm }}>
        <Text accessibilityRole="header" style={[typography.title, { color: palette.onSurface, textAlign: 'center' }]}>{title}</Text>
        <Text style={[typography.body, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>{subtitle}</Text>
      </View>,
      blockedControl: micBlocked ? <View style={{ width: 96, height: 96, borderRadius: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: palette.surfaceContainerHigh }}>
        <Host matchContents><Image systemName="mic.slash" size={32} color={palette.onSurfaceVariant} /></Host>
      </View> : undefined,
      actions: <View style={{ alignItems: 'center', gap: spacing.xxxl + spacing.sm, paddingTop: spacing.md }}>
        {micBlocked ? link : <Text style={[typography.body, { fontWeight: '600', color: palette.onSurface }]}>Record audio</Text>}
        {cameraBlocked && !micBlocked ? link : null}
        {cameraBlocked && micBlocked ? null : <AddCameraButton disabled={busy} onPress={() => { void open(); }} />}
      </View>,
      footer: <View style={{ flexGrow: 1, justifyContent: 'flex-end', alignItems: 'center' }}>
        <View accessible style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 48,
          borderRadius: 24, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm,
          backgroundColor: receipt ? (mode === 'dark' ? '#193628' : '#E4F0EA') : 'transparent' }}>
          <Host matchContents><Image systemName={receipt ? 'checkmark.circle.fill' : 'iphone'} size={receipt ? 19 : 14} color={ink} /></Host>
          <Text style={[typography.dayLabel, { flexShrink: 1, color: ink, fontWeight: receipt ? '600' : '400' }]}>
            {receipt || 'Recordings stay on this iPhone.'}
          </Text>
        </View>
      </View>,
    },
  };
}
