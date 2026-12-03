export type RecorderGlyphName =
  | 'mic'
  | 'folder'
  | 'settings'
  | 'download'
  | 'audio_file'
  | 'recording_clock'
  | 'audio_note'
  | 'fiber_manual_record'
  | 'stop'
  | 'play_arrow'
  | 'pause'
  | 'article'
  | 'share'
  | 'more_horiz'
  | 'arrow_back'
  | 'check'
  | 'error'
  | 'delete';

export type RecorderGlyphProps = {
  name: RecorderGlyphName;
  color?: string;
};
