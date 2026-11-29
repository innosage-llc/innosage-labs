import type { ServiceId } from './ServiceConfig';

export function settingsCapabilities(service: ServiceId, proUpload: boolean, freeRoute: boolean) {
  const direct = service === 'openai';
  return {
    // Keep the historic staging preference selectable even in an offline build.
    selectable: service !== 'production' || proUpload || freeRoute,
    canManageKey: direct || proUpload,
    freeRoute: !direct && freeRoute,
  };
}

export function settingsAvailability(service: ServiceId, caps: ReturnType<typeof settingsCapabilities>) {
  if (service === 'openai') return 'Recordings go directly to OpenAI using your project key and API quota. M4A recordings must be under 25 MB.';
  const name = service === 'production' ? 'Production' : 'Staging';
  const free = caps.freeRoute
    ? `${name} Free is configured in this build for recordings up to 15 minutes and 50 MB. Guest access is provisioned on the first explicit submission.`
    : `${name} Free is unavailable in this build.`;
  const pro = caps.canManageKey ? 'Pro requires a verified key and supports up to 4 hours and 512 MiB.' : 'Pro uploads are unavailable on this device.';
  return free + ' ' + pro;
}
