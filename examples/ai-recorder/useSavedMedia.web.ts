import { useEffect, useRef } from 'react';
import { transaction } from './browserDatabase.web';
import { fileNameFromURI, IncompleteSession, mediaIdentity, RecordingChanged, withSavedMedia } from './meetingLibrary.web';
import type { MediaHandoff } from './ui/reader-controls';

type Media = Parameters<typeof mediaIdentity>[0];

// A loaded preview can outlive its Library row. Deletion signals may be missed.
// Focus and the lightweight key check retire idle players. Every actual
// handoff still rechecks the saved generation, including after async work.
export function useSavedMedia(uri: string, close: () => void, pause: () => void, notice: (s: string) => void) {
  const active = useRef(false);
  const current = useRef<string | undefined>(undefined);
  const callbacks = useRef({ close, pause, notice });
  callbacks.current = { close, pause, notice };
  function retire() {
    if (!active.current) return;
    active.current = false;
    current.current = undefined;
    callbacks.current.pause();
    callbacks.current.close();
  }
  function unavailable(message = 'Could not check browser storage. Try again.') {
    callbacks.current.pause();
    callbacks.current.notice(message);
  }
  useEffect(() => {
    active.current = true;
    const name = fileNameFromURI(uri);
    let cancelled = false;
    let checking = false;
    const check = () => {
      if (cancelled || checking || !active.current) return;
      checking = true;
      void transaction('files', 'readonly', store => store.getKey(name)).then(key => {
        if (!cancelled && key !== name) retire();
      }, () => {
        if (!cancelled && active.current) unavailable();
      }).finally(() => { checking = false; });
    };
    let channel: BroadcastChannel | undefined;
    try {
      channel = new BroadcastChannel('recorder-local-deletions');
      channel.onmessage = event => { if (event.data === name) check(); };
    } catch { /* Older tabs need no notification support. */ }
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    document.addEventListener('visibilitychange', check);
    const timer = window.setInterval(check, 1000);
    return () => {
      cancelled = true;
      active.current = false;
      channel?.close();
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [uri]);
  async function withCurrent<T>(start: (entry: Media) => T | Promise<T>, source?: string): Promise<T> {
    const expected = current.current;
    if (!expected || !active.current) throw new Error('The player is closed.');
    let started = false;
    try {
      return await withSavedMedia(uri, expected, entry => {
        if (!active.current || current.current !== expected) throw new Error('The player changed.');
        started = true;
        return start(entry);
      }, source);
    } catch (error) {
      if (!started && active.current && current.current === expected) {
        if (error instanceof RecordingChanged) retire();
        else if (error instanceof IncompleteSession) {
          unavailable('Some source media for this session is missing. You can still download the combined recording.');
        }
        else unavailable();
      }
      throw error;
    }
  }
  function handoff(source?: string): MediaHandoff {
    const expected = current.current;
    return start => expected && expected === current.current
      ? withCurrent(start, source) : Promise.reject(new Error('The player changed.'));
  }
  return { withCurrent, handoff, bind: (entry?: Media) => { current.current = entry && mediaIdentity(entry); } };
}
