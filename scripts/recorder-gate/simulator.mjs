import { existsSync, statfsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireThat, writeJSON } from './core.mjs';

const urgentBytes = 40_000_000_000n;
const dataVolume = '/System/Volumes/Data';
const urgentTimeout = 60;

function availableBytes() {
  const { bavail, bsize } = statfsSync(existsSync(dataVolume) ? dataVolume : '/', { bigint: true });
  return bavail * bsize;
}

export function assertSimulatorDiskSpace(command, output, { free = availableBytes,
  runtime = join(homedir(), 'Library/Application Support/InnoSage Disk Watch/disk_watch.py'),
  report = console.error } = {}) {
  const bytes = free();
  if (bytes >= urgentBytes) return;
  const prefix = `Only ${(Number(bytes) / 1e9).toFixed(1)} GB free. New simulator creation paused below 40 GB.`;
  let triage;
  try {
    triage = command('python3', ['-B', runtime, 'triage', '--timeout', String(urgentTimeout)], {
      timeout: urgentTimeout * 1000, killSignal: 'SIGKILL',
      outputFile: join(output, 'urgent-disk-triage.md'),
    });
  } catch {
    throw new Error(`${prefix} Update $is-clean-my-mac, then ask for “Preview urgent disk triage”.`);
  }
  report(triage);
  throw new Error(`${prefix} Review urgent-disk-triage.md in the run evidence and approve exact removal candidates before retrying.`);
}

export function simulatorUUID(value) {
  const uuid = value.trim();
  requireThat(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uuid), 'fresh Simulator UUID missing');
  return uuid.toUpperCase();
}

export function keepSimulatorOption(value) {
  requireThat(value === undefined || value === 'true', 'use --keep-ios-simulator true to retain the simulator');
  return value === 'true';
}

// The only source of a UUID is this invocation's create. Never search for a
// reusable device by name, even under a shared scratch lease.
export function simulatorJob({ command, output, runtime, keep = false }, checkSpace = assertSimulatorDiskSpace) {
  const record = { runtime, attempts: [] };
  const save = () => writeJSON(join(output, 'simulator.json'), record);
  const probe = fileURLToPath(new URL('../ios_boot.py', import.meta.url));
  let current;

  function boot() {
    requireThat(!current && record.attempts.length < 2, 'Unexpected Simulator boot');
    checkSpace(command, output);
    const name = `labs85-${Date.now()}`;
    const uuid = simulatorUUID(command('xcrun', ['simctl', 'create', name,
      'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro', runtime], { timeout: 10000 }));
    current = { uuid, since: Date.now() / 1000, checks: [], cleanup: 'pending' };
    record.attempts.push(current);
    Object.assign(record, { uuid, cleanup: 'pending' });
    save();
    command('xcrun', ['simctl', 'boot', uuid], { timeout: 30000 });
    command('xcrun', ['simctl', 'bootstatus', uuid], { timeout: 180000 });
    return uuid;
  }

  function close(testsStopped = true) {
    if (!current) return;
    try {
      current.cleanup = retireSimulator(command, current.uuid, { keep, testsStopped });
    } catch (error) {
      current.cleanup = testsStopped ? 'failed' : 'deferred';
      throw error;
    } finally {
      record.cleanup = current.cleanup;
      current = undefined;
      save();
    }
  }

  function check(step, settle = false) {
    const health = JSON.parse(command('python3', ['-IB', probe, current.uuid, String(current.since),
      ...(settle ? ['--settle'] : [])], { timeout: 70000 }));
    current.checks.push({ step, ...health });
    save();
    if (health.status === 'crash') {
      if (settle && !keep && record.attempts.length === 1) return false;
      throw new Error(`PosterBoard crash at ${step} on simulator attempt ${record.attempts.length}, stopping`);
    }
    requireThat(health.status === 'ready', `Simulator unresponsive at ${step}`);
    return true;
  }

  return {
    record, close,
    boot() {
      requireThat(!record.attempts.length, 'A fresh Simulator is required for another job');
      return boot();
    },
    beforeInstall() {
      requireThat(current.checks.length === 0, 'Simulator admission already attempted');
      if (!check('before-install', true)) {
        close();
        boot();
        check('before-install', true);
      }
      return current.uuid;
    },
    reuse: step => check(step),
  };
}

export function retireSimulator(command, value, { keep = false, testsStopped = true } = {}) {
  const uuid = simulatorUUID(value);
  requireThat(testsStopped, 'Simulator cleanup deferred because test process exit was unverified');
  const sim = (...args) => command('xcrun', ['simctl', ...args], { timeout: 30000 });
  const lookup = () => {
    const result = JSON.parse(sim('list', 'devices', '--json'));
    requireThat(result.devices && typeof result.devices === 'object' && !Array.isArray(result.devices),
      'Simulator inventory is unavailable');
    return Object.values(result.devices).flat().find(device => device.udid.toUpperCase() === uuid);
  };
  const device = lookup();
  if (!device) return 'already-absent';
  if (device.state !== 'Shutdown') {
    sim('shutdown', uuid);
    requireThat(lookup()?.state === 'Shutdown', 'Owned Simulator shutdown could not be verified');
  }
  if (keep) return 'kept';
  sim('delete', uuid);
  requireThat(!lookup(), 'Owned Simulator deletion could not be verified');
  return 'deleted';
}
