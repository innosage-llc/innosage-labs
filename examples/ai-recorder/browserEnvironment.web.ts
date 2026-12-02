import type { InnoSageServiceId } from './ServiceConfig';

export function browserServiceForHost(host: string): InnoSageServiceId | undefined {
  if (host === 'recorder.innosage.co') return 'production';
  if (host === 'recorder-staging.innosage.co' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return 'staging';
}
export function webServiceEnvironment() {
  return browserServiceForHost(globalThis.location?.hostname ?? '');
}
