import { confirmRecorderAction } from '../recorderConfirm';
import { Host, Switch } from '@expo/ui';
import { useState, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, Switch as NativeSwitch, Text, View } from 'react-native';
import type { RecorderSwitchProps } from '../RecorderSwitch';
import { ActionButton } from './ActionButton';
import { useTheme } from './theme';
import { RecordingActionButton, RecordingEmptyState } from './recording-workspace';

function TranscriptionOption({ label, value, enabled, onCheckedChange }: RecorderSwitchProps) {
  const { palette, mode, spacing, typography } = useTheme();
  if (Platform.OS !== 'android') {
    return <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: spacing.sm }}>
      <Pressable accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        tabIndex={-1} disabled={!enabled} onPress={() => onCheckedChange(!value)}
        style={{ flex: 1, justifyContent: 'center', minHeight: 44 }}>
        <Text style={[typography.body, { color: palette.text }]}>{label}</Text>
      </Pressable>
      <NativeSwitch accessibilityLabel={label} accessibilityRole="switch" disabled={!enabled}
        value={value} onValueChange={onCheckedChange} hitSlop={8}
        trackColor={{ false: palette.surfaceContainerHigh, true: palette.primary }}
        thumbColor={value ? palette.onPrimary : undefined} />
    </View>;
  }
  return <Host matchContents={{ vertical: true }} colorScheme={mode} seedColor={palette.primary}
    style={{ width: '100%', minHeight: 48, justifyContent: 'center' }}>
    <Switch label={label} value={value} disabled={!enabled} onValueChange={onCheckedChange} />
  </Host>;
}

export function confirmRetranscription(onPress: () => void, earlierService = false) {
  confirmRecorderAction(
    earlierService ? 'Transcribe a new copy' : 'Transcribe again',
    earlierService
      ? 'This keeps the earlier job and adds a copy to Library. You can review the upload before sending any audio.'
      : 'Transcribing again creates a new copy in Library and keeps your previous transcript. You can choose settings before sending.',
    'Continue', onPress,
  );
}

export function RetranscribeAction({ onPress, disabled, earlierService = false }: { onPress: () => void; disabled: boolean; earlierService?: boolean }) {
  const title = earlierService ? 'Transcribe a new copy' : 'Transcribe again';
  return <ActionButton title={title} variant={earlierService ? 'outlined' : 'text'} fullWidth={earlierService}
    disabled={disabled} onPress={() => confirmRetranscription(onPress, earlierService)} />;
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

function TranscribeAudioPrompt({ video, description, options, submit }: {
  video?: boolean; description: string; options?: ReactNode; submit: () => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const [reviewing, setReviewing] = useState(false);
  const title = 'Transcribe audio?';
  const send = 'Send audio and transcribe';
  const close = () => setReviewing(false);
  return <>
    <RecordingEmptyState kind="transcript" mobile video={video} onAction={() => {
      if (options) setReviewing(true);
      else confirmRecorderAction(title, description, send, submit);
    }} />
    {reviewing ? <Modal transparent animationType="fade" presentationStyle="overFullScreen" onRequestClose={close}>
      <View style={{ flex: 1, justifyContent: 'center', padding: spacing.xl, backgroundColor: '#00000080' }}>
        <View accessibilityViewIsModal style={{ alignSelf: 'center', width: '100%', maxWidth: 420,
          maxHeight: '85%', borderRadius: 20, backgroundColor: palette.surfaceContainer }}>
          <ScrollView contentContainerStyle={{ padding: spacing.xl, gap: spacing.md }}>
            <Text accessibilityRole="header" style={[typography.heading, { color: palette.onSurface }]}>{title}</Text>
            <Text style={[typography.body, { color: palette.onSurface }]}>{description}</Text>
            {options}
            <ActionButton title={send} onPress={() => { close(); submit(); }} />
            <ActionButton title="Cancel" variant="text" onPress={close} />
          </ScrollView>
        </View>
      </View>
    </Modal> : null}
  </>;
}

type Props = {
  loading: boolean;
  serviceReady: boolean;
  canUseFree: boolean;
  supportsPro: boolean;
  publicMode?: boolean;
  stagingAudioOnly?: boolean;
  showEmptyState?: boolean;
  webLibrary?: boolean;
  nativeDetail?: boolean;
  importedVideo?: boolean;
  usePro: boolean;
  canChoosePro: boolean;
  proDenied: boolean;
  proTransferBlocked?: boolean;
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
  stopping?: boolean;
  retryingRecovery?: boolean;
  onRetryRecovery?: () => void;
  onResumeSetup?: () => void;
  confirmRestart?: boolean;
  handoffUnconfirmed: boolean;
  checkedMessage?: string;
  handoffDiagnostic?: ReactNode;
  onUsePro(value: boolean): void;
  onIdentifySpeakers(value: boolean): void;
  onRetryService(): void;
  onCheckStatus(): void;
  onConfirmStop?: () => void;
  onTranscribe(): void;
};

export function InnoSageTranscriptAction({
  loading, serviceReady, canUseFree, supportsPro, publicMode = false, stagingAudioOnly = false,
  showEmptyState, webLibrary, nativeDetail, importedVideo, usePro,
  canChoosePro, proDenied, proTransferBlocked, isProduction, hasOperation, jobState, operationEnded,
  operationPending, statusUnknown, identifySpeakers, canChooseSpeakers, busy, checkingStatus, stopping,
  retryingRecovery, onRetryRecovery, onResumeSetup, confirmRestart,
  handoffUnconfirmed, checkedMessage, handoffDiagnostic, onUsePro, onIdentifySpeakers, onRetryService, onCheckStatus, onConfirmStop, onTranscribe,
}: Props) {
  const { palette, spacing, typography } = useTheme();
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
  const offerRecovery = !!onRetryRecovery && lockedJob && (handoffUnconfirmed || statusUnknown);
  const canUpload = serviceReady && !checkOnly && !proUnavailable && !freeUnavailable && !(usePro && proTransferBlocked);
  const canChangeOptions = !lockedJob && !checkOnly && !busy;
  const showProSwitch = !publicMode && supportsPro && !proDenied && (canChoosePro || usePro);
  const showUseFree = !publicMode && proDenied && canChoosePro && canChangeOptions && serviceReady;
  const plan = usePro ? 'Pro' : 'Free';
  const limit = usePro ? 'Up to 4 hours and 512 MiB' : 'Up to 15 min and 50 MB';
  const environment = publicMode ? undefined : isProduction ? 'Production' : 'Staging';
  const savedStatus = statusUnknown ? 'Status unknown'
    : handoffUnconfirmed ? 'Upload handoff unconfirmed'
    : jobState ?? 'Saved transcription';
  const detail = onResumeSetup ? 'Resume setup checks the original request without sending audio.'
    : statusUnknown ? 'Check again to see whether your recording was received.'
    : handoffUnconfirmed ? (offerRecovery
      ? 'Retry recovery checks this same transcription again. It won’t send your audio again.'
      : 'The service hasn’t confirmed that processing started. You can check again later.')
    : 'You can go back to the recording. The status updates automatically while this page is open.';

  let uploadTitle = publicMode || stagingAudioOnly ? 'Send audio and transcribe' : 'Transcribe';
  if (canResumeUpload) uploadTitle = publicMode || stagingAudioOnly ? 'Send audio and resume' : 'Resume upload';
  else if (!publicMode && proDenied) uploadTitle = 'Retry Pro';
  else if (operationEnded) uploadTitle = publicMode || stagingAudioOnly ? 'Send audio and try again' : 'Start new transcription';
  const options = !publicMode && canUpload && !lockedJob ? (
    <View style={{ gap: spacing.xs }}>
      {showProSwitch ? <TranscriptionOption label="Use Pro" value={usePro}
        enabled={canChoosePro && canChangeOptions} onCheckedChange={onUsePro} /> : null}
      {stagingAudioOnly ? <Text style={muted}>Send audio only to Staging Free. Video stays on this device.</Text>
        : <TranscriptionOption label="Identify speakers" value={identifySpeakers}
            enabled={canChooseSpeakers && canChangeOptions} onCheckedChange={onIdentifySpeakers} />}
    </View>
  ) : null;
  const audioConsent = (importedVideo ? 'Send only this video’s audio' : 'Send a copy of this audio') +
    ` to InnoSage ${[environment, plan].filter(Boolean).join(' ')}. ${importedVideo ? 'The video' : 'The original'} stays on this device. ${limit}.`;
  if (nativeDetail && showEmptyState && !hasOperation && !busy && !proDenied && canUpload) {
    return <TranscribeAudioPrompt video={importedVideo} description={audioConsent}
      options={showProSwitch || (!publicMode && canChooseSpeakers) ? options : undefined} submit={onTranscribe} />;
  }
  if (showEmptyState && !hasOperation && !busy && !proDenied && canUpload && !stagingAudioOnly) {
    if (importedVideo) return <View style={{ gap: spacing.md }}>
      <View style={{ gap: spacing.xs }}>
        <Text accessibilityRole="header" style={[typography.recordingEmptyHeading, { color: palette.onSurface }]}>No transcript yet</Text>
        <Text style={body}>Only audio is sent for transcription.</Text>
      </View>
      <View style={[row, { flexWrap: 'wrap' }]}>
        <ActionButton title="Transcribe audio" variant="primary" fullWidth={false} onPress={onTranscribe} />
        <Text style={[typography.dayLabel, { color: palette.secondary }]}>{[environment, plan, limit].filter(Boolean).join(' · ')}</Text>
      </View>
      {options}
    </View>;
    return <RecordingEmptyState kind="transcript" webLibrary={webLibrary} onAction={onTranscribe}>
      {options ? <View style={{ width: '100%', maxWidth: 284, marginTop: spacing.md }}>
        <Text style={[typography.dayLabel, { color: palette.secondary }]}>
          {[environment, plan, limit].filter(Boolean).join(' · ')}
        </Text>
        {options}
      </View> : null}
    </RecordingEmptyState>;
  }

  const PrimaryAction = showEmptyState ? RecordingActionButton : ActionButton;
  const controls = (
    <View style={{ gap: spacing.xl }}>
      {hasOperation ? <View style={{ gap: spacing.sm }}>
        <Text accessibilityRole="header" accessibilityLiveRegion="polite"
          style={[typography.heading, { color: palette.text }]}>{savedStatus}</Text>
        {serviceReady && (checkOnly || checkedMessage) ? <Text accessibilityLiveRegion="polite" style={body}>
          {retryingRecovery ? 'Checking for the original transcript…' : checkingStatus ? 'Checking status…' : checkedMessage || detail}
        </Text> : null}
        {lockedJob && !canUpload && !publicMode ? <Text style={[typography.dayLabel, { color: palette.muted }]}>
          {['InnoSage', environment, plan, identifySpeakers ? 'Speaker identification on' : undefined].filter(Boolean).join(' · ')}
        </Text> : null}
      </View> : null}

      {!serviceReady ? (
        <Text accessibilityLiveRegion="polite" selectable style={body}>Could not read transcription settings.</Text>
      ) : usePro && proTransferBlocked ? (
        <Text accessibilityLiveRegion="polite" selectable style={body}>Add your Pro key in Settings to start a new Pro transcription.</Text>
      ) : null}
      {serviceReady && !checkOnly && (freeUnavailable || proUnavailable) ? (
        <View style={{ gap: spacing.xs }}>
          {freeUnavailable ? (
            <Text style={body}>
              {isProduction ? 'Free transcription is unavailable in Production.' : 'Free transcription is unavailable in this build.'}
            </Text>
          ) : null}
          {!publicMode && proUnavailable ? <Text style={body}>Pro transcription is unavailable in this build.</Text> : null}
          {!publicMode && isProduction && !proUnavailable ? <Text style={muted}>A Production Pro key is required.</Text> : null}
        </View>
      ) : null}

      {canUpload ? (
        <View style={{ gap: spacing.sm }}>
          <Text style={body}>{importedVideo ? 'Only audio is sent for transcription.'
            : 'Send a copy of this recording to InnoSage for transcription. The original stays on this device.'}</Text>
          <Text style={[typography.dayLabel, { color: palette.muted }]}>
            {[environment, publicMode ? undefined : plan, limit].filter(Boolean).join(' · ')}
          </Text>
        </View>
      ) : null}

      {options}

      {!serviceReady ? (
        <PrimaryAction title="Retry" variant="primary" onPress={onRetryService} />
      ) : busy ? (
        <View style={row}>
          <ActivityIndicator color={palette.accent} />
          <Text accessibilityLiveRegion="polite" style={[muted, rowText]}>
            {stopping ? 'Stopping transcription…' : 'Submitting recording…'}
          </Text>
        </View>
      ) : checkOnly ? (
        <View style={{ gap: spacing.sm }}>
          {onResumeSetup ? <ActionButton title="Resume setup" variant="primary"
            disabled={checkingStatus || retryingRecovery} onPress={onResumeSetup} />
          : offerRecovery ? <ActionButton title="Retry recovery" variant="primary"
            disabled={checkingStatus || retryingRecovery} onPress={onRetryRecovery} /> : null}
          <ActionButton title="Check status" variant={offerRecovery ? 'text' : 'tonal'}
            disabled={checkingStatus || retryingRecovery} onPress={onCheckStatus} />
          {handoffUnconfirmed ? handoffDiagnostic : null}
        </View>
      ) : canUpload ? (
        <PrimaryAction title={uploadTitle} variant="primary" onPress={confirmRestart ? () => confirmRecorderAction(
          'Start a new transcription?',
          'This starts a separate transcription and sends a new copy of this audio. Your original stays on this device.',
          'Send audio and transcribe', onTranscribe, 'Keep recording',
        ) : Platform.OS === 'android' && canResumeUpload && identifySpeakers && usePro && !isProduction && !publicMode
          ? () => confirmRecorderAction('Resume upload?', 'Send this audio to Staging Pro using the original request and its original account. Your recording stays on this device.',
            'Send audio', onTranscribe)
          : nativeDetail ? () => confirmRecorderAction('Transcribe audio?', audioConsent, 'Send audio and transcribe', onTranscribe) : onTranscribe} />
      ) : null}
      {onConfirmStop && serviceReady && handoffUnconfirmed && !statusUnknown && !busy && !retryingRecovery ? <ActionButton
        title="Stop this transcription" variant="text" disabled={checkingStatus} onPress={() => confirmRecorderAction(
          'Stop this transcription?',
          'The service may already be processing this audio. Stopping discards any remote result for this attempt. Your recording stays on this device. Nothing is uploaded again unless you start a new transcription.',
          'Stop transcription', onConfirmStop, 'Keep waiting', true,
        )} /> : null}
      {showUseFree ? <ActionButton title="Use Free" variant="outlined" onPress={() => onUsePro(false)} /> : null}
    </View>
  );
  return showEmptyState && !canUpload
    ? <RecordingEmptyState kind="transcript" webLibrary={webLibrary} mobile={nativeDetail} video={importedVideo}>{controls}</RecordingEmptyState>
    : controls;
}
