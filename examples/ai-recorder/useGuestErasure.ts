import { useEffect, useRef, useState } from 'react';
import { eraseProductionGuest, productionGuestErasurePending } from './GatewayConnection';

export function useGuestErasure() {
  const working = useRef(false);
  const [provenPending, setProvenPending] = useState(false);
  const [phase, setPhase] = useState<'checking' | 'idle' | 'working' | 'pending' | 'erased' | 'absent' | 'error'>('checking');

  useEffect(() => {
    let active = true;
    void productionGuestErasurePending().then(
      pending => { if (active) setPhase(pending ? 'pending' : 'idle'); },
      () => { if (active) setPhase('error'); },
    );
    return () => { active = false; };
  }, []);

  async function requestErasure() {
    if (working.current) return;
    working.current = true;
    setPhase('working');
    try {
      const result = await eraseProductionGuest();
      setPhase(result === 'none' ? 'absent' : result);
    } catch {
      setPhase('error');
    } finally {
      working.current = false;
    }
  }

  useEffect(() => {
    if (phase === 'pending') {
      setProvenPending(true);
    } else if (phase === 'erased' || phase === 'absent' || phase === 'idle') {
      setProvenPending(false);
    }
  }, [phase]);

  const busy = phase === 'checking' || phase === 'working';
  const canCheckWithoutConfirm = phase === 'pending' || (phase === 'error' && provenPending);
  const isDestructiveAction = !canCheckWithoutConfirm && !busy;

  const actionLabel =
    phase === 'checking'
      ? 'Checking deletion status…'
      : phase === 'working'
        ? (provenPending ? 'Checking deletion status…' : 'Requesting deletion…')
        : phase === 'pending'
          ? 'Check deletion status'
          : phase === 'error'
            ? (provenPending ? 'Retry status check' : 'Retry account deletion')
            : 'Delete transcription account';

  const statusText =
    phase === 'checking'
      ? 'Checking deletion status…'
      : phase === 'working'
        ? (provenPending
          ? 'Checking whether server account deletion has completed…'
          : 'Submitting server account deletion request…')
        : phase === 'pending'
          ? 'Server account deletion is pending. Your guest account, uploaded audio, and server transcripts will be removed once completed. Check status to see if it has finished.'
          : phase === 'erased'
            ? 'Your server transcription account, uploaded audio, and server transcripts have been deleted.'
            : phase === 'absent'
              ? 'No server transcription account is registered on this phone.'
              : phase === 'error'
                ? (provenPending
                  ? 'Could not check deletion status. Check your connection and retry.'
                  : 'Could not confirm account deletion. Check your connection and try again.')
                : 'Removes your guest account, uploaded audio, and transcripts from InnoSage servers once deletion completes.';

  return { phase, requestErasure, busy, canCheckWithoutConfirm, isDestructiveAction, actionLabel, statusText };
}

export const PRIVACY_POLICY_URL = 'https://innosage.co/privacy';

export const CONFIRMATION_MESSAGE =
  'Removes your guest transcription account, uploaded audio, and server transcripts from InnoSage servers once deletion completes. Local recordings and saved transcripts stay on this phone, and copies already shared elsewhere are unaffected.';
