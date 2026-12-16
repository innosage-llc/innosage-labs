import { View } from 'react-native';
import { RecorderGlyph } from './RecorderGlyph';
import { libraryCameraGlyphSize } from './RecorderGlyph.types';
import { useTheme } from './theme';

export const libraryTileSize = 48;
const barHeights = [8.875, 14.0625, 7.5, 16.625, 10.375];
const videoWaveformScale = 0.625;

export function LibraryRecordingIcon({ video = false, empty = false }: { video?: boolean; empty?: boolean }) {
  const { mode, palette } = useTheme();
  const neutral = mode === 'light' ? '#646464' : palette.secondary;
  const scale = video ? videoWaveformScale : 1;
  const waveformWidth = 22 * scale;
  const markSize = video ? libraryCameraGlyphSize : waveformWidth;
  const tileSize = empty ? 64 : libraryTileSize;
  return (
    <View
      pointerEvents="none"
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={{
        width: tileSize,
        height: tileSize,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: empty ? 12 : 10,
        borderCurve: 'continuous',
        borderWidth: empty ? 0 : 1,
        borderColor: mode === 'light' ? '#E5E5E5' : palette.outlineVariant,
        backgroundColor: empty ? palette.surfaceContainer : mode === 'light' ? '#FFFFFF' : palette.surface,
      }}
    >
      <View style={{ width: markSize, height: markSize, justifyContent: 'center', direction: 'ltr' }}>
        {video ? <RecorderGlyph name="library_camera" color={neutral} /> : null}
        <View style={{
          position: 'absolute',
          top: 0,
          // Center the waveform in the body of the camera, whose inner edges are at x1.73 and x19.028.
          left: video ? 10.379 - waveformWidth / 2 : 0,
          width: waveformWidth,
          height: '100%',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 1.75 * scale,
        }}>
          {barHeights.map((height, index) => (
            <View key={height} style={{
              width: 3 * scale,
              height: height * scale,
              borderRadius: 1.5 * scale,
              backgroundColor: index === 2 ? '#E25A39' : neutral,
            }} />
          ))}
        </View>
      </View>
    </View>
  );
}
