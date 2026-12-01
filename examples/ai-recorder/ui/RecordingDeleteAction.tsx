import { Alert, Platform } from 'react-native';
import { voiceService } from '../DeviceVoiceNative';
import { ActionButton } from './ActionButton';

export type RecordingDeleteActionProps = {
  label: string;
  disabled: boolean;
  onDelete: () => void;
};

export function RecordingDeleteAction({ label, disabled, onDelete }: RecordingDeleteActionProps) {
  const title = 'Delete recording?';
  const message =
    `Delete "${label}"?\n\n` +
    'This deletes the recording and saved Recorder data from this device. Shared and service copies are separate.' +
    (voiceService ? ' Voice samples already saved to a voice profile remain there.' : '');

  const handlePress = () => {
    if (disabled) return;

    if (Platform.OS === 'web' && typeof globalThis.confirm === 'function') {
      if (globalThis.confirm(`${title}\n\n${message}`)) {
        onDelete();
      }
      return;
    }

    Alert.alert(
      title,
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
  };

  return (
    <ActionButton
      title="Delete recording"
      destructive
      icon="delete"
      fullWidth={false}
      accessibilityLabel={`Delete recording ${label}`}
      variant="text"
      disabled={disabled}
      onPress={handlePress}
    />
  );
}
