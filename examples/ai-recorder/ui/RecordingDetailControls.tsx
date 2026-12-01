import { FilledIconButton, Host, Row, Text, TextButton } from '@expo/ui/jetpack-compose';
import { defaultMinSize, fillMaxWidth, semantics, size } from '@expo/ui/jetpack-compose/modifiers';
import { ComposeRecorderGlyph } from './RecorderGlyph.android';
import { useTheme } from './theme';
import type { RecorderGlyphName } from './RecorderGlyph.types';

export type DetailActionProps = {
  label: string; recording: string; icon: RecorderGlyphName; disabled: boolean; onPress: () => void;
};
export type PlayButtonProps = { playing: boolean; title: string; disabled: boolean; onPress: () => void };

export function DetailAction({ label, recording, icon, disabled, onPress }: DetailActionProps) {
  const { palette, mode, spacing, typography } = useTheme();
  return <Host colorScheme={mode} matchContents={{ vertical: true }} style={{ width: '100%' }}>
    <TextButton onClick={onPress} enabled={!disabled}
      colors={{ contentColor: palette.onSurface, disabledContentColor: palette.onSurfaceVariant }}
      contentPadding={{ start: 0, end: 0, top: spacing.sm, bottom: spacing.sm }}
      modifiers={[fillMaxWidth(), defaultMinSize({ minHeight: 56 }), semantics({ contentDescription: `${label} for ${recording}` })]}>
      <Row modifiers={[fillMaxWidth()]} verticalAlignment="center" horizontalArrangement={{ spacedBy: spacing.lg }}>
        <ComposeRecorderGlyph name={icon} color={disabled ? palette.onSurfaceVariant : palette.onSurface} />
        <Text style={typography.body}>{label}</Text>
      </Row>
    </TextButton>
  </Host>;
}

export function PlayButton({ playing, title, disabled, onPress }: PlayButtonProps) {
  const { palette, mode } = useTheme();
  const action = playing ? 'Pause' : 'Play';
  return <Host matchContents colorScheme={mode}>
    <FilledIconButton enabled={!disabled} onClick={onPress}
      colors={{
        containerColor: palette.primary,
        contentColor: palette.onPrimary,
        disabledContainerColor: palette.surfaceContainerHigh,
        disabledContentColor: palette.onSurfaceVariant,
      }}
      modifiers={[size(60, 60), semantics({ contentDescription: `${action} ${title}` })]}>
      <ComposeRecorderGlyph
        name={playing ? 'pause' : 'play_arrow'}
        color={disabled ? palette.onSurfaceVariant : palette.onPrimary}
      />
    </FilledIconButton>
  </Host>;
}
