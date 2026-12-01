import { Button, Host } from '@expo/ui';
import { Button as SwiftButton, HStack, Text as SwiftText } from '@expo/ui/swift-ui';
import {
  accessibilityLabel as a11yLabel,
  buttonStyle,
  disabled as disabledModifier,
  foregroundStyle,
  frame,
  padding,
} from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import type { RecorderGlyphName } from './RecorderGlyph.types';
import { useTheme } from './theme';

type Props = { title: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string;
  variant?: 'primary' | 'tonal' | 'outlined' | 'text'; fullWidth?: boolean; icon?: RecorderGlyphName };

export function ActionButton({ title, onPress, disabled = false, accessibilityLabel, variant = 'tonal', fullWidth = true, icon }: Props) {
  const { mode, palette, spacing } = useTheme();
  if (icon || fullWidth) {
    const swiftStyle = variant === 'primary' ? 'borderedProminent' : variant === 'text' ? 'borderless' : 'bordered';
    const contentColor = disabled
      ? palette.onSurfaceVariant
      : variant === 'primary'
        ? palette.onPrimary
        : palette.primary;
    return (
      <Host
        matchContents={{ vertical: true, horizontal: !fullWidth }}
        colorScheme={mode}
        seedColor={palette.primary}
        style={{ width: fullWidth ? '100%' : undefined, alignSelf: fullWidth ? 'stretch' : 'flex-start', minHeight: 48 }}
      >
        <SwiftButton
          onPress={onPress}
          modifiers={[
            buttonStyle(swiftStyle),
            disabledModifier(disabled),
            ...(accessibilityLabel ? [a11yLabel(accessibilityLabel)] : []),
          ]}
        >
          <HStack spacing={spacing.sm} modifiers={[padding({ horizontal: spacing.sm }), frame({ maxWidth: fullWidth ? Infinity : undefined, minHeight: 44 })]}>
            {icon ? <SwiftRecorderGlyph name={icon} color={contentColor} /> : null}
            <SwiftText modifiers={[foregroundStyle(contentColor)]}>{title}</SwiftText>
          </HStack>
        </SwiftButton>
      </Host>
    );
  }
  return <Host matchContents colorScheme={mode} seedColor={palette.primary}
    style={{ width: fullWidth ? '100%' : undefined, alignSelf: fullWidth ? 'stretch' : 'flex-start', minHeight: 48 }}>
    <Button label={title} onPress={onPress} disabled={disabled}
      variant={variant === 'primary' ? 'filled' : variant === 'text' ? 'text' : 'outlined'}
      style={{ height: 48 }} modifiers={accessibilityLabel ? [a11yLabel(accessibilityLabel)] : []} />
  </Host>;
}
