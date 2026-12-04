import { FilledIconButton, Host } from '@expo/ui/jetpack-compose';
import { semantics, size } from '@expo/ui/jetpack-compose/modifiers';
import { ComposeRecorderGlyph } from './RecorderGlyph.android';
import { useTheme } from './theme';

export type PlayButtonProps = { playing: boolean; title: string; disabled: boolean; onPress: () => void };

export function PlayButton({ playing, title, disabled, onPress }: PlayButtonProps) {
  const { palette, mode } = useTheme();
  const action = playing ? 'Pause' : 'Play';
  return <Host matchContents colorScheme={mode}>
    <FilledIconButton enabled={!disabled} onClick={onPress}
      colors={{
        containerColor: palette.surfaceContainerHighest,
        contentColor: palette.onSurface,
        disabledContainerColor: palette.surfaceContainerHigh,
        disabledContentColor: palette.onSurfaceVariant,
      }}
      modifiers={[size(48, 48), semantics({ contentDescription: `${action} ${title}` })]}>
      <ComposeRecorderGlyph
        name={playing ? 'pause' : 'play_arrow'}
        color={disabled ? palette.onSurfaceVariant : palette.onSurface}
      />
    </FilledIconButton>
  </Host>;
}
