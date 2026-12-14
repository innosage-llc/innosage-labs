const { withAppBuildGradle } = require('expo/config-plugins');

// The APK packager rewrites the ID after prebuild. Attach the guard to :app,
// independent of Expo autolinking: omitting recorder-interview must fail the
// release, not also omit the check. Other IDs do not need the sibling scripts.
const gate = `if (android.defaultConfig.applicationId in ['co.innosage.labs.airecorder.preview', 'co.innosage.labs.airecorder.github']) {
    apply from: rootProject.file('../../../scripts/recorder-gate/github-camera.gradle')
}`;

module.exports = config => withAppBuildGradle(config, config => {
  const gradle = config.modResults;
  if (gradle.language !== 'groovy') throw new Error('Recorder Camera gate requires a Groovy app build file.');
  if (!gradle.contents.includes(gate)) gradle.contents += '\n' + gate + '\n';
  return config;
});
