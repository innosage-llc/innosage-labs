import { Alert, Platform } from 'react-native';
import { voiceService } from '../DeviceVoiceNative';
import { publicStore } from '../ReleaseMode';

export type RecordingDeleteActionProps = {
  label: string;
  disabled: boolean;
  onDelete: () => void;
};

export const recordingDeleteTitle = 'Delete recording?';

export function recordingDeleteMessage(label: string) {
  const ios = Platform.OS === 'ios';
  const voiceProfiles = ios ? !publicStore : !!voiceService;
  return `Delete "${label}"?\n\n` +
    `This deletes the recording and saved Recorder data from this ${ios ? 'iPhone' : 'device'}. Shared and service copies are separate.` +
    (voiceProfiles ? ' Voice samples already saved to a voice profile remain there.' : '');
}

export function confirmRecordingDeletion({ label, disabled, onDelete }: RecordingDeleteActionProps) {
  if (disabled) return;
  const message = recordingDeleteMessage(label);

  if (Platform.OS === 'web' && typeof globalThis.confirm === 'function') {
    if (globalThis.confirm(`${recordingDeleteTitle}\n\n${message}`)) {
      onDelete();
    }
    return;
  }

  Alert.alert(
    recordingDeleteTitle,
    message,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          if (!disabled) {
            onDelete();
          }
        },
      },
    ],
    { cancelable: true }
  );
}
