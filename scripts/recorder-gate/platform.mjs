#!/usr/bin/env node
import { cpSync, existsSync, mkdtempSync, readdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { artifact, sha, requireThat, writeJSON } from './core.mjs';
import { run, runAsync, clean, cli, loadCandidate, outDir, appPath } from './host.mjs';
import { androidObservation, buildAndroidApk } from './android.mjs';
import { iosStartups } from './ios.mjs';
import { webObservation } from './web.mjs';
import { keepSimulatorOption, simulatorJob } from './simulator.mjs';
import { releaseXcodeCaches } from './workspace.mjs';

function verifyReactLinkage(command, app) {
  // Precompiled Expo modules can require dynamic React even when CocoaPods
  // fell back to a static React build. Check the actual installed payload.
  const frameworks = join(app, 'Frameworks');
  const binaries = [join(app, 'AIRecorder')];
  if (existsSync(frameworks)) {
    for (const name of readdirSync(frameworks).filter(n => n.endsWith('.framework'))) {
      binaries.push(join(frameworks, name, name.slice(0, -'.framework'.length)));
    }
  }
  const links = command('xcrun', ['otool', '-L', ...binaries]);
  requireThat(!links.includes('@rpath/React.framework/React') || existsSync(join(frameworks, 'React.framework/React')),
    'Built Simulator app links React.framework but does not embed it');
}

export async function platformGate({ platform, source, candidate, output, targets = {}, impact = {}, fault, deferSourceCleanup = () => {} },
  { execute = run, createSimulator = simulatorJob, start = iosStartups,
    scratch = process.env.BUILD_SCRATCH_ID && process.env.BUILD_SCRATCH_XCODE } = {}) {
  const receipt = { platform, candidate, status: 'FAIL', stage: 'preflight', commands: [], fault: { requested: fault ?? null, applied: false } };
  const onFault = () => { receipt.fault.applied = true; };
  const app = join(source, appPath);
  let uuid, built, derived, simulator;
  let testsStopped = true;
  function command(cmd, args, options = {}) {
    const entry = { command: cmd, args: args.map(a => String(a).replaceAll(source, '<candidate>').replaceAll(output, '<evidence>')), stage: receipt.stage };
    receipt.commands.push(entry); const began = performance.now();
    const { outputFile, ...opts } = options;
    let result;
    let stderr = '';
    try { result = execute(cmd, args, { cwd: app, timeout: 1800000, env: { CI: '1', EXPO_OFFLINE: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1', COCOAPODS_DISABLE_STATS: '1',
      // Keep the locked Expo modules and React Native core on the same source-build path.
      ...(platform === 'ios' && { EXPO_USE_PRECOMPILED_MODULES: '0', RCT_USE_PREBUILT_RNCORE: '0' }),
    }, onResult: r => { stderr = r.stderr ?? ''; }, ...opts }); entry.exit_code = 0; }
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
    requireThat(targets.iosStartupSamples === undefined || (platform === 'ios' && !fault &&
      /^(?:[1-9]|10)$/.test(targets.iosStartupSamples)), 'use --ios-startup-samples 1–10 for positive iOS diagnostics only');
    if (platform === 'android') {
      requireThat(/^emulator-\d+$/.test(targets.android ?? ''), 'missing dedicated emulator');
      requireThat(process.env.JAVA_HOME && process.env.ANDROID_HOME, 'explicit JAVA_HOME and ANDROID_HOME required');
      command('java',['-version']); command('adb',['version']);
      const abi = command('adb', ['-s', targets.android, 'shell', 'getprop', 'ro.product.cpu.abi'], { timeout: 10000 }).trim();
      requireThat(['arm64-v8a', 'x86_64'].includes(abi), 'unsupported emulator ABI');
      receipt.stage = 'build'; command('./node_modules/.bin/expo', ['prebuild', '--platform', 'android', '--no-install']);
      built = buildAndroidApk({
        packaged: join(app, 'android/app/build/outputs/apk/release/app-release.apk'),
        output,
        deferSourceCleanup,
        build: () => command('./android/gradlew', [
          '-p', 'android', 'app:assembleRelease', '--offline', '--no-daemon',
          `-PreactNativeArchitectures=${abi}`, '-Porg.gradle.java.installations.auto-download=false',
          ...(process.env.LABS85_JAVA_TOOLCHAINS ? [`-Porg.gradle.java.installations.paths=${process.env.LABS85_JAVA_TOOLCHAINS}`] : []),
        ]),
      });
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
      simulator = createSimulator({ command, output, runtime: targets.iosRuntime, keep: targets.keepIosSimulator });
      receipt.simulator = simulator.record;
      simulator.boot();
      receipt.stage = 'build'; command('./node_modules/.bin/expo', ['prebuild', '--platform', 'ios', '--no-install']);
      command('pod', ['install', '--no-repo-update'], { cwd: join(app, 'ios') });
      command(ruby, [join(source, 'scripts/recorder-gate/add-ios-test.rb'), join(app, 'ios/AIRecorder.xcodeproj'), join(source, 'scripts/recorder-gate/StartupGateTests.swift')]);
      // A shared parent job may already have Weekend test products here.
      derived = scratch && existsSync(scratch) ? mkdtempSync(`${scratch}-recorder-`) : scratch || join(output, 'derived');
      // Build once independently of the booting device. Only admission below
      // selects the concrete UUID for install, observation and later suites.
      command('xcodebuild', ['build-for-testing', '-quiet', '-workspace', 'ios/AIRecorder.xcworkspace', '-scheme', 'AIRecorder', '-configuration', 'Release',
        '-sdk', 'iphonesimulator', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', derived,
        'ARCHS=$(NATIVE_ARCH_ACTUAL)', 'CODE_SIGN_IDENTITY=-']);
      built = join(derived, 'Build/Products/Release-iphonesimulator/AIRecorder.app');
      requireThat(existsSync(join(built, 'main.jsbundle')) && readFileSync(join(built, 'main.jsbundle')).length > 0, 'embedded iOS JS missing');
      receipt.artifact = artifact(built);
      verifyReactLinkage(command, built);
      receipt.stage = 'simulator-health';
      uuid = simulator.beforeInstall();
      receipt.stage = 'launch-observe';
      Object.assign(receipt, await start({ command, output, uuid, app: built, workspace: app,
        simulator, samples: Number(targets.iosStartupSamples ?? 1),
        derived, fault, onFault, onCleanupUnverified: () => {
          testsStopped = false;
          deferSourceCleanup('iOS test process exit was unverified.');
        } }));
      receipt.runtime = `${runtime.name} / ${runtime.version} / ${runtime.buildversion}`;
      receipt.stage = 'settings-preference';
      simulator.reuse(receipt.stage);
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
      simulator?.reuse(receipt.stage);
      const { observeImport } = await import('./import-test/observe.mjs');
      receipt.libraryImport = await observeImport({
        platform, command, source, output, candidate, artifact: receipt.artifact, built,
        uuid, derived, serial: targets.android,
      });
    }
    receipt.screenshots = (platform === 'web' ? ['desktop.png','narrow.png'] : ['screen.png']).map(name => {
      const bytes=readFileSync(join(output,name));
      requireThat(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])), 'screenshot is not a PNG');
      return { path:name,bytes:bytes.length,sha256:sha(bytes) };
    });
    simulator?.reuse('complete');
    clean(source); receipt.stage = 'complete'; receipt.status = 'PASS'; return receipt;
  } catch (error) { receipt.error = error.message; throw error; }
  finally {
    if (simulator) {
      try {
        simulator.close(testsStopped);
      } catch (error) {
        receipt.cleanup_error = error.message;
        receipt.status = 'FAIL';
      }
    }
    if (derived && scratch) {
      receipt.build_cache_cleanup = 'scratch lease';
      // Preserve the same products as a non-scratch run before the lease ends.
      const products = join(derived, 'Build/Products');
      if (testsStopped && existsSync(products)) {
        try { cpSync(products, join(output, 'derived/Build/Products'), { recursive: true, verbatimSymlinks: true }); }
        catch (error) {
          receipt.cleanup_error = [receipt.cleanup_error, error.message].filter(Boolean).join('. ');
          receipt.status = 'FAIL';
        }
      }
    } else if (derived) {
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
    'keep-ios-simulator', 'ios-startup-samples', 'fault']);
  platformGate({ platform: o.platform, source: resolve(o.source), candidate: loadCandidate(o.candidate), output: outDir(o.output),
    targets: { android: o.android, iosRuntime: o['ios-runtime'], keepIosSimulator: keepSimulatorOption(o['keep-ios-simulator']),
      iosStartupSamples: o['ios-startup-samples'] },
    fault: o.fault }).catch(e => { console.error(e.message); process.exitCode = 1; });
}
