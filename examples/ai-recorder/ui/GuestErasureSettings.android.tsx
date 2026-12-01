import { Alert, Linking, Text, View } from 'react-native';
import { ActionButton } from './ActionButton';
import { publicStore } from '../ReleaseMode';
import { CONFIRMATION_MESSAGE, PRIVACY_POLICY_URL, useGuestErasure } from '../useGuestErasure';
import type { GuestErasureSettingsProps } from './GuestErasureSettings';
import { useTheme } from './theme';

export function GuestErasureSettings({ disabled = false }: GuestErasureSettingsProps) {
  const { palette, spacing, typography } = useTheme();
  const { phase, requestErasure, busy, canCheckWithoutConfirm, isDestructiveAction, actionLabel, statusText } = useGuestErasure();
  function confirm() {
    if (disabled || busy) return;
    if (canCheckWithoutConfirm) { void requestErasure(); return; }
    Alert.alert('Delete transcription account?', CONFIRMATION_MESSAGE, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete account', style: 'destructive', onPress: () => { void requestErasure(); } },
    ], { cancelable: true });
  }
  return <View style={{ gap: spacing.sm, paddingVertical: spacing.md }}>
    <Text accessibilityRole="header" style={[typography.heading, { color: palette.text }]}>
      {publicStore ? 'Transcription account' : 'Production transcription account'}
    </Text>
    <Text accessibilityLiveRegion="polite" style={[typography.body, { color: phase === 'error' ? palette.danger : palette.muted }]}>{statusText}</Text>
    <ActionButton title={actionLabel} destructive={isDestructiveAction} disabled={disabled || busy} variant="outlined" onPress={confirm} />
    <Text style={[typography.dayLabel, { color: palette.muted }]}>
      Local recordings and saved transcripts stay on this phone. Copies already shared elsewhere are unaffected.
    </Text>
    <ActionButton title="Privacy policy" variant="text" onPress={() => {
      void Linking.openURL(PRIVACY_POLICY_URL).catch(() => Alert.alert('Privacy policy', PRIVACY_POLICY_URL));
    }} />
  </View>;
}
