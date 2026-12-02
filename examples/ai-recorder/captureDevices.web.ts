export type ShareSource = 'monitor' | 'browser';
export type CaptureSetup = { surface?: ShareSource; microphoneId?: string };
export type MicrophoneOption = { id: string; label: string };

export function captureDevices(devices: readonly MediaDeviceInfo[]) {
  const microphones: MicrophoneOption[] = [];
  const defaultInput = devices.find(device => device.kind === 'audioinput' && device.deviceId === 'default');
  const defaultOutput = devices.find(device => device.kind === 'audiooutput' && device.deviceId === 'default');
  const distinctIds = new Set<string>();
  for (const device of devices) {
    if (device.kind !== 'audioinput' || !device.deviceId || !device.label ||
        device.deviceId === 'default' || device.deviceId === 'communications' || distinctIds.has(device.deviceId)) continue;
    distinctIds.add(device.deviceId);
    microphones.push({ id: device.deviceId, label: device.label });
  }
  return { microphones, defaultInputLabel: deviceLabel(defaultInput), defaultOutputLabel: deviceLabel(defaultOutput) };
}

function deviceLabel(device?: MediaDeviceInfo) {
  return device?.label.replace(/^Default\s*[-–—]\s*/i, '').trim() || '';
}
