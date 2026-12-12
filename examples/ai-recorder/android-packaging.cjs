const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { expo } = require('./app.json');
const { staging, production } = require('./recorder-free-targets.json');

const productionId = 'co.innosage.labs.airecorder';
const lanes = ['pr', 'main'];
const fullCommit = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const laneVar = 'RECORDER_ANDROID_PACKAGING_LANE';
const commitVar = 'RECORDER_ANDROID_PACKAGING_COMMIT';
const branchVar = 'RECORDER_ANDROID_PACKAGING_BRANCH';
const publicLaneVar = 'EXPO_PUBLIC_RECORDER_ANDROID_PACKAGING_LANE';
const releaseCommitMetadata = productionId + '.packaging.SOURCE_COMMIT';
const releaseServiceMetadata = productionId + '.packaging.SERVICE';

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

const canonical = /^(?:git@github\.com:|https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)innosage-llc\/innosage-labs(?:\.git)?$/;
const mainRef = 'refs/remotes/origin/main';

function git(...args) {
  return execFileSync('git', args, { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function assertCheckout(commit, lane) {
  requireThat(fullCommit.test(commit ?? '') && git('rev-parse', 'HEAD') === commit,
    'Check out the exact approved full commit SHA before packaging.');
  requireThat(git('status', '--porcelain=v1', '--untracked-files=all') === '',
    'Use a clean isolated worktree; packaging does not include uncommitted changes.');
  const branch = git('branch', '--show-current');
  if (lane !== 'pr') {
    requireThat(canonical.test(git('remote', 'get-url', 'origin')),
      'The main/release lane requires the canonical InnoSage Labs origin.');
    git('merge-base', '--is-ancestor', commit, mainRef);
  }
  if (lane === 'release') {
    requireThat(branch === 'release' && git('rev-parse', '--verify', 'refs/remotes/origin/release') === commit,
      'Only the release branch at the fetched origin/release tip can use the store profile.');
  }
  return branch;
}

function storeCommit(env) {
  // EAS unpacks a source archive without Git. Verify the real checkout both at
  // local Expo config resolution and immediately before starting EAS.
  if (env.EAS_BUILD !== 'true') {
    assertCheckout(git('rev-parse', 'HEAD'), 'release');
    return null;
  }
  requireThat(env.EAS_BUILD_PLATFORM === 'android' && env.EAS_BUILD_PROFILE === 'playstore' &&
    fullCommit.test(env.EAS_BUILD_GIT_COMMIT_HASH ?? ''), 'Expected an Android playstore build with its full source SHA.');
  return env.EAS_BUILD_GIT_COMMIT_HASH;
}

function previewIdentity(lane, commit, branch) {
  requireThat(lanes.includes(lane), 'Expected pr or main Android preview lane.');
  requireThat(fullCommit.test(commit ?? ''), 'Use the exact full, lowercase Git commit SHA.');
  requireThat(typeof branch === 'string' && branch.length > 0 && branch !== 'release' &&
    ((lane === 'main') === (branch === 'main')), 'Preview lane must match the checked-out branch.');
  // Git permits slashes, punctuation, Unicode and case differences. Preserve the
  // exact ref in the digest even when its Android-safe label is identical.
  const label = branch.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 26);
  const key = createHash('sha256').update(branch).digest('hex').slice(0, 16);
  const short = commit.slice(0, 12);
  return {
    lane, branch, commit, short,
    applicationId: productionId + (lane === 'main' ? '.main' : '.pr.b_' + label + '_' + key),
    // Equal version codes allow local reinstalls even after rebases. Store
    // versioning remains separate and strictly increasing.
    versionCode: 1,
    filename: lane + '-' + short + '.apk',
    versionName: expo.version + '-' + lane + '-' + short,
    debuggable: true,
    service: 'staging',
  };
}

function clearRecorderEnvironment(original) {
  return Object.fromEntries(Object.entries(original).filter(([key]) =>
    !/^(?:EXPO_PUBLIC_RECORDER_|RECORDER_(?:ANDROID_|IOS_|PARITY_ANDROID_|STAGING_ANDROID_)|EAS_NO_VCS$|EAS_BUILD(?:_|$)|EXPO_NO_CLIENT_ENV_VARS$)/.test(key)));
}

function previewEnvironment(identity, original) {
  return {
    ...clearRecorderEnvironment(original), CI: '1', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1', EXPO_NO_DOTENV: '1',
    [laneVar]: identity.lane, [commitVar]: identity.commit, [branchVar]: identity.branch,
    [publicLaneVar]: identity.lane,
    ...(identity.lane === 'main' ? {
      RECORDER_ANDROID_MAIN_CAMERA_STAGING: '1',
      RECORDER_ANDROID_MAIN_COMMIT: identity.commit,
      EXPO_PUBLIC_RECORDER_INTERVIEW_STAGING_BRIDGE: '1',
    } : {}),
    EXPO_PUBLIC_RECORDER_GATEWAY_URL: staging,
    EXPO_PUBLIC_RECORDER_DRAFT_SHARE_ENV: 'staging',
  };
}

function releaseEnvironment(original) {
  return { ...clearRecorderEnvironment(original), CI: '1', EXPO_NO_DOTENV: '1' };
}

function parsePreviewSigner(output) {
  // Build Tools 35/36 report "Signer #1"; 37 reports "V2 Signer:"
  // and may repeat the same cert under multiple Android signing schemes.
  const signers = output.split(/\r?\n/).flatMap(line => {
    const match = line.match(/^(?:Signer #\d+|V\d+(?:\.\d+)? Signer(?: #\d+)?):?\s+certificate (DN|SHA-256 digest): (.+)$/);
    return match ? [{ key: match[1], value: match[2] }] : [];
  });
  const dns = signers.filter(x => x.key === 'DN');
  const shas = new Set(signers.filter(x => x.key === 'SHA-256 digest').map(x => x.value.toLowerCase()));
  const [sha] = shas;
  requireThat(shas.size === 1 && digest.test(sha ?? '') && dns.length > 0 &&
    dns.every(x => /(?:^|,\s*)CN=Android Debug(?:,|$)/.test(x.value)),
  'Preview must have one Android debug signer, never a production signer.');
  return sha;
}

function packagedAndroidPreview(config, env) {
  // The two internal, non-distributable test harnesses also run on detached
  // source snapshots. Neither should install over the store app or a preview.
  const qa = env.RECORDER_ANDROID_QA_DEBUG;
  if (qa !== undefined) {
    requireThat(['startup', 'interruption'].includes(qa) && config.android?.package === productionId &&
      !Object.keys(env).some(key => key !== 'RECORDER_ANDROID_QA_DEBUG' &&
        /^(EXPO_PUBLIC_RECORDER_|RECORDER_(ANDROID_|STAGING_ANDROID_|PARITY_ANDROID_|IOS_)|EAS_BUILD)/.test(key) && env[key]),
    'Use an isolated Android QA build without service, store or preview inputs.');
    return {
      ...config, platforms: ['android'], name: 'AI Recorder QA ' + qa,
      android: { ...config.android, package: productionId + '.qa.' + qa, allowBackup: false },
      plugins: [...(config.plugins ?? []), './plugins/withRecorderPackagedAndroidDebug'],
    };
  }
  if (![laneVar, commitVar, branchVar, publicLaneVar].some(key => env[key] !== undefined)) return null;
  const identity = previewIdentity(env[laneVar], env[commitVar], env[branchVar]);
  requireThat(config.android?.package === productionId, 'The canonical Recorder Android app ID changed.');
  requireThat(env[publicLaneVar] === identity.lane &&
    env.EXPO_PUBLIC_RECORDER_GATEWAY_URL === staging &&
    env.EXPO_PUBLIC_RECORDER_DRAFT_SHARE_ENV === 'staging',
  'Packaged Android previews require the exact Staging-only inputs.');
  const camera = identity.lane === 'main';
  requireThat(env.RECORDER_ANDROID_MAIN_CAMERA_STAGING === (camera ? '1' : undefined) &&
    env.RECORDER_ANDROID_MAIN_COMMIT === (camera ? identity.commit : undefined) &&
    env.EXPO_PUBLIC_RECORDER_INTERVIEW_STAGING_BRIDGE === (camera ? '1' : undefined),
  'Only main previews can enable the commit-bound Staging camera.');
  const forbidden = [
    'RECORDER_IOS_INTERNAL_TESTFLIGHT', 'RECORDER_IOS_VOICE_ENVIRONMENT',
    'RECORDER_PARITY_ANDROID_RELEASE', 'RECORDER_STAGING_ANDROID_RELEASE',
    'RECORDER_ANDROID_INTERVIEW_VERIFICATION', 'EAS_BUILD_PROFILE',
    'EXPO_PUBLIC_RECORDER_IOS_APP_STORE', 'EXPO_PUBLIC_RECORDER_ANDROID_STORE',
    'EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL', 'EXPO_PUBLIC_RECORDER_LOCAL_VOICE_PROFILES',
    'EXPO_NO_CLIENT_ENV_VARS',
  ];
  requireThat(!forbidden.some(key => env[key]),
    'Packaged Android previews require Staging and cannot mix with store, legacy, production, or voice overrides.');
  return {
    ...config,
    name: 'AI Recorder ' + identity.lane.toUpperCase() + ' ' + identity.short,
    version: identity.versionName,
    platforms: ['android'],
    android: { ...config.android, package: identity.applicationId, versionCode: identity.versionCode, allowBackup: false },
    plugins: [...(config.plugins ?? []), './plugins/withRecorderPackagedAndroidDebug'],
  };
}

function verifyExistingReleaseProfile(eas) {
  const profile = eas.build?.playstore;
  const env = profile?.env ?? {};
  requireThat(expo.android.package === productionId &&
    profile?.distribution === 'store' && profile.developmentClient === false &&
    eas.cli?.appVersionSource === 'remote' && profile.autoIncrement === true &&
    profile.extends === undefined && profile.android?.buildType === 'app-bundle' &&
    [undefined, 'remote'].includes(profile.credentialsSource) &&
    [undefined, 'remote'].includes(profile.android.credentialsSource) &&
    profile.android.gradleCommand === undefined && !profile.android.withoutCredentials &&
    !profile.withoutCredentials &&
    Object.keys(env).sort().join(',') ===
      'EXPO_PUBLIC_RECORDER_ANDROID_STORE,EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL' &&
    env.EXPO_PUBLIC_RECORDER_ANDROID_STORE === '1' &&
    env.EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL === production,
  'The existing EAS playstore profile is not the approved Production Free AAB configuration.');
  return 'playstore';
}

function parseBundleManifest(xml) {
  const manifest = xml.match(/<manifest(?:\s[^>]*|)>/)?.[0] ?? '';
  const application = xml.match(/<application(?:\s[^>]*|)>/)?.[0] ?? '';
  const field = (tag, name) => tag.match(new RegExp('(?:^|\\s)' + name + '="([^"]*)"'))?.[1];
  requireThat(manifest && application, 'bundletool did not return a base manifest.');
  const debuggable = field(application, 'android:debuggable');
  const testOnly = field(application, 'android:testOnly');
  const metadata = name => {
    const items = [...xml.matchAll(/<meta-data\s[^>]*>/g)].map(([tag]) => tag)
      .filter(tag => field(tag, 'android:name') === name);
    requireThat(items.length === 1, 'Expected one signed Android build provenance entry.');
    return field(items[0], 'android:value');
  };
  requireThat((debuggable === undefined || debuggable === 'false') &&
    (testOnly === undefined || testOnly === 'false'), 'Production AAB must not be debuggable or test-only.');
  return { applicationId: field(manifest, 'package'), versionCode: Number(field(manifest, 'android:versionCode')),
    versionName: field(manifest, 'android:versionName'), debuggable: false,
    sourceCommit: metadata(releaseCommitMetadata)?.replace(/^git:/, ''), service: metadata(releaseServiceMetadata) };
}

function releaseReceipt({ commit, build, manifest, previous, sha256, signer, expectedSigner, bytes }) {
  requireThat(fullCommit.test(commit ?? '') && build.gitCommitHash === commit &&
    build.status === 'FINISHED' && build.platform === 'ANDROID' && build.distribution === 'STORE' &&
    build.appIdentifier === productionId &&
    build.buildProfile === 'playstore' && typeof build.id === 'string' && build.id.length > 0,
  'The completed EAS playstore build receipt does not match the approved main commit.');
  requireThat(manifest.applicationId === productionId && manifest.debuggable === false,
    'The AAB must keep the production app ID and be non-debuggable.');
  requireThat(manifest.sourceCommit === commit && manifest.service === 'production-free',
    'The signed manifest must bind the exact commit and Production Free service.');
  requireThat(Number.isSafeInteger(previous) && previous >= 0 && Number.isSafeInteger(manifest.versionCode) &&
    manifest.versionCode > previous && manifest.versionCode <= 2_100_000_000 &&
    manifest.versionCode === Number(build.appBuildVersion) && manifest.versionName === build.appVersion,
  'The AAB version must match the EAS build and exceed the last Play version code.');
  requireThat(digest.test(signer ?? '') && signer === expectedSigner && digest.test(sha256 ?? '') &&
    Number.isSafeInteger(bytes) && bytes > 0, 'The exact AAB, size, and approved upload signer must verify.');
  return { schema: 1, lane: 'release', service: 'production-free', commit, buildId: build.id,
    profile: 'playstore', ...manifest, sha256, bytes, uploadSignerSha256: signer };
}

function verifyPromotion(receipt, current, tested) {
  requireThat(receipt.schema === 1 && receipt.lane === 'release' && receipt.profile === 'playstore' &&
    fullCommit.test(receipt.commit ?? '') && receipt.applicationId === productionId &&
    receipt.debuggable === false && digest.test(receipt.sha256 ?? '') &&
    receipt.sha256 === current.sha256 && receipt.bytes === current.bytes &&
    receipt.sha256 === tested.sha256 && Number.isSafeInteger(receipt.versionCode) &&
    receipt.versionCode > 0 && receipt.versionCode === tested.versionCode,
  'Promotion requires the exact sealed AAB and version recorded in Internal Testing.');
  return { commit: receipt.commit, versionCode: receipt.versionCode, sha256: receipt.sha256 };
}

module.exports = {
  productionId, fullCommit, assertCheckout, storeCommit, previewIdentity, previewEnvironment, packagedAndroidPreview,
  verifyExistingReleaseProfile, parseBundleManifest, releaseReceipt, verifyPromotion,
  releaseCommitMetadata, releaseServiceMetadata, releaseEnvironment, parsePreviewSigner,
};
