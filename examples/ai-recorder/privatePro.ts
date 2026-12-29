// Opt-in internal iPhone build only. A route is sealed into the signed app,
// never taken from a session, server response, deep link or preference.
export const PRIVATE_PRO_MAX_BYTES = 16 * 1024 * 1024;
export type PrivatePro = Readonly<{ origin: string; epoch: number }>;

export function verifiedPrivatePro(origin: unknown, epoch: unknown): PrivatePro {
  if (typeof origin !== 'string' ||
      !/^https:\/\/[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.ts\.net:[1-9][0-9]{3,4}$/.test(origin) ||
      new URL(origin).origin !== origin || !Number.isSafeInteger(epoch) ||
      typeof epoch !== 'number' || epoch < 1_700_000_000 || epoch > 9_999_999_999)
    throw new Error('The internal Staging connection is unavailable.');
  return Object.freeze({ origin, epoch });
}

export function checkNewClip(route: PrivatePro, size: number, creationTime: number | null | undefined,
  now: number, speakers: boolean, copied: boolean, existing: boolean) {
  if (speakers || copied || existing || !Number.isSafeInteger(size) || size < 1 ||
      size > PRIVATE_PRO_MAX_BYTES || typeof creationTime !== 'number' ||
      !Number.isFinite(creationTime) || creationTime <= route.epoch * 1000 || creationTime > now)
    throw new Error('Record a new audio clip under 16 MiB with speaker identification off. This request was not sent.');
  return route.epoch;
}
