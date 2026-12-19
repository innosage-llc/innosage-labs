import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { supportsProUpload, uploadRecording } from './NativeUpload.ts';

const root = dirname(fileURLToPath(import.meta.url));
function graph(platform) {
  const seen = new Map();
  function visit(file) {
    if (seen.has(file)) return;
    const source = readFileSync(file, 'utf8');
    seen.set(file, source);
    const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false);
    for (const node of parsed.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
      if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
      if ((ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) ||
          (ts.isExportDeclaration(node) && node.isTypeOnly)) continue;
      const specifier = node.moduleSpecifier.text;
      if (!specifier.startsWith('.')) continue;
      const base = resolve(dirname(file), specifier);
      if (specifier.endsWith('.json')) {
        JSON.parse(readFileSync(base, 'utf8'));
        continue;
      }
      const target = /\.[jt]sx?$/.test(specifier) && existsSync(base) ? base : [`.${platform}.tsx`, `.${platform}.ts`, ...(platform === 'web' ? [] : ['.native.tsx', '.native.ts']), '.tsx', '.ts']
        .map(ext => base + ext).find(existsSync);
      assert.ok(target, `Unresolved local import ${specifier} in ${file}`);
      visit(target);
    }
  }
  visit(resolve(root, 'index.ts'));
  return seen;
}

test('iOS entry graph selects native SwiftUI adapters and never imports Compose or Android uploader', () => {
  const files = graph('ios');
  for (const [file, source] of files) {
    assert.doesNotMatch(source, /from ['"]@expo\/ui\/jetpack-compose/);
    assert.doesNotMatch(source, /co\.innosage\.recorderupload\.RecorderUploadModule/);
    assert.ok(!file.endsWith('.android.ts') && !file.endsWith('.android.tsx'));
  }
  for (const name of ['DeviceVoiceScreens.native.tsx', 'enrollmentMedia.ts', 'NativeUpload.native.ts', 'ProSettings.tsx', 'PlaybackSeek.ios.tsx', 'RecorderSwitch.ios.tsx', 'ServiceChoice.ios.tsx',
    'ui/record-camera.ios.tsx', 'ui/interview-video.ios.tsx', 'ui/InterviewDetail.tsx', 'ui/ActionButton.ios.tsx', 'ui/AppChrome.ios.tsx', 'ui/RecordControl.ios.tsx', 'ui/RecordingDetailControls.ios.tsx', 'ui/GuestErasureSettings.ios.tsx', 'recordingDeletion.native.ts', 'ui/recording-delete-confirmation.ts', 'ui/RootShell.ios.tsx']) {
    assert.ok(files.has(resolve(root, name)), name);
  }
});

test('iOS seek uses a 0-to-duration range rather than SwiftUI default 0-to-1', () => {
  const files = graph('ios');
  const seek = files.get(resolve(root, 'PlaybackSeek.ios.tsx'));
  assert.match(seek, /<Slider \{\.\.\.props\} min=\{0\}/);
  assert.match(seek, /onEditingChanged=\{editing => \{ if \(!editing\) onValueChangeFinished\(\); \}\}/);
  const app = files.get(resolve(root, 'App.tsx'));
  assert.match(app, /const seek = detailOwnsPlayer[^\n]*\{\s*max: playback\.duration/);
  assert.match(app, /<CompactRecordingPlayer\b[^>]*seek=\{seek\}/);
  assert.match(files.get(resolve(root, 'ui/recording-workspace.tsx')), /<PlaybackSeek\s+\{\.\.\.seek\}/);
});

test('Android retains its Compose controls and bounded native uploader', () => {
  const files = graph('android');
  for (const name of ['ProSettings.tsx', 'PlaybackSeek.tsx', 'RecorderSwitch.tsx', 'NativeUpload.native.ts', 'ui/RecordControl.android.tsx', 'ui/InterviewDetail.tsx',
    'ui/recording-workspace.tsx', 'ui/RecordingDetailControls.tsx', 'ui/GuestErasureSettings.android.tsx', 'recordingDeletion.native.ts', 'ui/RootShell.tsx']) {
    assert.ok(files.has(resolve(root, name)), name);
  }
  assert.match(files.get(resolve(root, 'NativeUpload.native.ts')), /supportsProUpload = true/);
  for (const file of files.keys()) assert.ok(!/\.ios\.tsx?$/.test(file), file);
});

test('Web shares Record, detail and metadata contracts with a browser-only Library layout and local adapters', () => {
  const files = graph('web');
  for (const [file, source] of files) {
    assert.doesNotMatch(source, /from ['"]@expo\/ui\/(?:jetpack-compose|swift-ui)/);
    assert.doesNotMatch(source, /requireNativeModule/);
    assert.ok(!/\.(?:android|ios)\.tsx?$/.test(file), file);
  }
  for (const name of ['App.web.tsx', 'ui/RootShell.web.tsx', 'ui/AppChrome.web.tsx', 'ui/RecordControl.web.tsx',
    'ui/record-view.tsx', 'ui/library-workspace.web.tsx', 'ui/web-library-model.ts', 'ui/web-recording-detail.web.tsx',
    'ui/recording-display.ts', 'ui/recording-workspace.tsx', 'browser-recording-detail.web.tsx',
    'ProSettings.web.tsx', 'videoFeed.web.ts', 'public/recorder-video.worker.js', 'meetingCapture.web.ts', 'meetingLibrary.web.ts']) {
    assert.ok(files.has(resolve(root, name)), name);
  }
  assert.ok(!files.has(resolve(root, 'captureOwner.ts')));
  for (const platform of ['android', 'ios']) {
    const native = graph(platform);
    assert.ok(!native.has(resolve(root, 'meetingCapture.web.ts')));
    assert.ok(!native.has(resolve(root, 'public/recorder-video.worker.js')));
    assert.ok(!native.has(resolve(root, 'ui/library-workspace.web.tsx')));
    assert.ok(native.has(resolve(root, 'ui/library-view.tsx')));
    assert.ok(native.has(resolve(root, 'ui/recording-display.ts')));
  }
});

test('only the native entry graphs can load the local audio sharing service', () => {
  for (const platform of ['android', 'ios']) {
    const native = graph(platform).get(resolve(root, 'recordingShare.ts'));
    assert.match(native, /from ['"]expo-sharing/);
  }
  const web = graph('web');
  assert.ok(web.has(resolve(root, 'meetingLibrary.web.ts')));
  assert.ok(!web.has(resolve(root, 'recordingShare.ts')));
  for (const source of web.values()) assert.doesNotMatch(source, /from ['"]expo-sharing/);
});

test('unsupported uploader fails explicitly without loading a native module or performing a request', async () => {
  assert.equal(supportsProUpload, false);
  await assert.rejects(uploadRecording('https://example.invalid', new Blob(['test']), {}), /InnoSage Pro uploads require the mobile app/);
});

test('Pro upload cannot reserve an operation on unsupported platforms', () => {
  const transcript = readFileSync(resolve(root, 'Transcript.tsx'), 'utf8');
  const submit = transcript.slice(transcript.indexOf('async function submit()'));
  assert.match(submit, /if \(!supportsPro && \(usePro \|\| \(service === 'production' && !gatewayAvailable\('production'\)\)\)\) return/);
  assert.match(submit, /if \(publicStore && \(service !== 'production' \|\| usePro \|\| identifySpeakers\)\) return/);
  const request = transcript.slice(transcript.indexOf('async function fetchJob('), transcript.indexOf('function cleanupCompleted('));
  assert.match(request, /if \(publicStore \|\| \(upload && !supportsPro\)\) throw new Error/);
  assert.match(transcript, /const supportsPro = supportsProUpload && !publicStore/);
});

test('iOS offers only usable defaults and routes a remembered Production choice to a supported service', () => {
  const choices = graph('ios').get(resolve(root, 'ServiceChoice.ios.tsx'));
  const transcript = readFileSync(resolve(root, 'Transcript.tsx'), 'utf8');
  const settings = readFileSync(resolve(root, 'ProSettings.tsx'), 'utf8');
  assert.match(choices, /filter\(id => canSelect\(id\) \|\| service === id\)/);
  assert.match(choices, /disabled=\{busy \|\| !selectable\}/);
  assert.match(transcript, /isProduction=\{service === 'production'\}/);
  assert.match(settings, /canSelect=\{id => capabilitiesFor\(id\)\.selectable\}/);
});

test('iOS config declares its identity and microphone purpose without broad file sharing', () => {
  const { expo } = JSON.parse(readFileSync(resolve(root, 'app.json'), 'utf8'));
  assert.deepEqual(expo.platforms, ['android', 'ios', 'web']);
  assert.equal(expo.ios.bundleIdentifier, expo.android.package);
  assert.ok(expo.ios.infoPlist.NSMicrophoneUsageDescription);
  assert.equal(expo.ios.infoPlist.UIFileSharingEnabled, undefined);
  assert.equal(expo.ios.infoPlist.NSAppTransportSecurity, undefined);
});

test('TestFlight profile is a store Release build without automatic submission or credentials', () => {
  const eas = JSON.parse(readFileSync(resolve(root, 'eas.json'), 'utf8'));
  const { production } = JSON.parse(readFileSync(resolve(root, 'recorder-free-targets.json'), 'utf8'));
  assert.deepEqual(eas.build.testflight.env, {
    EXPO_PUBLIC_RECORDER_IOS_APP_STORE: '1', EXPO_PUBLIC_RECORDER_PRODUCTION_GATEWAY_URL: production,
  });
  assert.equal(eas.build.testflight.distribution, 'store');
  assert.equal(eas.build.testflight.developmentClient, false);
  assert.equal(eas.build.testflight.ios.simulator, false);
  assert.equal(eas.build.testflight.ios.buildConfiguration, 'Release');
  assert.deepEqual(eas.submit.testflight.ios, {});
  assert.doesNotMatch(JSON.stringify(eas), /autoSubmit|ascApiKey|appleId|password|token/i);
});

test('iOS distribution icon is 1024px opaque RGB, not the transparent template fallback', () => {
  const png = readFileSync(resolve(root, 'assets/ios-icon.png'));
  assert.equal(png.readUInt32BE(16), 1024);
  assert.equal(png.readUInt32BE(20), 1024);
  assert.equal(png[25], 2); // PNG RGB, no alpha channel.
  const { expo } = JSON.parse(readFileSync(resolve(root, 'app.json'), 'utf8'));
  assert.equal(expo.ios.icon, './assets/ios-icon.png');
});

test('each Library entry reaches the same Import decision and its local adapter', () => {
  for (const platform of ['android', 'ios', 'web']) {
    const files = graph(platform);
    const shared = files.get(resolve(root, 'libraryImport.ts'));
    assert.ok(shared, platform + ' must resolve the shared Import policy');
    assert.doesNotMatch(shared, /\bPlatform\.(OS|select)\b/);
    const entry = files.get(resolve(root, platform === 'web' ? 'App.web.tsx' : 'App.tsx'));
    if (platform === 'web') assert.match(entry, /\blibraryImportAction\s*\(/, 'Web import action');
    else {
      assert.match(entry, /\blibraryImportAction\(phase,[^\n]*\n\s*importRecordings, \(\) => importAttempt\.current\?\.abort\(\)\)/);
      assert.match(entry, /onPress: importAction\.onPress/);
      assert.match(entry, /disabled: savingImportedVideo \|\| importAction\.disabled/);
      assert.match(entry, /libraryImport=\{librarySummaries.length \? libraryImport : undefined\}/);
      assert.match(entry, /importAction=\{libraryImport\}/);
      assert.match(entry, /pickNativeImport\(recordings, !!saveVideo\)/);
    }
    assert.match(entry, /\bimportLibraryMedia\s*\(/, platform + ' Import handler');
    assert.ok(files.has(resolve(root, platform === 'web' ? 'meetingLibrary.web.ts' : 'nativeSubtitleMedia.ts')));
  }
});

test('iOS Library reserves the Import target on the first layout, before SwiftUI measurement', () => {
  const shell = readFileSync(resolve(root, 'ui/RootShell.ios.tsx'), 'utf8');
  const host = shell.match(/<Host\b([^>]*)>([\s\S]*?accessibilityLabel\('Import files'\)[\s\S]*?)<\/Host>/);
  assert.ok(host, 'populated Library Import host');
  assert.doesNotMatch(host[1], /\bmatchContents\b/, 'measuring the button after mount shifts the header');
  assert.match(shell, /const importTarget = \{ width: 48, height: 48 \}/);
  assert.match(host[1], /style=\{importTarget\}/);
  assert.match(host[2], /frame\(importTarget\)/);
});

test('Android picker renderer stays out of browser and Apple module graphs', () => {
  const adapter = resolve(root, 'nativeEditedAudio.android.ts');
  const packets = resolve(root, 'androidEditPackets.ts');
  for (const platform of ['android', 'ios', 'web']) {
    const files = graph(platform);
    assert.equal(files.has(adapter), platform === 'android');
    assert.equal(files.has(packets), platform === 'android');
  }
});

test('camera-enabled Android uses the Record home slots without replacing Material navigation or retry', () => {
  const android = graph('android');
  const app = android.get(resolve(root, 'App.tsx'));
  const camera = android.get(resolve(root, 'ui/interview-video.android.tsx'));
  assert.ok(app.includes("phase === 'idle' && !retryAudio ? camera?.home ?? interview?.cameraHome : undefined"),
    'only the idle screen may show the camera home');
  assert.ok(camera.includes('Ready to record') && camera.includes('Start with audio, or add a camera.'));
  assert.ok(camera.includes('Record audio') && camera.includes('Recordings stay on this device.'));
  assert.ok(camera.includes('<AddCameraButton') && camera.includes('onPress={addCamera}'));
  const action = android.get(resolve(root, 'ui/AddCameraButton.tsx'));
  assert.ok(action.includes('<AddCameraGlyph') && action.includes('accessibilityLabel="Add camera"'));
  assert.ok(camera.includes('Retry pending save') && camera.includes('Open Android settings'));
  assert.ok(android.has(resolve(root, 'ui/RootShell.tsx')));
  assert.ok(!android.has(resolve(root, 'ui/RootShell.ios.tsx')));
});
