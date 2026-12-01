import { Platform } from 'react-native';
import { recorderFreeTargets } from './GatewayGuest';
import allowedTargets from './recorder-free-targets.json';
import { publicStore } from './ReleaseMode';

export const targets = recorderFreeTargets(allowedTargets, {
  staging: process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL,
  production: process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL,
}, publicStore ? 'public-store' : Platform.OS === 'android' ? 'android' : 'other');
