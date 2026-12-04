import { Host, Image } from '@expo/ui/swift-ui';
import { accessibilityHidden, font, foregroundStyle } from '@expo/ui/swift-ui/modifiers';
import { useTheme } from './theme';

export function LibraryDisclosure({ color }: { color: string }) {
  const { mode } = useTheme();
  return <Host colorScheme={mode} alignment="center" ignoreSafeArea="all" style={{ width: 16, height: 16 }}>
    <Image systemName="chevron.forward" modifiers={[
      font({ size: 13, weight: 'semibold' }), foregroundStyle(color), accessibilityHidden(true),
    ]} />
  </Host>;
}
