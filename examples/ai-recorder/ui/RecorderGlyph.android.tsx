import { Host, Icon } from '@expo/ui/jetpack-compose';
import MicIcon from '@expo/material-symbols/mic.xml';
import FolderIcon from '@expo/material-symbols/folder.xml';
import SettingsIcon from '@expo/material-symbols/settings.xml';
import DownloadIcon from '@expo/material-symbols/download.xml';
import AudioFileIcon from '@expo/material-symbols/audio_file.xml';
import FiberManualRecordIcon from '@expo/material-symbols/fiber_manual_record.xml';
import StopIcon from '@expo/material-symbols/stop.xml';
import PlayArrowIcon from '@expo/material-symbols/play_arrow.xml';
import PauseIcon from '@expo/material-symbols/pause.xml';
import ArticleIcon from '@expo/material-symbols/article.xml';
import MoreHorizIcon from '@expo/material-symbols/more_horiz.xml';
import ArrowBackIcon from '@expo/material-symbols/arrow_back.xml';
import CheckIcon from '@expo/material-symbols/check.xml';
import ErrorIcon from '@expo/material-symbols/error.xml';
import DeleteIcon from '@expo/material-symbols/delete.xml';
import { libraryGlyphSizes, type RecorderGlyphProps } from './RecorderGlyph.types';
import { useTheme } from './theme';

const icons = {
  mic: MicIcon,
  folder: FolderIcon,
  settings: SettingsIcon,
  add: require('../assets/recorder-glyphs/add.android.xml'),
  download: DownloadIcon,
  audio_file: AudioFileIcon,
  recording_clock: require('../assets/recorder-glyphs/recording_clock.android.xml'),
  audio_note: require('../assets/recorder-glyphs/audio_note.android.xml'),
  library_camera: require('../assets/recorder-glyphs/library_camera.android.xml'),
  fiber_manual_record: FiberManualRecordIcon,
  stop: StopIcon,
  play_arrow: PlayArrowIcon,
  pause: PauseIcon,
  article: ArticleIcon,
  share: require('../assets/recorder-glyphs/share.android.xml'),
  more_horiz: MoreHorizIcon,
  arrow_back: ArrowBackIcon,
  check: CheckIcon,
  error: ErrorIcon,
  delete: DeleteIcon,
};

export function ComposeRecorderGlyph({ name, color, size = libraryGlyphSizes[name] ?? 24 }: RecorderGlyphProps) {
  const { palette } = useTheme();
  return <Icon source={icons[name]} size={size} tint={color ?? palette.onSurfaceVariant} />;
}

export function RecorderGlyph(props: RecorderGlyphProps) {
  const size = props.size ?? libraryGlyphSizes[props.name];
  if (size !== undefined) {
    return <Host style={{ width: size, height: size }}><ComposeRecorderGlyph {...props} /></Host>;
  }
  return <Host matchContents><ComposeRecorderGlyph {...props} /></Host>;
}
