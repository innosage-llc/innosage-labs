import { Host, Image } from '@expo/ui/swift-ui';
import { accessibilityHidden, font, foregroundStyle } from '@expo/ui/swift-ui/modifiers';
import { useTheme } from './theme';

export function LibraryDisclosure({ color }: { color: string }) {
  const { mode } = useTheme();
  return <Host matchContents colorScheme={mode}>
    <Image systemName="chevron.forward" modifiers={[
      font({ textStyle: 'footnote', weight: 'semibold' }), foregroundStyle(color), accessibilityHidden(true),
    ]} />
  </Host>;
}
