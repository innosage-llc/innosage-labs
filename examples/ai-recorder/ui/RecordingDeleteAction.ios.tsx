import { useEffect, useState } from 'react';
import { Host } from '@expo/ui';
import { Alert, Button, Text } from '@expo/ui/swift-ui';
import {
  accessibilityHint,
  accessibilityLabel,
  buttonStyle,
  disabled as disabledModifier,
  frame,
} from '@expo/ui/swift-ui/modifiers';
import { iosAppStore } from '../ReleaseMode';
import { useTheme } from './theme';

export type RecordingDeleteActionProps = {
  label: string;
  disabled: boolean;
  onDelete: () => void;
};

export function RecordingDeleteAction({ label, disabled, onDelete }: RecordingDeleteActionProps) {
  const { mode } = useTheme();
  const [isPresented, setIsPresented] = useState(false);

  useEffect(() => {
    if (disabled && isPresented) {
      setIsPresented(false);
    }
  }, [disabled, isPresented]);

  const confirmationMessage =
    `Delete "${label}"?\n\n` +
    'This deletes the recording and saved Recorder data from this iPhone. Shared and service copies are separate.' +
    (iosAppStore ? '' : ' Voice samples already saved to a voice profile remain there.');

  return (
    <Host matchContents colorScheme={mode} style={{ alignSelf: 'flex-start', minHeight: 48 }}>
      <Alert
        title="Delete recording?"
        isPresented={isPresented}
        onIsPresentedChange={setIsPresented}
      >
        <Alert.Trigger>
          <Button
            role="destructive"
            label="Delete recording"
            onPress={() => {
              if (!disabled) {
                setIsPresented(true);
              }
            }}
            modifiers={[
              buttonStyle('borderless'),
              frame({ minHeight: 44 }),
              disabledModifier(disabled),
              accessibilityLabel(`Delete recording ${label}`),
              accessibilityHint('Opens a confirmation dialog before deleting this recording'),
            ]}
          />
        </Alert.Trigger>
        <Alert.Message>
          <Text>{confirmationMessage}</Text>
        </Alert.Message>
        <Alert.Actions>
          <Button
            role="cancel"
            label="Cancel"
            onPress={() => setIsPresented(false)}
          />
          <Button
            role="destructive"
            label="Delete"
            onPress={() => {
              setIsPresented(false);
              if (!disabled) {
                onDelete();
              }
            }}
          />
        </Alert.Actions>
      </Alert>
    </Host>
  );
}
