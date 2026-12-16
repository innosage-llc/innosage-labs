import { ActionButton } from './ActionButton';
import { confirmRecordingDeletion, type RecordingDeleteActionProps } from './recording-delete-confirmation';

export function RecordingDeleteAction(props: RecordingDeleteActionProps) {
  const { label, disabled } = props;

  return (
    <ActionButton
      title="Delete recording"
      destructive
      icon="delete"
      fullWidth={false}
      accessibilityLabel={`Delete recording ${label}`}
      variant="text"
      disabled={disabled}
      onPress={() => confirmRecordingDeletion(props)}
    />
  );
}
