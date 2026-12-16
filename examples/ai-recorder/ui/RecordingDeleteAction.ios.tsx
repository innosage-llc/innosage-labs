import { useEffect, useState } from 'react';
import { Host } from '@expo/ui';
import { Alert, Button, HStack, Spacer, Text } from '@expo/ui/swift-ui';
import {
  accessibilityHint,
  accessibilityLabel,
  buttonStyle,
  contentShape,
  disabled as disabledModifier,
  foregroundStyle,
  frame,
  padding,
  shapes,
} from '@expo/ui/swift-ui/modifiers';
import { SwiftRecorderGlyph } from './RecorderGlyph.ios';
import { useTheme } from './theme';

import { recordingDeleteMessage, recordingDeleteTitle, type RecordingDeleteActionProps } from './recording-delete-confirmation';

export function RecordingDeleteAction({ label, disabled, onDelete }: RecordingDeleteActionProps) {
  const { mode, palette, spacing } = useTheme();
  const [isPresented, setIsPresented] = useState(false);

  useEffect(() => {
    if (disabled && isPresented) {
      setIsPresented(false);
    }
  }, [disabled, isPresented]);

  const deleteInk = disabled ? palette.onSurfaceVariant : palette.danger;

  return (
    <Host matchContents={{ vertical: true }} colorScheme={mode} style={{ width: '100%', minHeight: 48 }}>
      <Alert
        title={recordingDeleteTitle}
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
              buttonStyle('plain'),
              disabledModifier(disabled),
              accessibilityLabel(`Delete recording ${label}`),
              accessibilityHint('Opens a confirmation dialog before deleting this recording'),
            ]}
          >
            <HStack spacing={spacing.md} modifiers={[
              padding({ horizontal: spacing.lg }), frame({ maxWidth: Infinity, minHeight: 52 }), contentShape(shapes.rectangle()),
            ]}>
              <SwiftRecorderGlyph name="delete" color={deleteInk} />
              <Text modifiers={[foregroundStyle(deleteInk)]}>Delete recording</Text>
              <Spacer />
            </HStack>
          </Button>
        </Alert.Trigger>
        <Alert.Message>
          <Text>{recordingDeleteMessage(label)}</Text>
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
