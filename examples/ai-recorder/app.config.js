const { staging, production } = require('./recorder-free-targets.json');

module.exports = ({ config }) => {
  const parityRelease = process.env.RECORDER_PARITY_ANDROID_RELEASE === '1';
  const stagingRelease = process.env.RECORDER_STAGING_ANDROID_RELEASE === '1';
  const iosVoice = process.env.RECORDER_IOS_VOICE_ENVIRONMENT;
  const internalTestFlight = process.env.RECORDER_IOS_INTERNAL_TESTFLIGHT === '1';
  const iosStore = process.env.EXPO_PUBLIC_RECORDER_IOS_APP_STORE === '1';
  const androidStore = process.env.EXPO_PUBLIC_RECORDER_ANDROID_STORE === '1';
  if (internalTestFlight && (iosStore || androidStore || iosVoice || parityRelease || stagingRelease ||
      process.env.EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES === '1' ||
      process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL !== staging ||
      process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL !== production)) {
    throw new Error('Internal TestFlight requires the two approved Recorder services and a single iOS profile.');
  }
  if (iosStore || androidStore) {
    if ((iosStore && androidStore) || iosVoice || parityRelease || stagingRelease ||
        process.env.EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES === '1' ||
        process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL ||
        process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL !== production) {
      throw new Error('A public store build requires Production Free only and a single platform.');
    }
    if (androidStore) return { ...config, platforms: ['android'] };
  }
  if (iosStore || internalTestFlight) {
    return {
      ...config,
      platforms: ['ios'],
      ios: { ...config.ios, infoPlist: { ...config.ios.infoPlist, ITSAppUsesNonExemptEncryption: false,
        ...(internalTestFlight ? { RecorderInternalTestFlight: true } : {}) } },
      plugins: [...(config.plugins ?? []), './plugins/withRecorderArchiveSymbols'],
    };
  }
  if (iosVoice && (!['production', 'staging'].includes(iosVoice) || stagingRelease || parityRelease)) {
    throw new Error('Select one mobile voice release environment.');
  }
  if (iosVoice && process.env.EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES === '1') {
    if (process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL !== staging ||
        (iosVoice === 'production' ? process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL !== production :
          !!process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL)) throw new Error('Invalid Free gateway inputs for this iOS release.');
    return { ...config, ios: { ...config.ios, buildNumber: '25', infoPlist: {
      ...config.ios.infoPlist, ITSAppUsesNonExemptEncryption: false, RecorderVoiceEnvironment: iosVoice,
    } } };
  }
  if (process.env.EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES === '1' && !stagingRelease && !parityRelease) {
    throw new Error('Device voice profiles require a qualified mobile release target.');
  }
  if (stagingRelease && (parityRelease || process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL)) {
    throw new Error('The Recorder Staging-only Android release must exclude the Production Free gateway.');
  }
  if ((parityRelease || stagingRelease) &&
      process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL?.replace(/\/$/, '') !== staging) {
    throw new Error('The Recorder Android release requires the approved Staging Free gateway build input.');
  }
  if (parityRelease && process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL?.replace(/\/$/, '') !== production) {
    throw new Error('The Recorder Android parity release requires the approved Production Free gateway build input.');
  }
  if ((stagingRelease || parityRelease) && process.env.EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES === '1') {
    return { ...config, android: { ...config.android, versionCode: 31 } };
  }
  return config;
};
