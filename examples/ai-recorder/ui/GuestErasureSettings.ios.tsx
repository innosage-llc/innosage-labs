import { useState } from 'react';
import { StyleSheet, Text as RNText, View } from 'react-native';
import { Host } from '@expo/ui';
import { Alert, Button, HStack, Image, Link, ProgressView, Spacer, Text } from '@expo/ui/swift-ui';
import {
  accessibilityHint,
  accessibilityLabel,
  buttonStyle,
  contentShape,
  disabled as swiftDisabled,
  fixedSize,
  font,
  foregroundStyle,
  frame,
  multilineTextAlignment,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { CONFIRMATION_MESSAGE, PRIVACY_POLICY_URL, useGuestErasure } from '../useGuestErasure';
import type { GuestErasureSettingsProps } from './GuestErasureSettings';
import { useTheme } from './theme';

export function GuestErasureSettings({ disabled = false }: GuestErasureSettingsProps) {
  const { mode, palette, spacing, typography } = useTheme();
  const { phase, requestErasure, busy, canCheckWithoutConfirm, isDestructiveAction, actionLabel, statusText } = useGuestErasure();
  const [confirming, setConfirming] = useState(false);
  const inactive = disabled || busy;
  const statusColor =
    phase === 'erased'
      ? palette.success
      : phase === 'error'
        ? palette.danger
        : phase === 'pending'
          ? palette.onSurface
          : palette.onSurfaceVariant;

  function handleActionPress() {
    if (inactive) return;
    if (canCheckWithoutConfirm) {
      void requestErasure();
      return;
    }
    setConfirming(true);
  }

  function confirmErasure() {
    setConfirming(false);
    if (inactive) return;
    void requestErasure();
  }

  return (
    <View style={{ marginTop: spacing.md, gap: spacing.md }}>
      <View style={[styles.iosGroup, { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant }]}>
        <Host matchContents={{ vertical: true }} style={{ width: '100%' }} colorScheme={mode}>
          <Link
            destination={PRIVACY_POLICY_URL}
            modifiers={[
              accessibilityLabel('Privacy policy'),
              accessibilityHint('Opens innosage.co/privacy in your browser'),
            ]}
          >
            <HStack
              spacing={12}
              modifiers={[
                padding({ horizontal: 16, vertical: 12 }),
                frame({ minHeight: 48 }),
                contentShape(shapes.rectangle()),
              ]}
            >
              <Text
                modifiers={[
                  font({ textStyle: 'body', weight: 'regular' }),
                  foregroundStyle(palette.onSurface),
                  multilineTextAlignment('leading'),
                  fixedSize({ horizontal: false, vertical: true }),
                ]}
              >
                Privacy policy
              </Text>
              <Spacer />
              <Image systemName="arrow.up.right" modifiers={[foregroundStyle(palette.onSurfaceVariant)]} />
            </HStack>
          </Link>
        </Host>
      </View>
      <View style={[styles.iosGroup, { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant }]}>
        <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.sm }}>
          <RNText accessibilityRole="header" style={[typography.body, { color: palette.onSurface, fontWeight: '600' }]}>
            Transcription account
          </RNText>
          <RNText
            selectable={phase !== 'idle'}
            accessibilityLiveRegion="polite"
            style={[typography.body, { color: statusColor }]}
          >
            {statusText}
          </RNText>
          <RNText style={[typography.dayLabel, { color: palette.onSurfaceVariant }]}>
            Recordings and saved transcripts stay on this iPhone. Copies you’ve already shared stay with their recipients.
          </RNText>
        </View>
        <View style={[styles.divider, { backgroundColor: palette.outlineVariant }]} />
        <Host matchContents={{ vertical: true }} style={{ width: '100%' }} colorScheme={mode}>
          <Alert
            title="Delete transcription account?"
            isPresented={confirming}
            onIsPresentedChange={setConfirming}
          >
            <Alert.Trigger>
              <Button
                role={isDestructiveAction ? 'destructive' : undefined}
                onPress={handleActionPress}
                modifiers={[
                  buttonStyle('plain'),
                  swiftDisabled(inactive),
                  accessibilityLabel(actionLabel),
                ]}
              >
                <HStack
                  spacing={12}
                  modifiers={[
                    padding({ horizontal: 16, vertical: 12 }),
                    frame({ minHeight: 48 }),
                    contentShape(shapes.rectangle()),
                  ]}
                >
                  <Text
                    modifiers={[
                      font({ textStyle: 'body', weight: 'semibold' }),
                      foregroundStyle(
                        inactive ? palette.onSurfaceVariant : isDestructiveAction ? palette.danger : palette.primary
                      ),
                      multilineTextAlignment('leading'),
                      fixedSize({ horizontal: false, vertical: true }),
                    ]}
                  >
                    {actionLabel}
                  </Text>
                  <Spacer />
                  {busy ? <ProgressView /> : null}
                </HStack>
              </Button>
            </Alert.Trigger>
            <Alert.Actions>
              <Button role="cancel" label="Cancel" onPress={() => setConfirming(false)} />
              <Button role="destructive" label="Delete account" onPress={confirmErasure} />
            </Alert.Actions>
            <Alert.Message>
              <Text>{CONFIRMATION_MESSAGE}</Text>
            </Alert.Message>
          </Alert>
        </Host>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  iosGroup: {
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
});
