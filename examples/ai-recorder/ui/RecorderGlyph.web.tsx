import { libraryGlyphSizes, type RecorderGlyphProps } from './RecorderGlyph.types';
import { useTheme } from './theme';

export function RecorderGlyph({ name, color }: RecorderGlyphProps) {
  const { palette } = useTheme();
  const size = libraryGlyphSizes[name];
  return (
    <span
      aria-hidden="true"
      className="recorder-glyph"
      data-recorder-glyph={name}
      style={{
        color: color ?? palette.onSurfaceVariant,
        maskImage: `url("./icons/glyphs/${name}.svg")`,
        ...(size !== undefined ? { width: size, height: size, flexBasis: size } : undefined),
      }}
    />
  );
}
