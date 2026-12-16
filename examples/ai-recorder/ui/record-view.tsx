import { useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Linking, Platform, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { Host, ListItem, Text as NativeText } from '@expo/ui';
import { ActionButton } from './ActionButton';
import { RecordControl } from './RecordControl';
import { RecorderGlyph } from './RecorderGlyph';
import type { CameraHome } from './record-camera';
import type { CapturePhase } from './navigation';
import { hasSavedFeedback, microphonePermissionMessage } from './recordFeedback';
import { formatRecordingTime, knownRecordingDuration, recordingDate, recordingTimeLabel, type RecordingSummary } from './recording-display';
import { useTheme } from './theme';

export type RecordViewProps = {
  phase: CapturePhase;
  message: string;
  helperText?: string;
  durationMillis: number;
  savedUri?: string;
  savedRecording?: RecordingSummary;
  cameraHome?: CameraHome;
  captureOptions?: ReactNode;
  readyAccessory?: ReactNode;
  savedAccessory?: ReactNode;
  recordDisabled?: boolean;
  onPressRecord: () => void;
  onViewInLibrary: () => void;
};

export function RecordView({
  phase, message, helperText, durationMillis, savedUri, savedRecording, cameraHome, captureOptions, readyAccessory, savedAccessory, recordDisabled, onPressRecord, onViewInLibrary,
}: RecordViewProps) {
  const { mode, palette, spacing, typography } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [settingsOpenFailed, setSettingsOpenFailed] = useState(false);
  const recording = phase === 'recording';
  const saved = hasSavedFeedback(phase, savedUri, message);
  const android = Platform.OS === 'android';
  const ios = Platform.OS === 'ios';
  const iosBlockedMic = ios && !saved && message === microphonePermissionMessage(false, 'ios');
  const largeText = fontScale >= 1.3;
  useEffect(() => {
    if (android && saved) AccessibilityInfo.announceForAccessibility('Last recording saved');
  }, [android, saved, savedUri]);
  useEffect(() => {
    if (!iosBlockedMic) setSettingsOpenFailed(false);
  }, [iosBlockedMic]);

  function openAppSettings() {
    setSettingsOpenFailed(false);
    void Linking.openSettings().catch(() => {
      setSettingsOpenFailed(true);
    });
  }
  const savedDate = recordingDate(savedRecording?.createdAt);
  const savedTime = savedDate ? recordingTimeLabel(savedDate, 'minute') : undefined;
  const savedDuration = knownRecordingDuration(savedRecording?.durationSeconds);
  const elapsed = formatRecordingTime(durationMillis / 1000);
  const hasMessage = Boolean(message && !saved && !(cameraHome && iosBlockedMic));
  const hasCaptureOptions = Boolean(captureOptions);
  const reserveTimer = recording || (!cameraHome && Platform.OS !== 'web' && !hasMessage);
  const hideHelper = android && recording;

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{
        flexGrow: 1,
        paddingHorizontal: spacing.lg,
        paddingTop: spacing.lg,
        paddingBottom: spacing.xxl,
        gap: spacing.lg,
      }}
    >
      {/* Center the control in the initial layout. The two sections share spare
          height and retain their natural size when the page needs to scroll. */}
      <View style={{ flexGrow: hasCaptureOptions ? 0 : cameraHome ? 1.6 : 2, justifyContent: 'flex-end', alignItems: 'center' }}>
        <View
          style={{
            alignItems: 'center',
            alignSelf: 'stretch',
            gap: spacing.md,
            paddingBottom: cameraHome || reserveTimer || hasMessage || hasCaptureOptions ? spacing.md : 0,
          }}
        >
          {reserveTimer ? <View
            accessibilityElementsHidden={!recording}
            importantForAccessibility={recording ? 'auto' : 'no-hide-descendants'}
            pointerEvents={recording ? 'auto' : 'none'}
            style={{ alignItems: 'center', gap: spacing.md, opacity: recording ? 1 : 0 }}
          >
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: spacing.sm,
              backgroundColor: palette.liveContainer,
              paddingHorizontal: spacing.md,
              paddingVertical: spacing.xs,
              borderRadius: 999,
            }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: palette.onLiveContainer }} />
              <Text accessibilityLiveRegion="polite" style={[typography.dayLabel, { color: palette.onLiveContainer, fontWeight: '600' }]}>
                Recording
              </Text>
            </View>
            <Text
              selectable
              accessibilityLabel={`Recording duration ${elapsed}`}
              style={{ color: palette.onSurface, fontSize: 44, lineHeight: 52, fontVariant: ['tabular-nums'], fontWeight: '500' }}
            >
              {elapsed}
            </Text>
          </View> : null}
          {hasMessage ? (
            <View style={{
              alignSelf: 'stretch',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: spacing.sm,
              backgroundColor: palette.errorContainer,
              borderRadius: 12,
              borderCurve: 'continuous',
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
            }}>
              <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
                <RecorderGlyph name="error" color={palette.onErrorContainer} />
              </View>
              <Text accessibilityLiveRegion="polite" selectable style={[typography.body, { color: palette.onErrorContainer, flexShrink: 1 }]}>
                {message}
              </Text>
            </View>
          ) : null}
          {android && hasMessage ? null : cameraHome?.heading}
          {captureOptions ?? null}
        </View>
        {cameraHome?.blockedControl ?? <RecordControl
          phase={phase}
          onPress={onPressRecord}
          {...(recordDisabled && phase === 'idle' ? { unavailable: true } : {})}
        />}
        {cameraHome?.actions}
        {readyAccessory ? <View style={{ alignSelf: 'stretch', marginTop: spacing.sm }}>{readyAccessory}</View> : null}
      </View>
      <View style={{ flexGrow: cameraHome ? 2 : 3 }}>
        {savedAccessory ? <View style={{ marginBottom: spacing.sm }}>{savedAccessory}</View> : null}
        {cameraHome ? cameraHome.footer : saved && android ? (
          <View style={{ marginTop: spacing.xl, borderRadius: 12, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: palette.inverseSurface, flexDirection: 'row', alignItems: 'center', paddingLeft: spacing.md }}>
            <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
              <RecorderGlyph name="check" color={palette.inverseOnSurface} />
            </View>
            <View style={{ flex: 1 }}>
              <Host matchContents={{ vertical: true }} colorScheme={mode}>
                <ListItem onPress={onViewInLibrary} testID="last-recording-saved"
                  colors={{ containerColor: palette.inverseSurface, contentColor: palette.inverseOnSurface, supportingContentColor: palette.inversePrimary }}
                  supportingText={[savedTime, savedDuration].filter(Boolean).join(' · ') || undefined}
                  trailing={<NativeText textStyle={{ color: palette.inversePrimary, fontWeight: '600' }}>View in Library</NativeText>}>
                  <NativeText textStyle={{ fontWeight: '600', color: palette.inverseOnSurface }}>Last recording saved</NativeText>
                </ListItem>
              </Host>
            </View>
          </View>
        ) : saved ? (
          <View style={{ gap: spacing.sm }}>
            <View style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: spacing.sm,
              backgroundColor: palette.inverseSurface,
              borderRadius: 12,
              borderCurve: 'continuous',
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
            }}>
              <View pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
                <RecorderGlyph name="check" color={palette.inverseOnSurface} />
              </View>
              <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.inverseOnSurface, fontWeight: '600', flexShrink: 1 }]}>
                {message}
              </Text>
            </View>
            <ActionButton title="View in Library" icon="folder" variant="tonal" onPress={onViewInLibrary} />
          </View>
        ) : iosBlockedMic ? (
          <View style={{ alignItems: 'center', gap: spacing.sm }}>
            <View style={{ alignSelf: largeText ? 'stretch' : 'center' }}>
              <ActionButton title="Open Settings" variant="primary" fullWidth={largeText} onPress={openAppSettings} />
            </View>
            {settingsOpenFailed ? (
              <Text accessibilityLiveRegion="polite" style={[typography.dayLabel, { color: palette.onSurfaceVariant, textAlign: 'center' }]}>
                Could not open Settings automatically. Follow the steps above in iPhone Settings.
              </Text>
            ) : null}
          </View>
        ) : (
          <Text
            accessibilityLiveRegion={Platform.OS === 'web' ? 'polite' : undefined}
            importantForAccessibility={hideHelper ? 'no' : undefined}
            style={[
              typography.body,
              { color: palette.onSurfaceVariant, textAlign: 'center' },
              hideHelper ? { opacity: 0 } : undefined,
              Platform.OS === 'web' ? { maxWidth: 520, alignSelf: 'center' } : undefined,
            ]}
          >
            {helperText ?? (Platform.OS === 'web'
              ? 'Record meeting audio in supported desktop browsers. Recordings are stored on this device.'
              : ios && recording
                ? 'Tap the square to stop and save.'
                : 'Recordings are stored on this device.')}
          </Text>
        )}
      </View>
    </ScrollView>
  );
}
