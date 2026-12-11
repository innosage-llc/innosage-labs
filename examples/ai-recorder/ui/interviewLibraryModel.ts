import type { RecordingSummary } from './recording-display';

export type InterviewVideo = { id: string; createdAt: number; durationMs: number };
const videoId = /^interview-\d{8}-\d{6}-[0-9a-f]{8}\.mp4(?![\s\S])/;

export function interviewAudioFilename(id: string) {
  if (!videoId.test(id)) throw new Error('Choose a saved video first.');
  return id.slice(0, -4) + '.m4a';
}

export function isInterviewVideo(value: InterviewVideo) {
  return videoId.test(value.id) && Number.isFinite(value.createdAt)
    && value.createdAt > 0 && Number.isFinite(value.durationMs) && value.durationMs > 0;
}

/** A virtual Library key, never a URI passed to audio playback/transcription. */
export function interviewKey(id: string) {
  return 'recorder-interview:' + id;
}

export function interviewSummary(video: InterviewVideo): RecordingSummary {
  return {
    uri: interviewKey(video.id),
    label: 'Interview video',
    createdAt: video.createdAt,
    recordedAt: video.createdAt,
    durationSeconds: video.durationMs / 1000,
  };
}

export function mergeInterviews(current: readonly InterviewVideo[], entries: readonly InterviewVideo[]) {
  const byId = new Map<string, InterviewVideo>();
  for (const video of [...current, ...entries]) {
    if (isInterviewVideo(video)) byId.set(video.id, video);
  }
  return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
}
