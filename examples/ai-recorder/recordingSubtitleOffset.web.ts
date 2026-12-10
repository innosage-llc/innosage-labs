import type { File } from './recorderFiles.web';
import { readMeetingEntry } from './meetingLibrary.web';
export async function recordingSubtitleOffset(recording: File) {
  return (await readMeetingEntry(recording.uri)).subtitleOffsetMs ?? 0;
}
