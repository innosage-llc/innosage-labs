import { Platform } from 'react-native';

export const iosAppStore = Platform.OS === 'ios' && process.env.EXPO_PUBLIC_RECORDER_IOS_APP_STORE === '1';
