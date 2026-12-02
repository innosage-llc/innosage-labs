import { voiceService } from './DeviceVoiceNative';
import type { ServiceId } from './ServiceConfig';
export const defaultRealm = () => voiceService;
export function assertServiceAllowed(_id: ServiceId) {}
