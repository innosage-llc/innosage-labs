import type { RecordingSummary } from './recording-display';

export type InterviewVideo = { importName?: string; id: string; createdAt: number; durationMs: number; hasAudio?: boolean; sizeBytes?: number; originalVideoBytes?: number };
// The public profile is also used by Play. Only a native camera-enabled build
// can open a saved video; the local-only preview must never acquire a service.
export function allowsInterviewAudio({ platform, camera, publicStore, stagingBridge }: {
  platform: string; camera: boolean; publicStore: boolean; stagingBridge: boolean;
}) {
  if (!camera) return false;
  if (platform === 'ios') return !publicStore && !stagingBridge;
  return platform === 'android' && publicStore !== stagingBridge;
}

const videoId = /^interview-\d{8}-\d{6}-[0-9a-f]{8}\.(?:mp4|mov)(?![\s\S])/;

// iPhone stores canonical UUID basenames in its private Saved directory.
const appleId = /^[0-9A-F]{8}-(?:[0-9A-F]{4}-){3}[0-9A-F]{12}\.(?:mp4|mov)(?![\s\S])/;
const validId = (id: string) => typeof id === 'string' && (videoId.test(id) || appleId.test(id));

export function interviewAudioFilename(id: string) {
  if (!validId(id)) throw new Error('Choose a saved video first.');
  return id.slice(0, -4) + '.m4a';
}

export function isInterviewVideo(value: InterviewVideo) {
  return validId(value.id) && Number.isFinite(value.createdAt)
    && value.createdAt > 0 && Number.isFinite(value.durationMs) && value.durationMs > 0;
}

/** A virtual Library key, never a URI passed to audio playback/transcription. */
export function interviewKey(id: string) {
  return 'recorder-interview:' + id;
}

export function interviewSummary(video: InterviewVideo): RecordingSummary {
  return {
    uri: interviewKey(video.id),
    label: video.importName ?? (video.originalVideoBytes ? 'Smaller copy' : 'Camera video'),
    smallerVideo: !!video.originalVideoBytes,
    videoKind: 'camera',
    createdAt: video.createdAt,
    recordedAt: video.importName ? undefined : video.createdAt,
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
