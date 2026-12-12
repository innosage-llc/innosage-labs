const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');
const { fullCommit, releaseCommitMetadata, releaseServiceMetadata } = require('../android-packaging.cjs');

module.exports = (config, { commit }) => {
  if (!fullCommit.test(commit ?? '')) throw new Error('Expected a full EAS build commit for the Android release stamp.');
  return withAndroidManifest(config, config => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, releaseCommitMetadata, 'git:' + commit);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, releaseServiceMetadata, 'production-free');
    return config;
  });
};
