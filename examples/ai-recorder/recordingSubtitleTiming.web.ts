import type { File } from './recorderFiles.web';
import { readMeetingEntry } from './meetingLibrary.web';
export async function recordingSubtitleTiming(recording: File) {
  const { subtitleOffsetMs, subtitleVideoDurationMs } = await readMeetingEntry(recording.uri);
  if (subtitleOffsetMs === undefined) return;
  return { offsetMs: subtitleOffsetMs, durationMs: subtitleVideoDurationMs };
}
