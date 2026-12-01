import { Modal, Text } from 'react-native';
import { DetailShell } from './ui/DetailShell';
import { useTheme } from './ui/theme';

/** Browser launch scope deliberately excludes native key storage/provider access. */
export function ProSettings({ onClose }: { onClose: () => void }) {
  const { palette, spacing, typography } = useTheme();
  return (
    <Modal onRequestClose={onClose}>
      <DetailShell title="Transcription service" onBack={onClose} backLabel="Back to settings">
        <Text style={[typography.body, { color: palette.text, padding: spacing.lg }]}>
          File import, transcription and service-key management are available in the Android and iOS apps. Supported desktop browsers can record and play back meeting audio locally, and no service keys are stored by this browser.
        </Text>
      </DetailShell>
    </Modal>
  );
}
