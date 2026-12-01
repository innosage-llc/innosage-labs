const { withXcodeProject } = require('expo/config-plugins');

module.exports = config => withXcodeProject(config, config => {
  const project = config.modResults;
  const target = project.getFirstTarget();
  const phase = 'Include Recorder release symbols';
  if (!target.firstTarget.buildPhases.some(entry => entry.comment === phase)) {
    project.addBuildPhase([], 'PBXShellScriptBuildPhase', phase, target.uuid, {
      shellPath: '/bin/sh',
      shellScript: '/bin/bash "$SRCROOT/../scripts/ios-archive-symbols.sh"',
      runOnlyForDeploymentPostprocessing: true,
      alwaysOutOfDate: true,
    });
  }
  return config;
});
