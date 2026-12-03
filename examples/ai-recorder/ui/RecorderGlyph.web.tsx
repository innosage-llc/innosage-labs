import type { RecorderGlyphProps } from './RecorderGlyph.types';
import { useTheme } from './theme';

export function RecorderGlyph({ name, color }: RecorderGlyphProps) {
  const { palette } = useTheme();
  const isMetadataGlyph = name === 'recording_clock' || name === 'audio_note';
  return (
    <span
      aria-hidden="true"
      className="recorder-glyph"
      data-recorder-glyph={name}
      style={{
        color: color ?? palette.onSurfaceVariant,
        maskImage: `url("./icons/glyphs/${name}.svg")`,
        ...(isMetadataGlyph ? { width: 16, height: 16, flexBasis: 16 } : undefined),
      }}
    />
  );
}
