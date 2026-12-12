import { Platform } from 'react-native';

// Temporary same-package bridge for existing Android camera-preview installations.
export const stagingInterviewBridge = Platform.OS === 'android' &&
  process.env.EXPO_PUBLIC_RECORDER_INTERVIEW_STAGING_BRIDGE === '1';

export const publicStore =
  (Platform.OS === 'ios' && process.env.EXPO_PUBLIC_RECORDER_IOS_APP_STORE === '1') ||
  (Platform.OS === 'android' && process.env.EXPO_PUBLIC_RECORDER_ANDROID_STORE === '1');

export const packagedAndroidStaging = Platform.OS === 'android' &&
  (process.env.EXPO_PUBLIC_RECORDER_ANDROID_PACKAGING_LANE === 'pr' ||
    process.env.EXPO_PUBLIC_RECORDER_ANDROID_PACKAGING_LANE === 'main');
