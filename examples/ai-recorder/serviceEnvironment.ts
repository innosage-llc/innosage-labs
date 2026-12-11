import { voiceService } from './DeviceVoiceNative';
import type { ServiceId } from './ServiceConfig';
import { packagedAndroidStaging } from './ReleaseMode';

export const defaultRealm = () => packagedAndroidStaging ? 'staging' : voiceService;
export function assertServiceAllowed(id: ServiceId) {
  if (packagedAndroidStaging && id !== 'staging') {
    throw new Error('This Android verification build only uses the Staging transcription service.');
  }
}
