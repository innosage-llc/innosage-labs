import { webServiceChoices, webServiceEnvironment } from './browserEnvironment.web';
import type { ServiceId } from './ServiceConfig';
export const defaultRealm = (): ServiceId => webServiceEnvironment() ?? 'openai';
export function assertServiceAllowed(id: ServiceId) {
  if (!webServiceChoices().includes(id)) throw new Error('This service is unavailable on this Recorder website.');
}
