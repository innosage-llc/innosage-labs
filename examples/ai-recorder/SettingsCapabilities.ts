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
