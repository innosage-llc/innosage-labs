const { withAppBuildGradle, withMainApplication } = require('expo/config-plugins');

function replaceOne(contents, pattern, replacement) {
  if (contents.split(pattern).length !== 2) {
    throw new Error('Recorder packaged debug: unexpected Expo Android template.');
  }
  return contents.replace(pattern, replacement);
}

module.exports = function withRecorderPackagedAndroidDebug(config) {
  // This is a real Android Debug build. RNGP uses this list to *skip* bundling;
  // an empty list produces the embedded bundle even for Debug.
  config = withAppBuildGradle(config, config => {
    const results = config.modResults;
    if (results.language !== 'groovy' || /^\s*debuggableVariants\s*=/m.test(results.contents)) {
      throw new Error('Recorder packaged debug: unexpected React Gradle configuration.');
    }
    results.contents = replaceOne(results.contents, /^react \{/m, 'react {\n    debuggableVariants = []');
    // Never emit a release variant from this generated preview project.
    results.contents += '\nandroidComponents { beforeVariants(selector().all()) { variant ->\n' +
      '    if (variant.buildType != "debug") variant.enable = false\n} }\n';
    return config;
  });
  return withMainApplication(config, config => {
    const results = config.modResults;
    if (results.language !== 'kt' || !results.contents.includes('ExpoReactHostFactory.getDefaultReactHost(') ||
        /\buseDevSupport\s*=/.test(results.contents)) {
      throw new Error('Recorder packaged debug: unexpected native React host configuration.');
    }
    // Boot the embedded bundle, not Metro, while keeping Android debugging available.
    results.contents = replaceOne(results.contents, /^      context = applicationContext,$/m,
      '      context = applicationContext,\n      useDevSupport = false,');
    return config;
  });
};
