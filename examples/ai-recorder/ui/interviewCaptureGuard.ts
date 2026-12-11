export function createCaptureInterlock() {
  let held: symbol | null = null;
  return {
    tryClaim() {
      if (held !== null) return null;
      held = Symbol('recorder capture claim');
      return held;
    },
    release(claim: symbol) {
      if (held === claim) held = null;
    },
  };
}

export type CaptureInterlock = ReturnType<typeof createCaptureInterlock>;
export type SensorGesture = { nativeEpoch: number; appEpoch: number };

export function sensorGestureIsCurrent(start: SensorGesture, now: SensorGesture, foreground: boolean) {
  return foreground && start.nativeEpoch === now.nativeEpoch && start.appEpoch === now.appEpoch;
}
