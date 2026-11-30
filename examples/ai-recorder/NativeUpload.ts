// Metro uses the native uploader on both mobile platforms.
export const supportsProUpload = false;

export async function recordingDurationMillis(_file: { uri: string }): Promise<number | undefined> {
  return undefined;
}

export async function uploadRecording(
  _url: string,
  _file: Blob,
  _headers: Record<string, string>,
  _signal?: AbortSignal,
): Promise<void> {
  throw new Error('InnoSage Pro uploads require the mobile app.');
}
