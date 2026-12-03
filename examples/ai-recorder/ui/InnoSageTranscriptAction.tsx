import { confirmRecorderAction } from '../recorderConfirm';
import { ActivityIndicator, Platform, Text, View } from 'react-native';
import { RecorderSwitch } from '../RecorderSwitch';
import { ActionButton } from './ActionButton';
import { useTheme } from './theme';

export function RetranscribeAction({ onPress, disabled, earlierService = false }: { onPress: () => void; disabled: boolean; earlierService?: boolean }) {
  const title = earlierService ? 'Transcribe a new copy' : 'Transcribe again';
  function confirmRetranscription() {
    confirmRecorderAction(
      title,
      earlierService
        ? 'This keeps the earlier job and adds a copy to Library. You can review the upload before sending any audio.'
        : 'Transcribing again creates a new copy in Library and keeps your previous transcript. You can choose settings before sending.',
      'Continue', onPress,
    );
  }

  return <ActionButton title={title} variant="outlined" disabled={disabled} onPress={confirmRetranscription} />;
}

export function SpeakerIdentificationNotice({ message }: { message: string }) {
  const { palette, spacing, typography } = useTheme();

  return (
    <View style={{ gap: spacing.xs }}>
      <Text accessibilityRole="header" style={[typography.heading, { color: palette.text }]}>
        Speaker identification
      </Text>
      <Text selectable style={[typography.body, { color: palette.muted }]}>
        {message}
      </Text>
    </View>
  );
}

type Props = {
  serviceLabel: string;
  loading: boolean;
  serviceReady: boolean;
  canUseFree: boolean;
  supportsPro: boolean;
  publicMode?: boolean;
  usePro: boolean;
  canChoosePro: boolean;
  proDenied: boolean;
  isProduction: boolean;
  hasOperation: boolean;
  jobState?: string;
  operationEnded: boolean;
  operationPending: boolean;
  statusUnknown: boolean;
  identifySpeakers: boolean;
  canChooseSpeakers: boolean;
  busy: boolean;
  checkingStatus: boolean;
  cancellingStalled: boolean;
  onCancelStalled?(): void;
  onUsePro(value: boolean): void;
  onIdentifySpeakers(value: boolean): void;
  onRetryService(): void;
  onCheckStatus(): void;
  onTranscribe(): void;
};

export function InnoSageTranscriptAction({
  serviceLabel, loading, serviceReady, canUseFree, supportsPro, publicMode = false, usePro,
  canChoosePro, proDenied, isProduction, hasOperation, jobState, operationEnded,
  operationPending, statusUnknown, identifySpeakers, canChooseSpeakers, busy, checkingStatus,
  cancellingStalled, onCancelStalled, onUsePro, onIdentifySpeakers, onRetryService, onCheckStatus, onTranscribe,
}: Props) {
  const { palette, spacing, typography } = useTheme();
  const statusFirst = Platform.OS === 'android' || publicMode;
  const body = { ...typography.body, color: palette.text };
  const muted = { ...typography.body, color: palette.muted };
  const row = { flexDirection: 'row', alignItems: 'center', gap: spacing.sm } as const;
  const rowText = { flex: 1 };

  if (loading) {
    return (
      <View style={row}>
        <ActivityIndicator color={palette.accent} />
        <Text accessibilityLiveRegion="polite" style={[muted, rowText]}>Loading transcription settings…</Text>
      </View>
    );
  }

  const lockedJob = hasOperation && !operationEnded;
  // Transcript exposes RESERVED as "Ready to upload".
  const canResumeUpload = lockedJob && jobState === 'Ready to upload';
  const checkOnly = operationPending || statusUnknown || (lockedJob && !canResumeUpload);
  const proUnavailable = !supportsPro && (usePro || (isProduction && !canUseFree));
  const freeUnavailable = !usePro && !canUseFree;
  const canUpload = serviceReady && !checkOnly && !proUnavailable && !freeUnavailable;
  const canChangeOptions = !lockedJob && !checkOnly && !busy;
  const showProSwitch = !publicMode && supportsPro && !proDenied && (canChoosePro || lockedJob || usePro);
  const showUseFree = !publicMode && proDenied && canChoosePro && canChangeOptions && serviceReady;
  const limit = publicMode ? 'Up to 15 minutes and 50 MB.' : usePro ? 'Pro supports up to 4 hours and 512 MiB.' : 'Free supports up to 15 minutes and 50 MB.';
  const savedStatus = onCancelStalled ? 'Upload handoff unconfirmed'
    : statusUnknown ? 'Status unknown'
    : jobState ?? (serviceReady ? 'Checking saved transcription…' : 'Saved transcription');

  let uploadTitle = publicMode ? 'Send audio and transcribe' : 'Transcribe';
  if (canResumeUpload) uploadTitle = publicMode ? 'Send audio and resume' : 'Resume upload';
  else if (!publicMode && proDenied) uploadTitle = 'Retry Pro';
  else if (operationEnded) uploadTitle = publicMode ? 'Send audio and try again' : 'Start new transcription';

  return (
    <View style={{ gap: spacing.md }}>
      {serviceReady || hasOperation ? (
        <View style={{ gap: spacing.xs }}>
          {statusFirst && hasOperation ? <Text accessibilityRole="header" accessibilityLiveRegion="polite"
            style={[typography.heading, { color: palette.text }]}>{savedStatus}</Text> : null}
          <Text accessibilityRole={statusFirst && hasOperation ? undefined : 'header'}
            style={statusFirst ? muted : [typography.heading, { color: palette.text }]}>{serviceLabel}</Text>
          {hasOperation ? (
            <>
              {!statusFirst ? <Text accessibilityLiveRegion="polite" style={body}>{savedStatus}</Text> : null}
              <Text style={muted}>This job keeps its original service.</Text>
            </>
          ) : null}
        </View>
      ) : null}

      {!serviceReady ? (
        <Text accessibilityLiveRegion="polite" selectable style={body}>Could not read transcription settings.</Text>
      ) : null}
      {serviceReady && checkOnly && !checkingStatus ? (
        <Text style={muted}>
          {onCancelStalled
            ? 'The service has no confirmed start for this upload. You can check again or cancel the stalled transcription.'
            : statusUnknown ? 'Check the same operation to recover its status.' : 'Check the same operation for an update.'}
        </Text>
      ) : null}
      {serviceReady && !checkOnly && (freeUnavailable || proUnavailable) ? (
        <View style={{ gap: spacing.xs }}>
          {freeUnavailable ? (
            <Text style={body}>
              {isProduction ? 'Free transcription is unavailable in Production.' : 'Free transcription is unavailable in this build.'}
            </Text>
          ) : null}
          {!publicMode && proUnavailable ? <Text style={body}>Pro uploads are unavailable on iOS.</Text> : null}
          {!publicMode && isProduction && !proUnavailable ? <Text style={muted}>A Production Pro key is required.</Text> : null}
        </View>
      ) : null}

      {canUpload ? (
        <View style={{ gap: spacing.xs }}>
          <Text style={body}>
            {publicMode
              ? 'InnoSage processes this audio recording to create a transcript. Your original recording remains on this phone.'
              : 'Transcribing uploads this M4A recording to InnoSage.'}
          </Text>
          <Text style={muted}>{limit}</Text>
        </View>
      ) : null}

      {!publicMode && (canUpload || (serviceReady && hasOperation)) ? (
        <View style={{ gap: spacing.xs }}>
          {showProSwitch ? (
            <View style={row}>
              <Text style={[body, rowText]}>Use Pro</Text>
              <RecorderSwitch label="Use Pro" value={usePro}
                enabled={canChoosePro && canChangeOptions} onCheckedChange={onUsePro} />
            </View>
          ) : null}
          <View style={row}>
            <Text style={[body, rowText]}>Identify speakers</Text>
            <RecorderSwitch label="Identify speakers" value={identifySpeakers}
              enabled={canUpload && canChooseSpeakers && canChangeOptions} onCheckedChange={onIdentifySpeakers} />
          </View>
        </View>
      ) : null}

      {!serviceReady ? (
        <ActionButton title="Retry" variant="primary" onPress={onRetryService} />
      ) : busy ? (
        <View style={row}>
          <ActivityIndicator color={palette.accent} />
          <Text accessibilityLiveRegion="polite" style={[muted, rowText]}>
            {cancellingStalled ? 'Cancelling transcription…' : 'Submitting recording…'}
          </Text>
        </View>
      ) : checkOnly ? (
        <View style={{ gap: spacing.xs }}>
          {checkingStatus || cancellingStalled ? (
            <View style={row}>
              <ActivityIndicator color={palette.accent} />
              <Text accessibilityLiveRegion="polite" style={[muted, rowText]}>
                {cancellingStalled ? 'Checking before cancelling…' : 'Checking status…'}
              </Text>
            </View>
          ) : null}
          <ActionButton title="Check status" variant="primary" disabled={checkingStatus || cancellingStalled} onPress={onCheckStatus} />
          {onCancelStalled ? (
            <ActionButton title="Cancel stalled transcription" variant="outlined"
              disabled={checkingStatus || cancellingStalled} onPress={onCancelStalled} />
          ) : null}
        </View>
      ) : canUpload ? (
        <ActionButton title={uploadTitle} variant="primary" onPress={onTranscribe} />
      ) : null}
      {showUseFree ? <ActionButton title="Use Free" variant="outlined" onPress={() => onUsePro(false)} /> : null}
    </View>
  );
}
