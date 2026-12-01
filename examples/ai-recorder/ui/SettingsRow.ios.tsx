import { Host } from '@expo/ui';
import { Button, HStack, Image, Spacer, Text, VStack } from '@expo/ui/swift-ui';
import { accessibilityLabel, accessibilityValue, buttonStyle, contentShape, disabled, font,
  foregroundStyle, frame, padding, shapes } from '@expo/ui/swift-ui/modifiers';
import type { SettingsRowProps } from './SettingsRow';
import { useTheme } from './theme';

export function SettingsRow({ title, value, selected, disclosure, disabled: inactive, onPress }: SettingsRowProps) {
  const { mode, palette } = useTheme();
  const symbol = disclosure ? 'chevron.forward' : selected ? 'checkmark' : undefined;
  return <Host matchContents={{ vertical: true }} style={{ width: '100%' }} colorScheme={mode}>
    <Button onPress={onPress} modifiers={[buttonStyle('plain'), disabled(inactive),
      accessibilityLabel(value ? title + ', ' + value : title),
      ...(selected === undefined ? [] : [accessibilityValue(selected ? 'Selected' : 'Not selected')])]}>
      <HStack spacing={12} modifiers={[padding({ horizontal: 16, vertical: 10 }), frame({ minHeight: 48 }), contentShape(shapes.rectangle())]}>
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[font({ weight: value ? 'semibold' : 'regular' }), foregroundStyle(palette.onSurface)]}>{title}</Text>
          {value ? <Text modifiers={[foregroundStyle(palette.onSurfaceVariant)]}>{value}</Text> : null}
        </VStack>
        <Spacer />
        {symbol ? <Image systemName={symbol} modifiers={[foregroundStyle(disclosure ? palette.onSurfaceVariant : palette.primary)]} /> : null}
      </HStack>
    </Button>
  </Host>;
}
