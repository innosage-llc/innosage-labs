export type RecordingSummary = {
  uri: string;
  label: string;
  /** Local recording or import timestamp, in epoch milliseconds. */
  createdAt?: number;
  /** Actual capture time when known. Import time is only used for grouping. */
  recordedAt?: number;
  durationSeconds?: number;
  hasSavedTranscript?: boolean;
};

/** Retain an offscreen row's measured layout until its own document is checked again. */
export function updateTranscriptBadges(
  previous: ReadonlySet<string>, recordingUris: ReadonlySet<string>, checked: ReadonlyMap<string, boolean>,
): ReadonlySet<string> {
  const next = new Set(previous);
  for (const uri of previous) if (!recordingUris.has(uri)) next.delete(uri);
  for (const [uri, saved] of checked) {
    if (saved && recordingUris.has(uri)) next.add(uri);
    else next.delete(uri);
  }
  return next.size === previous.size && [...next].every(uri => previous.has(uri)) ? previous : next;
}

export function recordingDate(timestamp?: number) {
  if (timestamp === undefined) return undefined;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

function localCalendarDay(date: Date) {
  // Project the local date onto UTC so DST never changes the distance between days.
  const midnight = new Date(0);
  midnight.setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate());
  return midnight.getTime() / 86_400_000;
}

export function recordingDayLabel(date: Date | undefined, today: Date) {
  if (!date) return 'Unknown date';

  const relativeDay = localCalendarDay(date) - localCalendarDay(today);
  if (relativeDay !== 0 && relativeDay !== -1) {
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  const relativeLabel = typeof Intl.RelativeTimeFormat === 'function'
    ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(relativeDay, 'day')
    : relativeDay === 0 ? 'Today' : 'Yesterday';
  const calendarLabel = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return `${relativeLabel.charAt(0).toLocaleUpperCase()}${relativeLabel.slice(1)} · ${calendarLabel}`;
}

export function recordingTimeLabel(date: Date, precision: 'minute' | 'second' | 'millisecond') {
  if (precision === 'minute') {
    return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  if (precision === 'second') return date.toLocaleTimeString();

  // Some runtimes silently omit fractions requested through Intl.
  const milliseconds = String(date.getMilliseconds()).padStart(3, '0');
  const timeOptions = { hour: 'numeric', minute: '2-digit', second: '2-digit' } as const;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat(undefined, { ...timeOptions, timeZoneName: 'shortOffset' });
  } catch {
    formatter = new Intl.DateTimeFormat(undefined, timeOptions);
  }

  try {
    const parts = formatter.formatToParts(date);
    if (parts.some(part => part.type === 'second')) {
      return parts.map(part => part.type === 'second' ? `${part.value}.${milliseconds}` : part.value).join('');
    }
  } catch {
    // Keep the localized time and identify the milliseconds when parts are unavailable.
  }
  return `${formatter.format(date)} (${milliseconds} ms)`;
}

export function recordingRowText(label: string, date: Date | undefined): { title: string; time?: string } {
  if (!date) return { title: label };

  const minuteTime = recordingTimeLabel(date, 'minute');
  const secondTime = recordingTimeLabel(date, 'second');
  // Older capture labels include the date already displayed in the group heading.
  if (label === date.toLocaleString()) return { title: secondTime };
  if (label === minuteTime || label === secondTime || label === recordingTimeLabel(date, 'millisecond')) {
    return { title: label };
  }
  return { title: label, time: minuteTime };
}

export function formatRecordingTime(time: number) {
  const totalSeconds = Number.isFinite(time) ? Math.max(0, Math.floor(time)) : 0;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function libraryRecordingMetadata(recording: RecordingSummary) {
  const { label, recordedAt, durationSeconds } = recording;
  const date = recordingDate(recordedAt);
  const time = date ? recordingTimeLabel(date, 'minute') : undefined;
  const title = recordingRowText(label, date).title;
  let duration: string | undefined;
  if (durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds > 0) {
    const seconds = Math.max(1, Math.round(durationSeconds));
    duration = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(value => String(value).padStart(2, '0')).join(':');
  }
  return { title, time, duration };
}

export function knownRecordingDuration(seconds?: number) {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return undefined;

  const totalSeconds = Math.max(1, Math.round(seconds));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const remainingSeconds = totalSeconds % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes} min`);
  if (remainingSeconds > 0) parts.push(`${remainingSeconds}s`);
  return parts.join(' ');
}

export function recordingDuration(seconds?: number) {
  return knownRecordingDuration(seconds) ?? 'Duration unknown';
}
