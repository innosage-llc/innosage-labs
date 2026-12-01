import { useEffect, useState } from 'react';
import { Host } from '@expo/ui';
import { Alert, Button, HStack, Text } from '@expo/ui/swift-ui';
import {
  accessibilityHint,
  accessibilityLabel,
  buttonStyle,
  contentShape,
  disabled as disabledModifier,
  foregroundStyle,
  frame,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { publicStore } from '../ReleaseMode';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import { useTheme } from './theme';

export type RecordingDeleteActionProps = {
  label: string;
  disabled: boolean;
  onDelete: () => void;
};

export function RecordingDeleteAction({ label, disabled, onDelete }: RecordingDeleteActionProps) {
  const { mode, palette, spacing } = useTheme();
  const [isPresented, setIsPresented] = useState(false);

  useEffect(() => {
    if (disabled && isPresented) {
      setIsPresented(false);
    }
  }, [disabled, isPresented]);

  const confirmationMessage =
    `Delete "${label}"?\n\n` +
    'This deletes the recording and saved Recorder data from this iPhone. Shared and service copies are separate.' +
    (publicStore ? '' : ' Voice samples already saved to a voice profile remain there.');
  const deleteInk = disabled ? palette.onSurfaceVariant : palette.danger;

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
            onPress={() => {
              if (!disabled) {
                setIsPresented(true);
              }
            }}
            modifiers={[
              buttonStyle('borderless'),
              disabledModifier(disabled),
              accessibilityLabel(`Delete recording ${label}`),
              accessibilityHint('Opens a confirmation dialog before deleting this recording'),
            ]}
          >
            <HStack spacing={spacing.sm} modifiers={[frame({ minHeight: 48 }), contentShape(shapes.rectangle())]}>
              <SwiftRecorderGlyph name="delete" color={deleteInk} />
              <Text modifiers={[foregroundStyle(deleteInk)]}>Delete recording</Text>
            </HStack>
          </Button>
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
