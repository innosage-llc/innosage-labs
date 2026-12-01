import { fetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import { File, FileMode } from "expo-file-system";
import { sha256 } from "@noble/hashes/sha2.js";
import { ProClient } from "./ProClient";
import { uploadRecording } from "./NativeUpload";
import { services, serviceForWorker, SERVICE_KEY, serviceId, type ServiceId, type InnoSageServiceId } from "./ServiceConfig";
import { voiceService, supportsVoiceRealm } from './DeviceVoiceNative';
import { publicStore } from './ReleaseMode';

const clients = new Map<InnoSageServiceId, ProClient>();
export function clientForService(id: InnoSageServiceId) {
  let client = clients.get(id);
  if (!client) {
    const config = services[id];
    client = new ProClient(config.workerURL, config.routerURL,
      (url, init) => fetch(url, init), SecureStore, uploadRecording,
      supportsVoiceRealm(id));
    clients.set(id, client);
  }
  return client;
}
export function clientForOperation(operation: { workerURL: string }) {
  return clientForService(serviceForWorker(operation.workerURL));
}
export async function selectedService() {
  if (publicStore) return 'production' as const;
  return serviceId((await SecureStore.getItemAsync(SERVICE_KEY)) ?? voiceService ?? null);
}
export async function selectService(id: ServiceId) {
  if (publicStore) throw new Error('The App Store version uses Production transcription.');
  await SecureStore.setItemAsync(SERVICE_KEY, id);
}

export async function hashRecording(file: File, signal?: AbortSignal) {
  const digest = sha256.create();
  const handle = file.open(FileMode.ReadOnly);
  try {
    while (true) {
      signal?.throwIfAborted();
      const chunk = await handle.readBytes(1024 * 1024);
      if (!chunk.length) break;
      digest.update(chunk);
    }
    return Array.from(digest.digest(), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  } finally {
    handle.close();
  }
}
