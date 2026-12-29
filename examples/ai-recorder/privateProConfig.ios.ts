import { requireNativeModule } from 'expo';
import { verifiedPrivatePro } from './privatePro';

export function privateProConfig() {
  const { origin, epoch } = requireNativeModule<{
    privateProConfiguration(): { origin?: string; epoch?: number };
  }>('RecorderUpload').privateProConfiguration();
  if (origin === undefined && epoch === undefined) return undefined;
  return verifiedPrivatePro(origin, epoch);
}
