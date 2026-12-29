import { PermissionsAndroid, Platform } from 'react-native';
import { getFinalizedCapture } from './finalizedCapture';
import {
  AudioModule,
  RecordingPresets,
  getRecordingPermissionsAsync,
  requestNotificationPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { CaptureSession } from './captureSession';
import { microphonePermissionMessage, recordingSavedMessage } from './ui/recordFeedback';
import { timestampM4AFilename } from './audioShareFilename';

type CaptureMetadata = { recordedAt: number; filename: string };
export const captureMetadataSuffix = '.capture.json';

export function readCaptureMetadata(recording: File): CaptureMetadata | undefined {
  try {
    const sidecar = new File(recording.parentDirectory, recording.name + captureMetadataSuffix);
    if (!sidecar.exists) return undefined;
    const metadata = JSON.parse(sidecar.textSync()) as CaptureMetadata;
    if (Number.isFinite(metadata?.recordedAt) && /^\d{8}-\d{6}\.m4a$/.test(metadata.filename)) return metadata;
  } catch { /* Unavailable metadata must not hide a saved recording. */ }
}

function rememberCapture(directory: Directory, storageName: string, metadata: CaptureMetadata) {
  if (!/\.m4a$/i.test(storageName)) return;
  try {
    directory.create({ idempotent: true });
    const label = new File(directory, storageName + captureMetadataSuffix);
    if (label.exists) return;
    const pending = new File(directory, label.name + '.pending');
    pending.writeSync(JSON.stringify(metadata));
    pending.moveSync(label);
  } catch { /* A metadata write must not stop capture or invalidate committed audio. */ }
}

let session: CaptureSession | undefined;

/** Activity recreation replaces the screen, not this runtime-scoped capture owner. */
export function getCaptureSession() {
  if (!session) {
    // Same platform options as the installed useAudioRecorder(HIGH_QUALITY) hook.
    const { android, ios, web, ...common } = RecordingPresets.HIGH_QUALITY;
    const options = { ...common, isMeteringEnabled: false,
      ...(Platform.OS === 'ios' ? ios : Platform.OS === 'web' ? web : android) };
    const recorder = new AudioModule.AudioRecorder(options);
    const recovery = getFinalizedCapture(recorder, RecordingPresets.HIGH_QUALITY);
    let captureMetadata: CaptureMetadata | undefined;
    session = new CaptureSession({
      recorder,
      recover: recovery?.recover,
      beforeStop: recovery?.beforeStop,
      didStart: recordedAt => {
        const filename = timestampM4AFilename(recordedAt);
        captureMetadata = filename ? { recordedAt, filename } : undefined;
        // The native adapters retain the prepared storage name through recovery.
        if (recovery && recorder.uri && captureMetadata) {
          rememberCapture(new Directory(Paths.document, 'recordings'), new File(recorder.uri).name, captureMetadata);
        }
      },
      // Expo iOS remembers the last explicit enrollment filename until given fresh options.
      prepare: recovery?.prepare ?? (() => recorder.prepareToRecordAsync(RecordingPresets.HIGH_QUALITY)),
      microphone: async () => {
        const permission = await getRecordingPermissionsAsync();
        return permission.granted ? permission : requestRecordingPermissionsAsync();
      },
      notification: async () => {
        // Even a redundant Android permission activity backgrounds the app.
        if (Platform.OS !== 'android' || Number(Platform.Version) < 33 ||
          await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)) return;
        return requestNotificationPermissionsAsync();
      },
      audioMode: () => setAudioModeAsync({ allowsRecording: true, allowsBackgroundRecording: true, playsInSilentMode: true }),
      permissionMessage: canAskAgain => microphonePermissionMessage(canAskAgain, Platform.OS),
      savedMessage: recordingSavedMessage,
      // Android's finalized commit is idempotent for this exact source URI.
      // Only the camera-verification UI exposes this action.
      retrySave: Platform.OS === 'android' && recovery ? recovery.save : undefined,
      save: async url => {
        const metadata = captureMetadata;
        captureMetadata = undefined;
        if (recovery) {
          const uri = await recovery.save(url);
          if (metadata) {
            try {
              const file = new File(uri);
              rememberCapture(file.parentDirectory, file.name, metadata);
            } catch { /* The recording is already committed. */ }
          }
          return uri;
        }
        const source = new File(url);
        if (!source.exists || !source.size) throw new Error('Recording file is empty.');
        const recordings = new Directory(Paths.document, 'recordings');
        recordings.create({ idempotent: true });
        const saved = new File(recordings, `Recording-${metadata?.recordedAt ?? Date.now()}-${source.name}`);
        await source.move(saved);
        if (metadata) rememberCapture(recordings, saved.name, metadata);
        return saved.uri;
      },
    });
  }
  return session;
}
