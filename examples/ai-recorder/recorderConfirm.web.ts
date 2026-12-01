import { useEffect } from 'react';
export function confirmRecorderAction(title: string, message: string, _ok: string, action: () => void) {
  if (globalThis.confirm(title + '\n\n' + message)) action();
}

export function useTranscriptUnloadGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    function onLeave(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [active]);
}
