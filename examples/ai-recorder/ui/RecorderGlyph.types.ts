export type RecorderGlyphName =
  | 'mic'
  | 'folder'
  | 'settings'
  | 'add'
  | 'download'
  | 'audio_file'
  | 'recording_clock'
  | 'audio_note'
  | 'library_camera'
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

export const libraryMetadataGlyphSize = 14;
export const libraryCameraGlyphSize = 27;

export const libraryGlyphSizes: Partial<Record<RecorderGlyphName, number>> = {
  recording_clock: libraryMetadataGlyphSize,
  audio_note: libraryMetadataGlyphSize,
  library_camera: libraryCameraGlyphSize,
};

export type RecorderGlyphProps = {
  name: RecorderGlyphName;
  color?: string;
  size?: number;
};
