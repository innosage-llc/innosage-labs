import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import type { VoiceModule } from './deviceVoiceContract';
export type { DeviceProfile } from './deviceVoiceContract';

export const voiceModule = (Platform.OS === 'ios' || Platform.OS === 'android') && process.env.EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES === '1'
  ? requireOptionalNativeModule<VoiceModule>('RecorderVoice') : null;
const environment = voiceModule?.environment;
export const voiceService = voiceModule?.available && (environment === 'staging' || environment === 'production')
  ? environment : undefined;

export function supportsVoiceRealm(id: string) {
  return id === 'staging' ? voiceService !== undefined : id === 'production' && voiceService === 'production';
}
