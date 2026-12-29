import { Platform } from 'react-native';
import { fetch } from "./recorderHttp";
import * as SecureStore from "./credentialStore";
import { privateProConfig } from './privateProConfig';
import { ProClient } from "./ProClient";
import { uploadRecording } from "./NativeUpload";
import { services, serviceForWorker, SERVICE_KEY, serviceId, type ServiceId, type InnoSageServiceId } from "./ServiceConfig";
import { supportsVoiceRealm } from './DeviceVoiceNative';
import { publicStore } from './ReleaseMode';
import { defaultRealm, assertServiceAllowed } from './serviceEnvironment';

const clients = new Map<InnoSageServiceId, ProClient>();
export function clientForService(id: InnoSageServiceId) {
  assertServiceAllowed(id);
  let client = clients.get(id);
  if (!client) {
    const config = services[id];
    const route = id === 'staging' && Platform.OS === 'ios' && !publicStore ? privateProConfig() : undefined;
    client = new ProClient(config.workerURL, route?.origin ?? config.routerURL,
      (url, init) => fetch(url, init), SecureStore, uploadRecording,
      supportsVoiceRealm(id), Platform.OS === 'android' && !publicStore && id === 'staging', route);
    clients.set(id, client);
  }
  return client;
}
export function clientForOperation(operation: { workerURL: string }) {
  return clientForService(serviceForWorker(operation.workerURL));
}
export function initialService(): ServiceId {
  return publicStore ? 'production' : defaultRealm() ?? 'staging';
}
export async function selectedService() {
  if (publicStore) return 'production' as const;
  const id = serviceId((await SecureStore.getItemAsync(SERVICE_KEY)) ?? initialService());
  assertServiceAllowed(id);
  return id;
}
export async function selectService(id: ServiceId) {
  assertServiceAllowed(id);
  if (publicStore) throw new Error('The App Store version uses Production transcription.');
  await SecureStore.setItemAsync(SERVICE_KEY, id);
}
export { hashRecording } from "./hashRecording";
