import { webServiceEnvironment } from './browserEnvironment.web';
import type { ServiceId } from './ServiceConfig';
export const defaultRealm = (): ServiceId => webServiceEnvironment() ?? 'openai';
export function assertServiceAllowed(id: ServiceId) {
  if (id !== 'openai' && id !== defaultRealm()) throw new Error('This service belongs to a different Recorder environment.');
}
