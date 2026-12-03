/** Keep the Library and exports in sync without using the display name as a key. */
export function defaultM4AFilename(storageName: string): string | undefined {
  const timestamp = /^Recording-(\d+)-.+\.m4a$/i.exec(storageName)?.[1];
  return timestamp ? timestampM4AFilename(Number(timestamp)) : undefined;
}

export function timestampM4AFilename(recordedAt: number, utc = false): string | undefined {
  const start = new Date(recordedAt);
  if (!Number.isFinite(start.getTime())) return undefined;

  const twoDigits = (value: number) => String(value).padStart(2, '0');
  const [year, month, day, hour, minute, second] = utc
    ? [start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate(), start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds()]
    : [start.getFullYear(), start.getMonth(), start.getDate(), start.getHours(), start.getMinutes(), start.getSeconds()];
  const date = String(year).padStart(4, '0') + twoDigits(month + 1) + twoDigits(day);
  const time = twoDigits(hour) + twoDigits(minute) + twoDigits(second);
  return `${date}-${time}.m4a`;
}

export function audioShareFilename(label: string): string {
  const unsafeCharacters = /[\p{Cc}\p{Cf}/\\:*?"<>|]/u;
  if (/\.m4a$/i.test(label) && !/^[. ]/.test(label) &&
    !unsafeCharacters.test(label) && Array.from(label).length <= 60) {
    return label;
  }
  const clean = label.trim().replace(/\.m4a$/i, '')
    .replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Bound the UTF-8 byte length even for four-byte code points.
  const stem = Array.from(clean).slice(0, 56).join('').replace(/^[. ]+|[. ]+$/g, '');
  return stem ? `AI Recorder - ${stem}.m4a` : 'AI Recorder.m4a';
}
