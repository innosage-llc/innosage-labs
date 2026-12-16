#!/usr/bin/env node
import { constants, copyFileSync, existsSync, lstatSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { artifact, sha, requireThat, writeJSON } from './core.mjs';
import { run, runAsync, clean, cli, loadCandidate, outDir, appPath } from './host.mjs';
import { androidObservation } from './android.mjs';
import { iosObservation } from './ios.mjs';
import { webObservation } from './web.mjs';
import { assertSimulatorDiskSpace, keepSimulatorOption, retireSimulator, simulatorUUID } from './simulator.mjs';
import { releaseXcodeCaches } from './workspace.mjs';

export async function platformGate({ platform, source, candidate, output, targets = {}, impact = {}, fault, deferSourceCleanup = () => {} }) {
  const receipt = { platform, candidate, status: 'FAIL', stage: 'preflight', commands: [], fault: { requested: fault ?? null, applied: false } };
  const onFault = () => { receipt.fault.applied = true; };
  const app = join(source, appPath);
  let uuid, built, derived;
  let testsStopped = true;
  function command(cmd, args, options = {}) {
    const entry = { command: cmd, args: args.map(a => String(a).replaceAll(source, '<candidate>').replaceAll(output, '<evidence>')), stage: receipt.stage };
    receipt.commands.push(entry); const began = performance.now();
    const { outputFile, ...opts } = options;
    let result;
    let stderr = '';
    try { result = run(cmd, args, { cwd: app, timeout: 1800000, env: { CI: '1', EXPO_OFFLINE: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1', COCOAPODS_DISABLE_STATS: '1' }, onResult: r => { stderr = r.stderr ?? ''; }, ...opts }); entry.exit_code = 0; }
    catch (error) {
      if (error.signal || error.code === 'ETIMEDOUT') {
        deferSourceCleanup(`${platform} ${cmd} was interrupted.`);
        if (cmd === 'xcodebuild') testsStopped = false;
      }
      entry.exit_code = error.status ?? null;
      writeFileSync(join(output, `command-${receipt.commands.length}.log`), `${error.stdout ?? ''}\n${error.stderr ?? ''}`);
      throw error;
    }
    finally { entry.duration_ms = performance.now() - began; }
    if (outputFile) writeFileSync(outputFile, result);
    else writeFileSync(join(output, `command-${receipt.commands.length}.log`), `${result}\n${stderr}`);
    return result;
  }
  async function asyncCommand(cmd, args, options = {}) {
    const index = receipt.commands.length + 1;
    const entry = { command:cmd, args:args.map(a=>String(a).replaceAll(source,'<candidate>').replaceAll(output,'<evidence>')), stage:receipt.stage };
    receipt.commands.push(entry); const began=performance.now();let captured;
    try { return await runAsync(cmd,args,{cwd:app,...options,onResult:r=>{captured=r;}}); }
    finally {
      entry.exit_code=captured?.status??null;entry.signal=captured?.signal??null;entry.duration_ms=performance.now()-began;
      writeFileSync(join(output,`command-${index}.log`),`${captured?.stdout??''}\n${captured?.stderr??''}`);
    }
  }
  try {
    clean(source); requireThat(run('git', ['rev-parse', 'HEAD'], { cwd: source }).trim() === candidate.tested, 'platform source revision mismatch');
    receipt.inputs = Object.fromEntries(['app.json','package.json','package-lock.json'].map(name => [name, sha(readFileSync(join(app,name)))]));
    receipt.node = process.version;
    requireThat(!fault || ['terminate', 'missing-entry'].includes(fault), 'unsupported fault');
    requireThat(fault !== 'missing-entry' || platform === 'web', 'missing-entry fault is Web-only');
    if (platform === 'android') {
      requireThat(/^emulator-\d+$/.test(targets.android ?? ''), 'missing dedicated emulator');
      requireThat(process.env.JAVA_HOME && process.env.ANDROID_HOME, 'explicit JAVA_HOME and ANDROID_HOME required');
      command('java',['-version']); command('adb',['version']);
      const abi = command('adb', ['-s', targets.android, 'shell', 'getprop', 'ro.product.cpu.abi'], { timeout: 10000 }).trim();
      requireThat(['arm64-v8a', 'x86_64'].includes(abi), 'unsupported emulator ABI');
      receipt.stage = 'build'; command('./node_modules/.bin/expo', ['prebuild', '--platform', 'android', '--no-install']);
      command('./android/gradlew', ['-p', 'android', 'app:assembleRelease', '--offline', '--no-daemon', `-PreactNativeArchitectures=${abi}`, '-Porg.gradle.java.installations.auto-download=false', ...(process.env.LABS85_JAVA_TOOLCHAINS ? [`-Porg.gradle.java.installations.paths=${process.env.LABS85_JAVA_TOOLCHAINS}`] : [])]);
      const packaged = join(app, 'android/app/build/outputs/apk/release/app-release.apk');
      built = join(output, 'app-release.apk');
      try {
        requireThat(lstatSync(packaged).isFile(), 'Android APK must be a regular file');
        copyFileSync(packaged, built, constants.COPYFILE_EXCL);
      } catch (error) {
        if (existsSync(packaged)) deferSourceCleanup('Could not retain the Android APK with the evidence.');
        throw error;
      }
      requireThat(/assets\/index.android.bundle/.test(command('unzip', ['-l', built])), 'embedded Android JS missing');
      receipt.artifact = artifact(built);
      receipt.stage = 'launch-observe'; Object.assign(receipt, await androidObservation({ command, asyncCommand, output, serial: targets.android, apk: built, fault, onFault }));
    } else if (platform === 'ios') {
      requireThat(/^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[\d-]+$/.test(targets.iosRuntime ?? ''), 'explicit installed iOS runtime required');
      const runtime = JSON.parse(command('xcrun', ['simctl', 'list', 'runtimes', '-j'], { timeout: 10000 })).runtimes.find(r => r.identifier === targets.iosRuntime && r.isAvailable);
      requireThat(runtime, 'requested iOS Simulator runtime unavailable');
      const ruby = process.env.LABS85_RUBY ?? 'ruby';
      command(ruby, ['-e', 'require "xcodeproj"; puts Xcodeproj::VERSION']);
      command('xcodebuild', ['-version']);
      assertSimulatorDiskSpace(command, output);
      const name = `labs85-${Date.now()}`;
      uuid = simulatorUUID(command('xcrun', ['simctl', 'create', name, 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro', targets.iosRuntime], { timeout: 10000 }));
      receipt.simulator = { uuid, runtime: targets.iosRuntime, cleanup: 'pending' };
      writeJSON(join(output, 'simulator.json'), receipt.simulator);
      command('xcrun', ['simctl', 'boot', uuid], { timeout: 30000 }); command('xcrun', ['simctl', 'bootstatus', uuid, '-b'], { timeout: 180000 });
      receipt.stage = 'build'; command('./node_modules/.bin/expo', ['prebuild', '--platform', 'ios', '--no-install']);
      command('pod', ['install', '--no-repo-update'], { cwd: join(app, 'ios') });
      command(ruby, [join(source, 'scripts/recorder-gate/add-ios-test.rb'), join(app, 'ios/AIRecorder.xcodeproj'), join(source, 'scripts/recorder-gate/StartupGateTests.swift')]);
      derived = join(output, 'derived');
      // Let Xcode embed this app’s own simulated keychain identity for the preference test.
      command('xcodebuild', ['build-for-testing', '-workspace', 'ios/AIRecorder.xcworkspace', '-scheme', 'AIRecorder', '-configuration', 'Release', '-sdk', 'iphonesimulator', '-destination', `id=${uuid}`, '-derivedDataPath', derived, 'CODE_SIGN_IDENTITY=-']);
      built = join(derived, 'Build/Products/Release-iphonesimulator/AIRecorder.app');
      requireThat(existsSync(join(built, 'main.jsbundle')) && readFileSync(join(built, 'main.jsbundle')).length > 0, 'embedded iOS JS missing');
      receipt.artifact = artifact(built);
      receipt.stage = 'launch-observe';
      Object.assign(receipt, await iosObservation({ command, output, uuid, app: built, workspace: app,
        derived, fault, onFault, onCleanupUnverified: () => {
          testsStopped = false;
          deferSourceCleanup('iOS test process exit was unverified.');
        } }));
      receipt.runtime = `${runtime.name} / ${runtime.version} / ${runtime.buildversion}`;
      receipt.stage = 'settings-preference';
      const settingsLog = command('xcodebuild', ['test-without-building', '-workspace', 'ios/AIRecorder.xcworkspace', '-scheme', 'AIRecorder',
        '-configuration', 'Release', '-derivedDataPath', derived, '-destination', `id=${uuid}`, '-parallel-testing-enabled', 'NO',
        '-only-testing:StartupGateUITests/SettingsPreferenceTests/testDefaultSurvivesRelaunch',
        '-resultBundlePath', join(output, 'settings.xcresult')]);
      requireThat(/testDefaultSurvivesRelaunch.*passed/.test(settingsLog), 'Settings persistence test did not pass');
    } else if (platform === 'web') {
      receipt.stage = 'build'; built = join(output, 'export');
      command(process.execPath, ['scripts/export-browser.mjs', '--output-dir', built], { env: { RECORDER_GATE_OFFLINE: '1' } });
      receipt.artifact = artifact(built);
      receipt.stage = 'launch-observe'; Object.assign(receipt, await webObservation({ source, directory: built, output, fault, onFault }));
    } else throw new Error('unknown platform');
    requireThat(!fault, 'controlled fault unexpectedly survived the observation');
    if (impact.libraryImport) {
      receipt.stage = 'library-import';
      const { observeImport } = await import('./import-test/observe.mjs');
      receipt.libraryImport = await observeImport({
        platform, command, source, output, candidate, artifact: receipt.artifact, built,
        uuid, derived: join(output, 'derived'), serial: targets.android,
      });
    }
    receipt.screenshots = (platform === 'web' ? ['desktop.png','narrow.png'] : ['screen.png']).map(name => {
      const bytes=readFileSync(join(output,name));
      requireThat(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])), 'screenshot is not a PNG');
      return { path:name,bytes:bytes.length,sha256:sha(bytes) };
    });
    clean(source); receipt.stage = 'complete'; receipt.status = 'PASS'; return receipt;
  } catch (error) { receipt.error = error.message; throw error; }
  finally {
    if (uuid) {
      try {
        receipt.simulator.cleanup = retireSimulator(command, uuid, { keep: targets.keepIosSimulator, testsStopped });
      } catch (error) {
        receipt.simulator.cleanup = testsStopped ? 'failed' : 'deferred';
        receipt.cleanup_error = error.message;
        receipt.status = 'FAIL';
      }
    }
    if (derived) {
      receipt.build_cache_cleanup = testsStopped ? 'removed' : 'deferred';
      if (testsStopped) {
        try { releaseXcodeCaches(derived); }
        catch (error) {
          receipt.build_cache_cleanup = 'failed';
          receipt.build_cache_cleanup_error = error.message;
          console.warn(`Could not release Xcode caches at ${derived}. ${error.message}`);
        }
      }
    }
    writeJSON(join(output, 'result.json'), receipt);
    const failures = [receipt.error, receipt.cleanup_error].filter(Boolean);
    requireThat(receipt.status === 'PASS', `${platform} ${receipt.stage}: ${failures.join('. ') || 'failed'}`);
  }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const o = cli(process.argv.slice(2), ['platform', 'source', 'candidate', 'output', 'android', 'ios-runtime',
    'keep-ios-simulator', 'fault']);
  platformGate({ platform: o.platform, source: resolve(o.source), candidate: loadCandidate(o.candidate), output: outDir(o.output),
    targets: { android: o.android, iosRuntime: o['ios-runtime'], keepIosSimulator: keepSimulatorOption(o['keep-ios-simulator']) },
    fault: o.fault }).catch(e => { console.error(e.message); process.exitCode = 1; });
}
