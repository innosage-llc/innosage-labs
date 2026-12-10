import type { InnoSageServiceId, ServiceId } from './ServiceConfig';

export function browserServiceForHost(host: string): InnoSageServiceId | undefined {
  if (host === 'recorder.innosage.co') return 'production';
  if (host === 'recorder-staging.innosage.co' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return 'staging';
}
export function webServiceEnvironment() {
  return browserServiceForHost(globalThis.location?.hostname ?? '');
}

export function browserServicesForHost(host: string): readonly ServiceId[] {
  const preferred = browserServiceForHost(host);
  if (!preferred) return ['openai'];
  return [preferred, preferred === 'staging' ? 'production' : 'staging', 'openai'];
}

export function webServiceChoices() {
  return browserServicesForHost(globalThis.location?.hostname ?? '');
}
