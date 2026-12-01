import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import type { InnoSageServiceId } from './ServiceConfig';

export type DeviceProfile = { id: string; name: string; learningConsent?: boolean };
type VoiceModule = {
  available: boolean;
  environment: InnoSageServiceId;
  profiles(scope: string): Promise<DeviceProfile[]>;
  enroll(scope: string, uri: string, name: string, consent: boolean): Promise<void>;
  addSample(scope: string, uri: string, id: string, consent: boolean): Promise<boolean>;
  excerptAudio(uri: string, hash: string, start: number, end: number): Promise<string>;
  addExcerpt(scope: string, uri: string, hash: string, start: number, end: number, id: string, consent: boolean): Promise<boolean>;
  createAndAssignExcerpt(scope: string, meeting: string, uri: string, hash: string, window: string,
    name: string, consent: boolean): Promise<string>;
  remove(scope: string, id: string): Promise<void>;
  assignments(scope: string, meeting: string): Promise<Record<string, string>>;
  undoSamples(scope: string, meeting: string, speaker: string, id: string, token: string): Promise<number>;
  beginLearning(scope: string, meeting: string, speaker: string, id: string, consent: boolean): Promise<string>;
  learnAssignment(scope: string, meeting: string, speaker: string, id: string, uri: string, hash: string, plan: string, token: string): Promise<number>;
  assign(scope: string, meeting: string, speaker: string, id: string | null): Promise<void>;
  match(scope: string, uri: string, hash: string, plan: string, ids: string[], minimumCosine: number, minimumLead: number): Promise<string[]>;
};

export const voiceModule = (Platform.OS === 'ios' || Platform.OS === 'android') && process.env.EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES === '1'
  ? requireOptionalNativeModule<VoiceModule>('RecorderVoice') : null;
const environment = voiceModule?.environment;
export const voiceService = voiceModule?.available && (environment === 'staging' || environment === 'production')
  ? environment : undefined;

export function supportsVoiceRealm(id: string) {
  return id === 'staging' ? voiceService !== undefined : id === 'production' && voiceService === 'production';
}
