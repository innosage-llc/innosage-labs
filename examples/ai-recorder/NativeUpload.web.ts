import { readMeetingEntry } from './meetingLibrary.web';
import { webServiceEnvironment } from './browserEnvironment.web';
import { services } from './ServiceConfig';
import { fetch } from './recorderHttp.web';

export const supportsProUpload = webServiceEnvironment() !== undefined;
export async function recordingDurationMillis(file: { uri: string }) {
  const entry = await readMeetingEntry(file.uri);
  return entry.audioDurationMillis ?? entry.durationMillis;
}
export async function uploadRecording(url: string, file: Blob, headers: Record<string, string>, signal?: AbortSignal) {
  const dest = new URL(url);
  if (!supportsProUpload || (dest.origin !== services.staging.routerURL && dest.origin !== services.production.routerURL) || !/^\/v1\/sessions\/tx_[\w-]+\/upload$/.test(dest.pathname)
    || dest.search || dest.hash || dest.username || dest.password) throw new Error('Unexpected Pro upload destination.');
  const uploadHeaders = new Headers(headers);
  uploadHeaders.delete('Content-Length'); // The browser supplies the length for a Blob body.
  const response = await fetch(dest.href, { method: 'POST', headers: uploadHeaders, body: file, redirect: 'error', signal });
  if (!response.ok) throw new Error('The service could not receive this audio. Check the status before retrying.');
}
