import { useEffect, useRef, useState } from 'react';
import { eraseProductionGuest, productionGuestErasurePending } from './GatewayConnection';

export function useGuestErasure(enabled: boolean) {
  const working = useRef(false);
  const [phase, setPhase] = useState<'checking' | 'idle' | 'working' | 'pending' | 'erased' | 'absent' | 'error'>('checking');

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void productionGuestErasurePending().then(
      pending => { if (active) setPhase(pending ? 'pending' : 'idle'); },
      () => { if (active) setPhase('error'); },
    );
    return () => { active = false; };
  }, [enabled]);

  async function requestErasure() {
    if (!enabled || working.current) return;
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

  return { phase, requestErasure };
}
