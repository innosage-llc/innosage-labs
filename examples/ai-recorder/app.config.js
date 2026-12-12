const { staging, production } = require('./recorder-free-targets.json');
const { packagedAndroidPreview } = require('./android-packaging.cjs');

module.exports = ({ config }) => {
  const packagedPreview = packagedAndroidPreview(config, process.env);
  if (packagedPreview) return packagedPreview;
  const parityRelease = process.env.RECORDER_PARITY_ANDROID_RELEASE === '1';
  const stagingRelease = process.env.RECORDER_STAGING_ANDROID_RELEASE === '1';
  const iosVoice = process.env.RECORDER_IOS_VOICE_ENVIRONMENT;
  const localVoiceProfiles = process.env.EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES === '1';
  const internalTestFlight = process.env.RECORDER_IOS_INTERNAL_TESTFLIGHT === '1';
  const iosStore = process.env.EXPO_PUBLIC_RECORDER_IOS_APP_STORE === '1';
  const androidStore = process.env.EXPO_PUBLIC_RECORDER_ANDROID_STORE === '1';
  const cameraPreview = process.env.RECORDER_ANDROID_INTERVIEW_VERIFICATION === '1';
  const mainCamera = process.env.RECORDER_ANDROID_MAIN_CAMERA_STAGING === '1';
  const mainCommit = process.env.RECORDER_ANDROID_MAIN_COMMIT;
  const cameraBridge = process.env.EXPO_PUBLIC_RECORDER_INTERVIEW_STAGING_BRIDGE === '1';
  if ((!mainCamera && mainCommit) || (mainCamera && (cameraPreview || !cameraBridge ||
      mainCommit?.length !== 40 || !/^[a-f0-9]{40}$/.test(mainCommit)))) {
    throw new Error('The internal main camera build requires a full commit and the Staging-only camera bridge.');
  }
  if (cameraBridge && !cameraPreview && !mainCamera) throw new Error('The Staging bridge requires an internal camera build.');
  if (cameraPreview || mainCamera) {
    if (parityRelease || stagingRelease || iosVoice || localVoiceProfiles || internalTestFlight ||
        iosStore || androidStore || process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL) {
      throw new Error('Camera preview requires an isolated local Android verification build.');
    }
    const gateway = process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL;
    if (cameraBridge ? gateway !== staging : !!gateway) {
      throw new Error(cameraBridge ? 'The camera bridge requires the exact Staging Free gateway.'
        : 'Camera preview requires an isolated local Android verification build.');
    }
    if (mainCamera) {
      const short = mainCommit.slice(0, 12);
      return { ...config, name: 'AI Recorder Main ' + short, version: config.version + '-main-' + short,
        platforms: ['android'], android: {
          ...config.android, package: 'co.innosage.labs.airecorder.main.c' + short,
          allowBackup: false, versionCode: 1,
        } };
    }
    return { ...config, name: 'AI Recorder Camera Preview', platforms: ['android'], android: {
      ...config.android, package: 'co.innosage.labs.airecorder.cameraverify', allowBackup: false,
      // The separately installed preview must upgrade its previous verification build without touching Recorder.
      versionCode: cameraBridge ? 69 : 68,
    } };
  }
  if (internalTestFlight && (iosStore || androidStore || parityRelease || stagingRelease ||
      iosVoice !== 'production' || !localVoiceProfiles ||
      process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL !== staging ||
      process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL !== production)) {
    throw new Error('Internal TestFlight requires iOS local voice profiles and both approved Recorder services.');
  }
  if (iosStore || androidStore) {
    if ((iosStore && androidStore) || iosVoice || parityRelease || stagingRelease ||
        localVoiceProfiles ||
        process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL ||
        process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL !== production) {
      throw new Error('A public store build requires Production Free only and a single platform.');
    }
    if (androidStore) {
      const commit = process.env.EAS_BUILD_GIT_COMMIT_HASH;
      return {
        ...config,
        platforms: ['android'],
        ...(process.env.EAS_BUILD_PROFILE === 'playstore' && commit
          ? { plugins: [...(config.plugins ?? []), ['./plugins/withRecorderAndroidReleaseStamp', { commit }]] }
          : {}),
      };
    }
  }
  if (iosStore || internalTestFlight) {
    return {
      ...config,
      platforms: ['ios'],
      ios: { ...config.ios, infoPlist: { ...config.ios.infoPlist, ITSAppUsesNonExemptEncryption: false,
        ...(internalTestFlight ? { RecorderInternalTestFlight: true, RecorderVoiceEnvironment: iosVoice } : {}) } },
      plugins: [...(config.plugins ?? []), './plugins/withRecorderArchiveSymbols'],
    };
  }
  if (iosVoice && (!['production', 'staging'].includes(iosVoice) || stagingRelease || parityRelease)) {
    throw new Error('Select one mobile voice release environment.');
  }
  if (iosVoice && localVoiceProfiles) {
    if (process.env.EXPO_PUBLIC_RECORDER_GATEWAY_URL !== staging ||
        (iosVoice === 'production' ? process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL !== production :
          !!process.env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL)) throw new Error('Invalid Free gateway inputs for this iOS release.');
    return { ...config, ios: { ...config.ios, buildNumber: '25', infoPlist: {
      ...config.ios.infoPlist, ITSAppUsesNonExemptEncryption: false, RecorderVoiceEnvironment: iosVoice,
    } } };
  }
  if (localVoiceProfiles && !stagingRelease && !parityRelease) {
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
  return config;
};
