import { useId, type CSSProperties } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ShareSource } from '../captureDevices.web';
import type { useCaptureSetup } from '../useCaptureSetup.web';
import { ActionButton } from './ActionButton';
import { useTheme } from './theme';

export type CaptureSetupState = ReturnType<typeof useCaptureSetup>;

type CaptureOptionsProps = {
  setup: CaptureSetupState;
};

export function CaptureOptions({ setup }: CaptureOptionsProps) {
  const { mode, palette, spacing, typography } = useTheme();
  const sourceId = useId();
  const micId = useId();
  const micHintId = useId();

  const labelsHidden = setup.microphones.length === 0 && !setup.defaultInputLabel;
  const defaultMicLabel = setup.defaultInputLabel
    ? `Default (${setup.defaultInputLabel})`
    : 'Browser default';

  const labelStyle: CSSProperties = {
    display: 'block',
    color: palette.onSurfaceVariant,
    fontSize: typography.dayLabel.fontSize,
    lineHeight: `${typography.dayLabel.lineHeight}px`,
    fontWeight: 600,
    marginBottom: spacing.xs,
  };

  const selectStyle: CSSProperties = {
    width: '100%',
    maxWidth: '100%',
    minWidth: 0,
    minHeight: 44,
    boxSizing: 'border-box',
    padding: `${spacing.sm}px ${spacing.md}px`,
    borderRadius: 10,
    border: `1px solid ${palette.controlBorder}`,
    backgroundColor: palette.background,
    color: palette.onSurface,
    fontSize: typography.body.fontSize,
    lineHeight: `${typography.body.lineHeight}px`,
    fontFamily: 'inherit',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    colorScheme: mode,
  };

  const micSelectStyle: CSSProperties = setup.disconnected
    ? { ...selectStyle, borderColor: palette.error }
    : selectStyle;

  return (
    <View
      testID="capture-options"
      style={[
        styles.card,
        {
          backgroundColor: palette.surfaceContainerLow,
          borderColor: palette.outlineVariant,
          padding: spacing.md,
          gap: spacing.md,
        },
      ]}
    >
      <View style={styles.field}>
        <label htmlFor={sourceId} style={labelStyle}>
          Shared audio source
        </label>
        <select
          id={sourceId}
          value={setup.surface}
          onChange={event => setup.setSurface(event.target.value as ShareSource)}
          style={selectStyle}
        >
          <option value="monitor">Entire Screen</option>
          <option value="browser">Chrome Tab</option>
        </select>
      </View>

      <View style={styles.field}>
        <label htmlFor={micId} style={labelStyle}>
          Microphone
        </label>
        <select
          id={micId}
          value={setup.microphoneId}
          aria-invalid={setup.disconnected || undefined}
          aria-describedby={setup.disconnected || labelsHidden ? micHintId : undefined}
          onChange={event => setup.setMicrophoneId(event.target.value)}
          style={micSelectStyle}
        >
          <option value="">{defaultMicLabel}</option>
          {setup.disconnected ? (
            <option value={setup.microphoneId}>Selected microphone (disconnected)</option>
          ) : null}
          {setup.microphones.map(mic => (
            <option key={mic.id} value={mic.id}>
              {mic.label}
            </option>
          ))}
        </select>

        {labelsHidden ? (
          <View style={[styles.inlineAction, { marginTop: spacing.sm, gap: spacing.xs }]}>
            <ActionButton
              title={setup.checking ? 'Checking microphones…' : 'Show microphones'}
              variant="outlined"
              fullWidth={false}
              disabled={setup.checking}
              onPress={() => {
                void setup.showMicrophones();
              }}
            />
            <Text
              nativeID={micHintId}
              accessibilityLiveRegion="polite"
              style={[typography.caption, styles.wrapText, { color: palette.onSurfaceVariant }]}
            >
              {setup.checking
                ? 'Checking available microphones…'
                : 'Requests microphone access to list device names. You can also record with the browser default.'}
            </Text>
          </View>
        ) : null}
      </View>

      {setup.disconnected ? (
        <View
          style={[
            styles.alertBox,
            {
              backgroundColor: palette.errorContainer,
              padding: spacing.md,
              gap: spacing.sm,
            },
          ]}
        >
          <Text
            nativeID={!labelsHidden ? micHintId : undefined}
            accessibilityLiveRegion="polite"
            selectable
            style={[typography.body, styles.wrapText, { color: palette.onErrorContainer }]}
          >
            Selected microphone disconnected. Reconnect it or choose another microphone to record.
          </Text>
          <ActionButton
            title="Use default microphone"
            variant="tonal"
            fullWidth={false}
            onPress={() => setup.setMicrophoneId('')}
          />
        </View>
      ) : null}

      {setup.error ? (
        <View
          style={[
            styles.alertBox,
            {
              backgroundColor: palette.errorContainer,
              padding: spacing.md,
            },
          ]}
        >
          <Text
            accessibilityLiveRegion="polite"
            selectable
            style={[typography.body, styles.wrapText, { color: palette.onErrorContainer }]}
          >
            {setup.error}
          </Text>
        </View>
      ) : null}

      <View style={[styles.outputSection, { gap: spacing.xs }]}>
        {setup.defaultOutputLabel ? (
          <Text
            selectable
            style={[typography.dayLabel, styles.wrapText, { color: palette.onSurface }]}
          >
            <Text style={{ color: palette.onSurfaceVariant, fontWeight: '600' }}>
              Playback output:{' '}
            </Text>
            {setup.defaultOutputLabel}
          </Text>
        ) : null}
        <Text style={[typography.caption, styles.wrapText, { color: palette.onSurfaceVariant }]}>
          System Sound output selects where meeting sound is heard. Wired earphones without a mic can still be used with a different microphone.
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    width: '100%',
    maxWidth: 420,
    minWidth: 0,
    alignSelf: 'center',
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  field: {
    width: '100%',
    minWidth: 0,
  },
  inlineAction: {
    width: '100%',
    minWidth: 0,
    alignItems: 'flex-start',
  },
  alertBox: {
    width: '100%',
    minWidth: 0,
    borderRadius: 10,
    borderCurve: 'continuous',
    alignItems: 'flex-start',
  },
  outputSection: {
    width: '100%',
    minWidth: 0,
  },
  wrapText: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '100%',
  },
});
