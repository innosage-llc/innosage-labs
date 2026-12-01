import { existsSync, statfsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { requireThat } from './core.mjs';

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
