import { Platform } from 'react-native';
import { getFinalizedCapture } from './finalizedCapture';
import {
  AudioModule,
  RecordingPresets,
  requestNotificationPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
} from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { CaptureSession } from './captureSession';
import { microphonePermissionMessage, recordingSavedMessage } from './ui/recordFeedback';
import { defaultM4AFilename } from './audioShareFilename';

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
    session = new CaptureSession({
      recorder,
      recover: recovery?.recover,
      beforeStop: recovery?.beforeStop,
      // Expo iOS remembers the last explicit enrollment filename until given fresh options.
      prepare: recovery?.prepare ?? (() => recorder.prepareToRecordAsync(RecordingPresets.HIGH_QUALITY)),
      microphone: requestRecordingPermissionsAsync,
      notification: () => Platform.OS === 'android' ? requestNotificationPermissionsAsync() : Promise.resolve(),
      audioMode: () => setAudioModeAsync({ allowsRecording: true, allowsBackgroundRecording: true, playsInSilentMode: true }),
      permissionMessage: canAskAgain => microphonePermissionMessage(canAskAgain, Platform.OS),
      savedMessage: recordingSavedMessage,
      save: async url => {
        if (recovery) {
          const uri = await recovery.save(url);
          // Persist the local name independently of the committed audio and its key.
          try {
            const file = new File(uri);
            const name = defaultM4AFilename(file.name);
            if (name) {
              const label = new File(file.parentDirectory, file.name + '.name');
              if (!label.exists) {
                const pending = new File(file.parentDirectory, file.name + '.name.pending');
                await pending.write(name);
                await pending.move(label);
              }
            }
          } catch { /* An unavailable sidecar must not invalidate the committed audio. */ }
          return uri;
        }
        const source = new File(url);
        if (!source.exists || !source.size) throw new Error('Recording file is empty.');
        const recordings = new Directory(Paths.document, 'recordings');
        recordings.create({ idempotent: true });
        const saved = new File(recordings, `Recording-${Date.now()}-${source.name}`);
        await source.move(saved);
        return saved.uri;
      },
    });
  }
  return session;
}
