import { I18nManager, Image } from 'react-native';
import type { RecorderGlyphProps } from './RecorderGlyph.types';
import { useTheme } from './theme';

const icons = {
  mic: require('../assets/recorder-glyphs/mic.svg'),
  folder: require('../assets/recorder-glyphs/folder.svg'),
  settings: require('../assets/recorder-glyphs/settings.svg'),
  download: require('../assets/recorder-glyphs/download.svg'),
  audio_file: require('../assets/recorder-glyphs/audio_file.svg'),
  fiber_manual_record: require('../assets/recorder-glyphs/fiber_manual_record.svg'),
  stop: require('../assets/recorder-glyphs/stop.svg'),
  play_arrow: require('../assets/recorder-glyphs/play_arrow.svg'),
  pause: require('../assets/recorder-glyphs/pause.svg'),
  article: require('../assets/recorder-glyphs/article.svg'),
  share: require('../assets/recorder-glyphs/share.svg'),
  more_horiz: require('../assets/recorder-glyphs/more_horiz.svg'),
  arrow_back: require('../assets/recorder-glyphs/arrow_back.svg'),
  check: require('../assets/recorder-glyphs/check.svg'),
  error: require('../assets/recorder-glyphs/error.svg'),
  delete: require('../assets/recorder-glyphs/delete.svg'),
};

export function RecorderGlyph({ name, color }: RecorderGlyphProps) {
  const { palette } = useTheme();
  return (
    <Image accessible={false} source={icons[name]} style={{
      width: 20,
      height: 20,
      tintColor: color ?? palette.onSurfaceVariant,
      transform: [{ scaleX: name === 'arrow_back' && I18nManager.isRTL ? -1 : 1 }],
    }} />
  );
}
