import { Box, Host, IconButton } from '@expo/ui/jetpack-compose';
import { background, clip, semantics, Shapes, size } from '@expo/ui/jetpack-compose/modifiers';
import { ComposeRecorderGlyph } from './RecorderGlyph.android';
import { recordingButtonSizing } from './recording-button-sizing';
import { useTheme } from './theme';

export type PlayButtonProps = { playing: boolean; title: string; disabled: boolean; onPress: () => void };

export function PlayButton({ playing, title, disabled, onPress }: PlayButtonProps) {
  const { palette, mode } = useTheme();
  const action = playing ? 'Pause' : 'Play';
  const { androidTarget, iconFace } = recordingButtonSizing;
  return <Host matchContents colorScheme={mode}>
    <IconButton enabled={!disabled} onClick={onPress}
      modifiers={[size(androidTarget, androidTarget), semantics({ contentDescription: `${action} ${title}` })]}>
      <Box contentAlignment="center" modifiers={[
        size(iconFace, iconFace), clip(Shapes.Circle),
        background(disabled ? palette.surfaceContainerHigh : palette.surfaceContainerHighest),
      ]}>
        <ComposeRecorderGlyph
          name={playing ? 'pause' : 'play_arrow'}
          color={disabled ? palette.onSurfaceVariant : palette.onSurface}
        />
      </Box>
    </IconButton>
  </Host>;
}
