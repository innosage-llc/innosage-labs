import { Host as InputHost, TextInput, useNativeState } from '@expo/ui';
import { ChoiceMark } from './ChoiceMark';
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AppState, Platform, Pressable, Text, View } from 'react-native';
import { formatSimilarity, matchPolicy, type SpeakerMatch } from '../../deviceMatchEvidence';
import type { VoiceWindow } from '../../deviceMatchPlan';
import { RecorderSwitch } from '../../RecorderSwitch';
import { ActionButton } from '../ActionButton';
import { formatRecordingTime } from '../recording-display';
import { useTheme } from '../theme';

type Profile = { id: string; name: string; learningConsent?: boolean };
type Turn = { timestamp?: string; endTimestamp?: string; text: string; speakerId?: string };

type Props = {
  turns: readonly Turn[];
  profiles: readonly Profile[];
  assignments: Readonly<Record<string, string>>;
  onAssign: (speakerId: string, profileId: string | null, learn?: boolean) => Promise<number | 'learning_failed' | void>;
  onUndoSamples?: (speakerId: string, profileId: string) => Promise<number>;
  onMatch?: (profileIds: readonly string[]) => Promise<Readonly<Record<string, SpeakerMatch>>>;
  /** Verified representative audio ranges for this meeting. */
  windows?: readonly VoiceWindow[];
  /** Resolves only after full local playback. */
  onPreviewSample?: (window: VoiceWindow, signal: AbortSignal) => Promise<void>;
  /** Returns true for a new sample and false for a duplicate. */
  onAddReviewedSample?: (window: VoiceWindow, profileId: string, consent: boolean) => Promise<boolean>;
  /** Creates a profile and assigns all turns of the reviewed speaker in this meeting. */
  onCreateAndAssign?: (window: VoiceWindow, name: string, consent: boolean) => Promise<void>;
  savedEdit?: ReactNode;
  renderTimestamp?: (start?: string, end?: string) => ReactNode;
};

const localDevice = Platform.OS === 'web' ? 'this device' : 'this phone';
const selectVerb = Platform.OS === 'web' ? 'Select' : 'Tap';

function numberedSpeaker(id: string | undefined): id is string {
  return id !== undefined && /^SPEAKER_0[1-8]$/.test(id);
}

function speakerLabel(id: string) {
  return `Speaker ${id.slice(-1)}`;
}

function matchStatusLabel(kind: SpeakerMatch['kind']) {
  if (kind === 'unknown') return 'Unknown speaker';
  if (kind === 'needs_review') return 'Needs review';
}

function isValidSpeakerMatch(result: SpeakerMatch | undefined, requested: ReadonlySet<string>): result is SpeakerMatch {
  if (!result || !Array.isArray(result.excerpts)) return false;
  if (result.kind === 'suggested' || result.kind === 'possible') {
    return typeof result.profileId === 'string' && requested.has(result.profileId);
  }
  return result.kind === 'unknown' || result.kind === 'needs_review';
}

function excerptOutcome(
  outcome: string,
  matchIds: readonly string[],
  profilesById: ReadonlyMap<string, Profile>,
): { label: string; matched: boolean } | undefined {
  if (outcome === 'unknown') return { label: 'Below match threshold', matched: false };
  if (outcome === 'insufficient') return { label: 'Too little clear speech', matched: false };
  if (outcome === 'needs_review') return { label: 'Similar profiles', matched: false };
  if (!matchIds.includes(outcome)) return undefined;
  const profile = profilesById.get(outcome);
  return profile ? { label: profile.name, matched: true } : undefined;
}

export function DeviceMatchNotice({ message }: { message: string }) {
  const { palette, spacing, typography } = useTheme();
  return <View style={{ gap: spacing.xs }}>
    <Text accessibilityRole="header" style={[typography.heading, { color: palette.text }]}>Match speakers</Text>
    <Text style={[typography.body, { color: palette.muted }]}>{message}</Text>
  </View>;
}

type ReviewNotice = { text: string; error?: boolean };
type Creation = { revision: number; name: string };
type ParticipantNameField = { revision: number; getName: () => string };
type Review = (
  | { phase: 'idle'; notice?: ReviewNotice }
  | { phase: 'playing'; window: VoiceWindow; controller: AbortController }
  | { phase: 'reviewed' | 'saving'; window: VoiceWindow; profile?: Profile; consented: boolean; notice?: ReviewNotice }
) & { creation?: Creation };

function excerptTime(ms: number) {
  const whole = formatRecordingTime(ms / 1000);
  const fraction = ms % 1000;
  return fraction ? `${whole}.${String(fraction).padStart(3, '0').replace(/0+$/, '')}` : whole;
}

function includesProfile(profiles: readonly Profile[], choice: Profile) {
  return profiles.some(profile => profile.id === choice.id && profile.name === choice.name);
}

function participantNameError(name: string, profiles: readonly Profile[]) {
  const trimmed = name.trim();
  if (/\p{Cc}/u.test(name)) return 'Remove control characters from the name.';
  if (trimmed.length > 100) return 'Use 100 characters or fewer.';
  const key = trimmed.toLowerCase();
  if (key && profiles.some(profile => profile.name.trim().toLowerCase() === key)) {
    return 'A profile already uses this name. Enter a different name.';
  }
}

function ParticipantNameInput({ revision, initialName, editable, fieldRef, onChangeText }: {
  revision: number;
  initialName: string;
  editable: boolean;
  fieldRef: RefObject<ParticipantNameField | null>;
  onChangeText: () => void;
}) {
  const { mode, palette, spacing, typography } = useTheme();
  const name = useNativeState(initialName);
  useLayoutEffect(() => {
    const field = { revision, getName: () => name.get() };
    fieldRef.current = field;
    return () => {
      if (fieldRef.current === field) fieldRef.current = null;
    };
  }, [fieldRef, name, revision]);

  return <>
    <Text style={[typography.body, { color: palette.text }]}>Participant name</Text>
    <InputHost matchContents={{ vertical: true }} colorScheme={mode} style={{ width: '100%' }}>
      <TextInput accessibilityLabel="Participant name" value={name} editable={editable}
        onChangeText={onChangeText} textStyle={{ color: palette.text }}
        style={{ width: '100%', borderColor: palette.controlBorder, borderWidth: 1, padding: spacing.md }} />
    </InputHost>
  </>;
}

function SpeakerSampleReview({ speaker, assignedProfileName, turns, windows, profiles, busy, onPreviewSample, onAddReviewedSample,
  onCreateAndAssign, onStartPreview, stopPreviewRef, children }:
  Pick<Props, 'turns' | 'windows' | 'profiles' | 'onPreviewSample' | 'onAddReviewedSample' | 'onCreateAndAssign'> &
  {
    speaker: string;
    assignedProfileName?: string;
    busy: boolean;
    onStartPreview?: () => void;
    stopPreviewRef?: RefObject<(() => void) | null>;
    children: ReactNode;
  }) {
  const { mode, palette, spacing, typography } = useTheme();
  const [review, setReview] = useState<Review>({ phase: 'idle' });
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const current = useRef(review);
  const active = useRef(false);
  const creationRevision = useRef(0);
  const participantNameField = useRef<ParticipantNameField | null>(null);
  const inputs = useRef({ profiles, busy, onPreviewSample, onAddReviewedSample, onCreateAndAssign, onStartPreview });
  const canPreview = onPreviewSample !== undefined;
  const canAdd = onAddReviewedSample !== undefined;
  const canCreate = onCreateAndAssign !== undefined;
  const excerpts = windows?.filter(window => window.speaker === speaker).slice(0, 2) ?? [];
  const label = speakerLabel(speaker);

  const updateReview = useCallback((next: Review) => {
    // Native control events and playback completion can arrive before React renders the next state.
    current.current = next;
    setReview(next);
  }, []);

  const stopPreview = useCallback(() => {
    const previous = current.current;
    if (previous.phase !== 'playing') return;
    updateReview({ phase: 'idle', creation: previous.creation });
    previous.controller.abort();
  }, [updateReview]);

  useLayoutEffect(() => {
    if (!stopPreviewRef) return;
    stopPreviewRef.current = stopPreview;
    return () => {
      if (stopPreviewRef.current === stopPreview) stopPreviewRef.current = null;
    };
  }, [stopPreviewRef, stopPreview]);

  useLayoutEffect(() => {
    function updateAppState(state: string | null | undefined) {
      active.current = state === 'active';
      setForeground(active.current);
      if (active.current) return;
      const previous = current.current;
      updateReview({ phase: 'idle' });
      if (previous.phase === 'playing') previous.controller.abort();
    }

    updateReview({ phase: 'idle' });
    updateAppState(AppState.currentState);
    const subscription = AppState.addEventListener('change', updateAppState);
    return () => {
      active.current = false;
      const previous = current.current;
      if (previous.phase === 'playing') previous.controller.abort();
      subscription.remove();
    };
  }, [speaker, turns, windows, canPreview, canAdd, canCreate, updateReview]);

  useLayoutEffect(() => {
    inputs.current = { profiles, busy, onPreviewSample, onAddReviewedSample, onCreateAndAssign, onStartPreview };
    const selected = current.current;
    if ((selected.phase === 'reviewed' || selected.phase === 'saving') && selected.profile &&
        !includesProfile(profiles, selected.profile)) {
      updateReview(selected.phase === 'reviewed'
        ? { phase: 'reviewed', window: selected.window, consented: false }
        : { phase: 'idle' });
    } else if (selected.phase === 'reviewed' && selected.creation && selected.consented &&
        participantNameError(selected.creation.name, profiles)) {
      updateReview({ ...selected, consented: false });
    }
  }, [profiles, busy, onPreviewSample, onAddReviewedSample, onCreateAndAssign, onStartPreview, updateReview]);

  function isCurrent(expected: Review) {
    return active.current && current.current === expected;
  }

  async function togglePreview(window: VoiceWindow) {
    if (!isCurrent(review)) return;
    if (review.phase === 'playing' && review.window === window) {
      updateReview({ phase: 'idle', creation: review.creation });
      review.controller.abort();
      return;
    }
    const preview = inputs.current.onPreviewSample;
    if (!preview || inputs.current.busy || review.phase === 'saving') return;
    inputs.current.onStartPreview?.();
    const controller = new AbortController();
    const creation = review.creation && { ...review.creation, revision: ++creationRevision.current };
    const playing: Review = { phase: 'playing', window, controller, creation };
    updateReview(playing);
    if (review.phase === 'playing') review.controller.abort();
    try {
      await preview(window, controller.signal);
      if (isCurrent(playing) && !controller.signal.aborted) {
        updateReview({ phase: 'reviewed', window, consented: false, creation });
      }
    } catch {
      if (isCurrent(playing) && !controller.signal.aborted) {
        updateReview({ phase: 'idle', creation, notice: { text: 'Could not play this excerpt. Try again.', error: true } });
      }
    }
  }

  async function addSample() {
    const { onAddReviewedSample: add, profiles: available, busy: working } = inputs.current;
    if (!isCurrent(review) || working || !add || review.phase !== 'reviewed' || review.creation || !review.consented ||
        !review.profile || !includesProfile(available, review.profile)) return;
    const { profile, window } = review;
    const adding: Review = { ...review, phase: 'saving', notice: undefined };
    updateReview(adding);
    try {
      const added = await add(window, profile.id, true);
      if (isCurrent(adding)) {
        updateReview({ phase: 'idle', notice: { text: added ? `Sample added to ${profile.name}.`
          : `This sample is already in ${profile.name}’s profile.` } });
      }
    } catch {
      if (isCurrent(adding)) {
        updateReview({ ...review, notice: { text: `Could not add this excerpt to ${profile.name}. Try again.`, error: true } });
      }
    }
  }

  function startCreation() {
    if (!isCurrent(review) || inputs.current.busy || !inputs.current.onCreateAndAssign ||
        !canPreview || !excerpts.length || review.creation || review.phase === 'playing' || review.phase === 'saving') return;
    const creation = { revision: ++creationRevision.current, name: '' };
    updateReview(review.phase === 'reviewed'
      ? { phase: 'reviewed', window: review.window, consented: false, creation }
      : { phase: 'idle', creation });
  }

  function cancelCreation() {
    const selected = current.current;
    if (!active.current || inputs.current.busy || !review.creation ||
        selected.creation?.revision !== review.creation.revision || selected.phase === 'saving') return;
    updateReview({ phase: 'idle' });
    if (selected.phase === 'playing') selected.controller.abort();
  }

  function readParticipantName(revision: number) {
    const field = participantNameField.current;
    return field?.revision === revision ? field.getName() : undefined;
  }

  function changeName(revision: number) {
    const selected = current.current;
    if (!active.current || inputs.current.busy || selected.phase !== 'reviewed' ||
        selected.creation?.revision !== revision) return;
    // The event can arrive after the native field has changed again.
    const name = readParticipantName(revision);
    if (name === undefined || selected.creation.name === name) return;
    updateReview({ ...selected, creation: { revision, name }, consented: false, notice: undefined });
  }

  async function createAndAssign() {
    const { onCreateAndAssign: create, profiles: available, busy: working } = inputs.current;
    if (!isCurrent(review) || working || !create || review.phase !== 'reviewed' ||
        !review.creation || !review.consented) return;
    const { revision, name } = review.creation;
    const currentName = readParticipantName(revision);
    if (currentName !== name) {
      updateReview({ ...review, creation: { revision, name: currentName ?? name }, consented: false, notice: undefined });
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName || participantNameError(name, available)) return;
    const saving: Review = { ...review, phase: 'saving', notice: undefined };
    updateReview(saving);
    try {
      await create(review.window, trimmedName, true);
      if (isCurrent(saving)) updateReview({ phase: 'idle' });
    } catch {
      if (isCurrent(saving)) {
        updateReview({ ...review, notice: { text: `Could not create a profile and assign it to ${label}. Try again.`, error: true } });
      }
    }
  }

  const body = [typography.body, { color: palette.text }];
  const muted = [typography.body, { color: palette.muted }];
  const reviewed = review.phase === 'reviewed' || review.phase === 'saving' ? review : undefined;
  const target = reviewed?.profile;
  const creation = review.creation;
  const nameError = creation && participantNameError(creation.name, profiles);
  const trimmedName = creation?.name.trim();
  const validName = !!trimmedName && !nameError;
  const locked = !foreground || busy || review.phase === 'saving';
  const showTargetChoices = canAdd && profiles.length > 0;
  const confirmation = target
    ? `I confirm ${target.name} consented to adding this excerpt to their voice profile on ${localDevice} and that it contains only their voice.`
    : '';
  const createConfirmation = validName
    ? `I confirm this excerpt contains only ${trimmedName}’s voice and they consented to creating a voice profile on ${localDevice}.`
    : `Confirm the excerpt contains only this participant’s voice and they consented to creating a voice profile on ${localDevice}.`;
  const notice = review.phase === 'playing' ? undefined : review.notice;

  const reviewPanel = <View style={{ gap: spacing.xs, backgroundColor: palette.surface, borderRadius: spacing.sm, padding: spacing.md }}>
    <Text accessibilityRole="header" style={[typography.heading, { color: palette.text }]}>Review a meeting excerpt</Text>
    {canCreate && !creation ? <ActionButton title="Create new profile" variant="outlined"
      disabled={locked || !canPreview || !excerpts.length || review.phase === 'playing'} onPress={startCreation} /> : null}
    {!excerpts.length ? <Text style={muted}>No verified excerpts are available for {label}.</Text>
      : !canPreview ? <Text style={muted}>Excerpt playback is unavailable for {label}.</Text> : <>
        <Text style={muted}>{creation
          ? `Play one verified excerpt in full for ${label}. Then enter the participant’s name and confirm their consent.`
          : `These excerpts are for ${label}. Listen to an excerpt in full before using it for a voice profile.`}</Text>
        {excerpts.map(window => {
          const start = excerptTime(window.startMs);
          const end = excerptTime(window.endMs);
          const playing = review.phase === 'playing' && review.window === window;
          const action = playing ? 'Stop' : 'Play';
          return <View key={`${window.startMs}:${window.endMs}`} style={{
            flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.sm,
          }}>
            <View style={{ flexShrink: 1 }}>
              <Text style={[body, { fontVariant: ['tabular-nums'] }]}>{start} – {end}</Text>
              {reviewed?.window === window ? <Text accessibilityLiveRegion="polite" style={muted}>Played in full</Text> : null}
            </View>
            <ActionButton title={action} variant="outlined" fullWidth={false} disabled={locked && !playing}
              accessibilityLabel={`${action} excerpt for ${label}, ${start} to ${end}`}
              onPress={() => { void togglePreview(window); }} />
          </View>;
        })}
        {reviewed && creation ? <View style={{ gap: spacing.sm }}>
          <ParticipantNameInput key={creation.revision} revision={creation.revision} initialName={creation.name}
            editable={!locked} fieldRef={participantNameField} onChangeText={() => changeName(creation.revision)} />
          {nameError ? <Text selectable accessibilityLiveRegion="polite"
            style={[typography.body, { color: palette.danger }]}>{nameError}</Text> : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: spacing.sm }}>
            <Text style={[body, { flex: 1 }]}>{createConfirmation}</Text>
            <RecorderSwitch key={JSON.stringify([creation.revision, creation.name])}
              value={reviewed.consented} enabled={!locked && validName} label={createConfirmation}
              onCheckedChange={consented => {
                if (!isCurrent(reviewed) || inputs.current.busy || reviewed.phase !== 'reviewed' ||
                    !creation.name.trim() || participantNameError(creation.name, inputs.current.profiles)) return;
                updateReview({ ...reviewed, consented, notice: undefined });
              }} />
          </View>
          <Text style={muted}>{assignedProfileName
            ? `Creating this profile will replace ${assignedProfileName} with ${validName ? trimmedName : 'the new participant'} for ${label} in this meeting. The previous voice profile stays saved.`
            : `This labels all turns for ${label} in this meeting.`}</Text>
          <ActionButton title={`Create and assign to ${label}`} variant="primary"
            disabled={locked || !validName || !reviewed.consented} onPress={() => { void createAndAssign(); }} />
          {reviewed.phase === 'saving'
            ? <Text accessibilityLiveRegion="polite" style={muted}>Creating and assigning profile…</Text> : null}
        </View> : null}
        {reviewed && !canCreate && !showTargetChoices ? <Text style={muted}>{canAdd
          ? 'Register a voice profile in Settings before adding a sample.'
          : 'Adding samples from this meeting is unavailable.'}</Text> : null}
        {reviewed && !creation && showTargetChoices ? <>
          <View accessibilityRole="radiogroup" style={{ gap: spacing.xs }}>
            <Text style={body}>Choose an existing voice profile</Text>
            {profiles.map(profile => {
              const checked = target?.id === profile.id;
              return <Pressable key={profile.id} accessibilityRole="radio" accessibilityLabel={profile.name}
                accessibilityState={{ checked, disabled: locked }} disabled={locked}
                onPress={() => {
                  if (checked || !isCurrent(reviewed) || inputs.current.busy || reviewed.phase !== 'reviewed' ||
                      !includesProfile(inputs.current.profiles, profile)) return;
                  updateReview({ ...reviewed, profile, consented: false, notice: undefined });
                }}
                style={({ pressed }) => ({
                  flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 48,
                  padding: spacing.sm, borderRadius: spacing.xs,
                  backgroundColor: checked || pressed ? palette.background : palette.surface,
                })}>
                <Text style={[body, { flex: 1 }]}>{profile.name}</Text>
                <View importantForAccessibility="no-hide-descendants" pointerEvents="none">
                  <ChoiceMark selected={checked} enabled={!locked} />
                </View>
              </Pressable>;
            })}
          </View>
          {target ? <>
            <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: spacing.sm }}>
              <Text style={[body, { flex: 1 }]}>{confirmation}</Text>
              <RecorderSwitch key={target.id} value={reviewed.consented} enabled={!locked} label={confirmation}
                onCheckedChange={consented => {
                  if (!isCurrent(reviewed) || inputs.current.busy || reviewed.phase !== 'reviewed') return;
                  updateReview({ ...reviewed, consented, notice: undefined });
                }} />
            </View>
            <ActionButton title={`Add sample to ${target.name}`} variant="primary" disabled={locked || !reviewed.consented}
              onPress={() => { void addSample(); }} />
            {reviewed.phase === 'saving' ? <Text accessibilityLiveRegion="polite" style={muted}>Adding sample…</Text> : null}
          </> : null}
        </> : null}
      </>}
    {notice ? <Text selectable accessibilityLiveRegion="polite"
      style={[typography.body, { color: notice.error ? palette.danger : palette.text }]}>{notice.text}</Text> : null}
    {creation ? <ActionButton title="Cancel" variant="text" disabled={locked} onPress={cancelCreation} /> : null}
  </View>;

  return <>
    {reviewPanel}
    {!creation ? children : null}
  </>;
}

type ConsentDraft = { speakerId: string; profile: Profile; consented: boolean; turnIndex?: number };
type AssignmentStatus =
  | {
      kind: 'assigned';
      origin: 'turn' | 'match';
      turnIndex?: number;
      speakerId: string;
      profile: Profile;
      learned: boolean;
      learnedCount?: number;
      learningFailed?: boolean;
      replacedPrevious?: boolean;
      wasAlreadyAssigned: boolean;
      synced: boolean;
    }
  | {
      kind: 'removed' | 'undone';
      origin: 'turn' | 'match';
      turnIndex?: number;
      speakerId: string;
      profile?: Profile;
      withdrawnCount?: number;
      preservedAssignment?: boolean;
    };

function formatSampleCount(count: number) {
  return `${count} ${count === 1 ? 'sample' : 'samples'}`;
}

function hasWindowsForSpeaker(speakerId: string, windows: readonly VoiceWindow[] | undefined, excerptCount = 0) {
  if (windows !== undefined) return windows.some(window => window.speaker === speakerId);
  return excerptCount > 0;
}

export function DeviceSpeakerTurns({ turns, profiles, assignments, onAssign, onUndoSamples, onMatch, windows, renderTimestamp,
  onPreviewSample, onAddReviewedSample, onCreateAndAssign, savedEdit }: Props) {
  const { palette, spacing, typography } = useTheme();
  const [openTurn, setOpenTurn] = useState<{ index: number; speakerId: string }>();
  const currentOpenTurn = useRef<typeof openTurn>(undefined);
  const [matchOpen, setMatchOpen] = useState(false);
  const [showNumbered, setShowNumbered] = useState(false);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [matchResults, setMatchResults] = useState<ReadonlyMap<string, SpeakerMatch> | null>(null);
  const [expandedExcerpts, setExpandedExcerpts] = useState<Readonly<Record<string, boolean>>>({});
  const [matchPreview, setMatchPreview] = useState<{ speakerId: string; window: VoiceWindow; controller: AbortController } | null>(null);
  const [matchPreviewError, setMatchPreviewError] = useState<{ speakerId: string; text: string } | null>(null);
  const [manualConfirm, setManualConfirm] = useState<ConsentDraft | null>(null);
  const [matchConfirm, setMatchConfirm] = useState<ConsentDraft | null>(null);
  const manualConfirmRef = useRef<ConsentDraft | null>(null);
  const matchConfirmRef = useRef<ConsentDraft | null>(null);
  const [assignmentStatus, setAssignmentStatus] = useState<AssignmentStatus | null>(null);
  const [undoError, setUndoError] = useState('');
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [assignmentError, setAssignmentError] = useState('');
  const [matchError, setMatchError] = useState('');
  const [pending, setPending] = useState<'assign' | 'undo' | 'match' | 'add' | 'create' | null>(null);
  const working = useRef(false);
  const mounted = useRef(false);
  const active = useRef(false);
  const matchRevision = useRef(0);
  const currentMatchPreview = useRef(matchPreview);
  const stopTurnPreview = useRef<(() => void) | null>(null);
  const previewHandler = useRef(onPreviewSample);
  const assignmentsRef = useRef(assignments);

  const profilesById = new Map(profiles.map(profile => [profile.id, profile]));
  const speakerIds = new Set(turns.map(turn => turn.speakerId).filter(numberedSpeaker));
  const transcriptHasWindows = (windows?.length ?? 0) > 0;
  const matchAvailable = !!onMatch && speakerIds.size > 0;
  const hasSavedEdit = savedEdit != null;
  const matchIds = selectedIds.filter(id => profilesById.has(id));
  const matchSubset = JSON.stringify(matchIds);
  const busy = pending !== null;
  const previewLocked = !foreground || busy;
  const consentLocked = !foreground || busy;

  const updateManualConfirm = useCallback((next: ConsentDraft | null) => {
    manualConfirmRef.current = next;
    setManualConfirm(next);
  }, []);

  const updateMatchConfirm = useCallback((next: ConsentDraft | null) => {
    matchConfirmRef.current = next;
    setMatchConfirm(next);
  }, []);

  const stopMatchPreview = useCallback(() => {
    const previous = currentMatchPreview.current;
    if (!previous) return;
    currentMatchPreview.current = null;
    setMatchPreview(null);
    previous.controller.abort();
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    function updateAppState(state: string | null | undefined) {
      active.current = state === 'active';
      setForeground(active.current);
      if (!active.current) {
        stopMatchPreview();
        updateManualConfirm(null);
        updateMatchConfirm(null);
      }
    }
    updateAppState(AppState.currentState);
    const subscription = AppState.addEventListener('change', updateAppState);
    return () => {
      mounted.current = false;
      active.current = false;
      stopMatchPreview();
      subscription.remove();
    };
  }, [stopMatchPreview, updateManualConfirm, updateMatchConfirm]);

  useLayoutEffect(() => {
    // Host updates can change matching availability or the selected subset.
    matchRevision.current += 1;
    stopMatchPreview();
    setMatchResults(null);
    setMatchError('');
    setMatchPreviewError(null);
    updateMatchConfirm(null);
    setExpandedExcerpts({});
  }, [matchAvailable, matchSubset, stopMatchPreview, updateMatchConfirm]);

  useLayoutEffect(() => {
    previewHandler.current = onPreviewSample;
    stopMatchPreview();
    setMatchPreviewError(null);
  }, [turns, windows, onPreviewSample, stopMatchPreview]);

  useLayoutEffect(() => {
    updateManualConfirm(null);
    updateMatchConfirm(null);
    setAssignmentStatus(null);
    setUndoError('');
    setAssignmentError('');
  }, [turns, windows, updateManualConfirm, updateMatchConfirm]);

  useLayoutEffect(() => {
    if (manualConfirmRef.current && !includesProfile(profiles, manualConfirmRef.current.profile)) {
      updateManualConfirm(null);
    }
    if (matchConfirmRef.current && !includesProfile(profiles, matchConfirmRef.current.profile)) {
      updateMatchConfirm(null);
    }
    setAssignmentStatus(previous => {
      if (!previous) return null;
      if (previous.profile && !includesProfile(profiles, previous.profile)) return null;
      if (!previous.profile && profiles.length === 0) return null;
      return previous;
    });
  }, [profiles, updateManualConfirm, updateMatchConfirm]);

  useLayoutEffect(() => {
    assignmentsRef.current = assignments;
    setAssignmentStatus(previous => {
      if (!previous || previous.kind !== 'assigned') return previous;
      const matchesCurrent = assignments[previous.speakerId] === previous.profile.id;
      if (matchesCurrent) return previous.synced ? previous : { ...previous, synced: true };
      return previous.synced ? null : previous;
    });
  }, [assignments]);

  useLayoutEffect(() => {
    stopMatchPreview();
    setMatchPreviewError(null);
    if (matchConfirmRef.current && !matchResults?.has(matchConfirmRef.current.speakerId)) {
      updateMatchConfirm(null);
    }
    setExpandedExcerpts(previous => {
      if (!matchResults) return Object.keys(previous).length ? {} : previous;
      const next: Record<string, boolean> = {};
      for (const [speakerId, open] of Object.entries(previous)) {
        if (open && matchResults.has(speakerId)) next[speakerId] = true;
      }
      return Object.keys(next).length === Object.keys(previous).length ? previous : next;
    });
  }, [matchResults, stopMatchPreview, updateMatchConfirm]);

  useLayoutEffect(() => {
    if (!matchOpen) {
      stopMatchPreview();
      updateMatchConfirm(null);
    }
  }, [matchOpen, stopMatchPreview, updateMatchConfirm]);

  function changeOpenTurn(next: typeof openTurn) {
    stopMatchPreview();
    updateManualConfirm(null);
    currentOpenTurn.current = next;
    setOpenTurn(next);
  }

  function isCurrentConfirm(
    expected: ConsentDraft,
    ref: RefObject<ConsentDraft | null>,
    requireConsented = false,
  ) {
    if (!active.current || working.current) return false;
    const current = ref.current;
    if (!current || current.speakerId !== expected.speakerId ||
        current.profile.id !== expected.profile.id ||
        current.profile.name !== expected.profile.name ||
        current.turnIndex !== expected.turnIndex) {
      return false;
    }
    if (expected.turnIndex !== undefined &&
        (currentOpenTurn.current?.index !== expected.turnIndex ||
         currentOpenTurn.current?.speakerId !== expected.speakerId)) {
      return false;
    }
    return !requireConsented || current.consented;
  }

  function toggleExcerpts(speakerId: string) {
    stopTurnPreview.current?.();
    setMatchPreviewError(previous => previous?.speakerId === speakerId ? null : previous);
    if (expandedExcerpts[speakerId] && currentMatchPreview.current?.speakerId === speakerId) {
      stopMatchPreview();
    }
    setExpandedExcerpts(previous => ({ ...previous, [speakerId]: !previous[speakerId] }));
  }

  async function toggleMatchPreview(speakerId: string, window: VoiceWindow) {
    if (!mounted.current || !active.current) return;
    const current = currentMatchPreview.current;
    if (current && current.speakerId === speakerId && current.window === window) {
      stopMatchPreview();
      return;
    }
    const preview = previewHandler.current;
    if (!preview || working.current) return;
    stopTurnPreview.current?.();
    const controller = new AbortController();
    const next = { speakerId, window, controller };
    currentMatchPreview.current = next;
    setMatchPreview(next);
    setMatchPreviewError(null);
    if (current) current.controller.abort();
    try {
      await preview(window, controller.signal);
      if (mounted.current && active.current && currentMatchPreview.current === next && !controller.signal.aborted) {
        currentMatchPreview.current = null;
        setMatchPreview(null);
      }
    } catch {
      if (mounted.current && active.current && currentMatchPreview.current === next && !controller.signal.aborted) {
        currentMatchPreview.current = null;
        setMatchPreview(null);
        setMatchPreviewError({ speakerId, text: 'Could not play this excerpt. Try again.' });
      }
    }
  }

  async function createAndAssign(window: VoiceWindow, name: string, consent: boolean) {
    if (!onCreateAndAssign || !mounted.current || working.current || !consent ||
        !openTurn || currentOpenTurn.current !== openTurn || openTurn.speakerId !== window.speaker ||
        turns[openTurn.index]?.speakerId !== window.speaker || !windows?.includes(window)) {
      throw new Error('Profile creation is unavailable.');
    }
    stopMatchPreview();
    working.current = true;
    setPending('create');
    try {
      await onCreateAndAssign(window, name, consent);
      if (mounted.current) {
        matchRevision.current += 1;
        setMatchResults(null);
        setMatchError('');
        setAssignmentStatus(null);
        setUndoError('');
        if (currentOpenTurn.current === openTurn) changeOpenTurn(undefined);
      }
    } finally {
      working.current = false;
      if (mounted.current) setPending(null);
    }
  }

  async function addReviewedSample(window: VoiceWindow, profileId: string, consent: boolean) {
    if (!onAddReviewedSample || !mounted.current || working.current || !consent || !profilesById.has(profileId)) {
      throw new Error('Sample review is unavailable.');
    }
    stopMatchPreview();
    working.current = true;
    setPending('add');
    try {
      const added = await onAddReviewedSample(window, profileId, consent);
      if (added && mounted.current) {
        matchRevision.current += 1;
        setMatchResults(null);
        setMatchError('');
      }
      return added;
    } finally {
      working.current = false;
      if (mounted.current) setPending(null);
    }
  }

  async function assign(
    speakerId: string,
    profileId: string | null,
    learn = false,
    options?: { fromSuggestion?: boolean; turnIndex?: number },
  ) {
    const fromSuggestion = options?.fromSuggestion ?? false;
    const turnIndex = options?.turnIndex;
    const targetProfile = profileId === null ? undefined : profilesById.get(profileId);
    if (!mounted.current || !active.current || working.current || !speakerIds.has(speakerId) ||
        (profileId !== null && !targetProfile)) {
      return;
    }
    stopMatchPreview();
    stopTurnPreview.current?.();
    working.current = true;
    setPending('assign');
    const setError = fromSuggestion ? setMatchError : setAssignmentError;
    setError('');
    setUndoError('');
    const previousProfileId = assignmentsRef.current[speakerId];
    const previousProfile = previousProfileId !== undefined ? profilesById.get(previousProfileId) : undefined;
    const wasAlreadyAssigned = profileId !== null && previousProfileId === profileId;
    const replacedPrevious = previousProfileId !== undefined && previousProfileId !== profileId;
    try {
      const result = profileId === null
        ? await onAssign(speakerId, null)
        : await onAssign(speakerId, profileId, learn);
      if (!mounted.current) return;
      const learningFailed = profileId !== null && result === 'learning_failed';
      const count = typeof result === 'number' && Number.isFinite(result)
        ? Math.max(0, Math.floor(result))
        : undefined;
      if (!fromSuggestion) changeOpenTurn(undefined);
      updateManualConfirm(null);
      updateMatchConfirm(null);
      const shouldInvalidateMatch =
        profileId === null ||
        learningFailed ||
        (learn && (count === undefined || count > 0)) ||
        replacedPrevious;
      if (shouldInvalidateMatch) {
        matchRevision.current += 1;
        setMatchResults(null);
        setMatchError('');
      } else {
        setMatchResults(previous => {
          const existing = previous?.get(speakerId);
          if (!existing || (existing.kind !== 'suggested' && existing.kind !== 'possible')) return previous;
          const remaining = new Map(previous);
          remaining.delete(speakerId);
          return remaining.size ? remaining : null;
        });
      }
      if (profileId === null) {
        setAssignmentStatus({
          kind: 'removed',
          origin: fromSuggestion ? 'match' : 'turn',
          turnIndex,
          speakerId,
          profile: previousProfile,
          withdrawnCount: count,
        });
      } else {
        setAssignmentStatus({
          kind: 'assigned',
          origin: fromSuggestion ? 'match' : 'turn',
          turnIndex,
          speakerId,
          profile: targetProfile!,
          learned: learn && !learningFailed,
          learnedCount: learn && !learningFailed ? count : 0,
          learningFailed,
          replacedPrevious,
          wasAlreadyAssigned,
          synced: assignmentsRef.current[speakerId] === profileId,
        });
      }
    } catch {
      if (mounted.current) {
        setError(profileId === null
          ? 'Could not remove the assignment. Try again.' : 'Could not assign this profile. Try again.');
      }
    } finally {
      working.current = false;
      if (mounted.current) setPending(null);
    }
  }

  function canUndoStatus(status: AssignmentStatus | null): status is Extract<AssignmentStatus, { kind: 'assigned' }> {
    if (!status || status.kind !== 'assigned') return false;
    if (!status.wasAlreadyAssigned) return true;
    return !!onUndoSamples && !status.learningFailed && status.learned &&
      status.learnedCount !== undefined && status.learnedCount > 0;
  }

  async function undoAssignment() {
    const status = assignmentStatus;
    if (!mounted.current || !active.current || !canUndoStatus(status) || working.current ||
        !speakerIds.has(status.speakerId)) {
      return;
    }
    stopMatchPreview();
    stopTurnPreview.current?.();
    working.current = true;
    setPending('undo');
    setUndoError('');
    try {
      if (status.wasAlreadyAssigned) {
        const withdrawn = await onUndoSamples!(status.speakerId, status.profile.id);
        if (!mounted.current) return;
        matchRevision.current += 1;
        setMatchResults(null);
        setMatchError('');
        const withdrawnCount = typeof withdrawn === 'number' && Number.isFinite(withdrawn)
          ? Math.max(0, Math.floor(withdrawn))
          : status.learnedCount;
        setAssignmentStatus({
          kind: 'undone',
          origin: status.origin,
          turnIndex: status.turnIndex,
          speakerId: status.speakerId,
          profile: status.profile,
          withdrawnCount,
          preservedAssignment: true,
        });
      } else {
        const result = await onAssign(status.speakerId, null);
        if (!mounted.current) return;
        matchRevision.current += 1;
        setMatchResults(null);
        setMatchError('');
        const withdrawnCount = typeof result === 'number' && Number.isFinite(result)
          ? Math.max(0, Math.floor(result))
          : status.learned && !status.learningFailed
            ? status.learnedCount
            : 0;
        setAssignmentStatus({
          kind: 'undone',
          origin: status.origin,
          turnIndex: status.turnIndex,
          speakerId: status.speakerId,
          profile: status.profile,
          withdrawnCount,
        });
      }
    } catch {
      if (mounted.current) {
        setUndoError(status.wasAlreadyAssigned
          ? 'Could not undo the learned samples. Try again.'
          : 'Could not undo the assignment. Try again.');
      }
    } finally {
      working.current = false;
      if (mounted.current) setPending(null);
    }
  }

  function selectForMatch(id: string, checked: boolean) {
    if (working.current) return;
    stopMatchPreview();
    setSelectedIds(previous => checked ? [...new Set([...previous, id])] : previous.filter(value => value !== id));
  }

  async function match() {
    if (!onMatch || working.current || !matchIds.length || !speakerIds.size) return;
    stopMatchPreview();
    stopTurnPreview.current?.();
    working.current = true;
    setPending('match');
    setMatchResults(null);
    setMatchError('');
    updateMatchConfirm(null);
    const revision = matchRevision.current;
    try {
      const requested = new Set(matchIds);
      const results = await onMatch(matchIds);
      if (!mounted.current || revision !== matchRevision.current) return;
      setMatchResults(new Map(Object.entries(results).filter(([speakerId, result]) => (
        speakerIds.has(speakerId) && isValidSpeakerMatch(result, requested)
      ))));
    } catch {
      if (mounted.current && revision === matchRevision.current) {
        setMatchError('Could not match speakers. Your selections are still here.');
      }
    } finally {
      working.current = false;
      if (mounted.current) setPending(null);
    }
  }

  const body = [typography.body, { color: palette.text }];
  const muted = [typography.body, { color: palette.muted }];
  const caption = [typography.caption, { color: palette.muted }];
  const heading = [typography.heading, { color: palette.text }];
  const error = [typography.body, { color: palette.danger }];
  const showingTurns = !hasSavedEdit || showNumbered;
  const statusLocation = !assignmentStatus
    ? null
    : assignmentStatus.origin === 'match' && matchOpen
      ? 'match'
      : assignmentStatus.origin === 'turn' && showingTurns &&
          assignmentStatus.turnIndex !== undefined &&
          turns[assignmentStatus.turnIndex]?.speakerId === assignmentStatus.speakerId
        ? 'turn'
        : 'top';

  function renderConsentCard({
    draft,
    draftRef,
    updateDraft,
    alreadyAssigned,
    surfaceBackground,
    fromSuggestion,
  }: {
    draft: ConsentDraft;
    draftRef: RefObject<ConsentDraft | null>;
    updateDraft: (next: ConsentDraft | null) => void;
    alreadyAssigned: boolean;
    surfaceBackground: string;
    fromSuggestion?: boolean;
  }) {
    const { speakerId, profile, consented, turnIndex } = draft;
    const label = speakerLabel(speakerId);
    const consentLabel = `I confirm ${profile.name} consents to saving meeting learning on ${localDevice} for future confirmed assignments.`;
    const assignOptions = fromSuggestion ? { fromSuggestion: true } : { turnIndex };
    return <View style={{
      gap: spacing.sm, backgroundColor: surfaceBackground, borderRadius: spacing.sm,
      padding: spacing.md, borderWidth: 1, borderColor: palette.controlBorder,
    }}>
      <Text style={muted}>{alreadyAssigned
        ? `Optional: learn up to 2 verified clean samples for ${profile.name} from this meeting on ${localDevice}. This choice is saved for future confirmed assignments on ${localDevice}, and label-only remains available. Earlier enrollment consent does not cover meeting learning.`
        : `Optional: learn up to 2 verified clean samples for ${profile.name} from this meeting on ${localDevice}, or label this speaker without learning. This choice is saved for future confirmed assignments on ${localDevice}, and label-only remains available. Earlier enrollment consent does not cover meeting learning.`}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: spacing.sm }}>
        <Text style={[body, { flex: 1 }]}>{consentLabel}</Text>
        <RecorderSwitch key={`${speakerId}:${profile.id}:${turnIndex ?? 'match'}`} value={consented}
          enabled={!consentLocked} label={consentLabel} onCheckedChange={next => {
            if (!isCurrentConfirm(draft, draftRef)) return;
            updateDraft({ ...draftRef.current!, consented: next });
          }} />
      </View>
      <ActionButton
        title={alreadyAssigned ? 'Learn samples' : 'Assign & learn'}
        variant="primary"
        disabled={consentLocked || !consented}
        accessibilityLabel={alreadyAssigned
          ? `Learn up to 2 samples for ${profile.name} from ${label}`
          : `Assign ${profile.name} to ${label} and learn up to 2 samples`}
        onPress={() => {
          if (!isCurrentConfirm(draft, draftRef, true)) return;
          void assign(speakerId, profile.id, true, assignOptions);
        }}
      />
      {!alreadyAssigned ? <ActionButton
        title="Label only"
        variant="outlined"
        disabled={consentLocked}
        accessibilityLabel={`Label ${label} as ${profile.name} without learning`}
        onPress={() => {
          if (!isCurrentConfirm(draft, draftRef)) return;
          void assign(speakerId, profile.id, false, assignOptions);
        }}
      /> : null}
      <ActionButton title="Cancel" variant="text" disabled={busy} onPress={() => {
        if (!isCurrentConfirm(draft, draftRef)) return;
        updateDraft(null);
      }} />
    </View>;
  }

  const statusBanner = (() => {
    if (!assignmentStatus) return null;
    const label = speakerLabel(assignmentStatus.speakerId);
    const showUndo = canUndoStatus(assignmentStatus);
    let summary: string;
    let undoDescription: string | undefined;
    let undoA11yLabel: string | undefined;
    if (assignmentStatus.kind === 'assigned') {
      const name = assignmentStatus.profile.name;
      if (assignmentStatus.learningFailed) {
        summary = assignmentStatus.wasAlreadyAssigned
          ? 'Name saved; samples could not be updated.'
          : `${name} assigned to ${label}. Name saved; samples could not be updated.`;
      } else if (assignmentStatus.learned) {
        if (assignmentStatus.learnedCount !== undefined && assignmentStatus.learnedCount > 0) {
          summary = assignmentStatus.wasAlreadyAssigned
            ? `Learned ${formatSampleCount(assignmentStatus.learnedCount)} for ${name} from ${label} on ${localDevice}.`
            : `${name} assigned to ${label}. Learned ${formatSampleCount(assignmentStatus.learnedCount)} on ${localDevice}.`;
        } else if (assignmentStatus.learnedCount === 0) {
          summary = assignmentStatus.wasAlreadyAssigned
            ? `No new samples added for ${name} from ${label} (0 samples added).`
            : `${name} assigned to ${label}. 0 new samples added.`;
        } else {
          summary = assignmentStatus.wasAlreadyAssigned
            ? `Saved learning opt-in for ${name} from ${label} on ${localDevice}.`
            : `${name} assigned to ${label} with voice learning on ${localDevice}.`;
        }
      } else {
        summary = `${name} assigned to ${label} (label only).`;
      }
      if (assignmentStatus.replacedPrevious) {
        summary += ' Any samples from the previous assignment were withdrawn.';
      }
      if (showUndo) {
        if (assignmentStatus.wasAlreadyAssigned) {
          const addedText = formatSampleCount(assignmentStatus.learnedCount!);
          undoDescription = `Undo removes the ${addedText} added from ${label}. ${name} stays assigned and earlier samples stay saved.`;
          undoA11yLabel = `Undo ${addedText} learned for ${name} from ${label}`;
        } else {
          const hasLearnedSamples = assignmentStatus.learned &&
            (assignmentStatus.learnedCount === undefined || assignmentStatus.learnedCount > 0);
          undoDescription = hasLearnedSamples
            ? `Undo removes ${name} from ${label} and removes ${assignmentStatus.learnedCount !== undefined ? `the ${formatSampleCount(assignmentStatus.learnedCount)}` : 'any samples'} added by this correction.`
            : `Undo removes ${name} from ${label}.`;
          undoA11yLabel = hasLearnedSamples
            ? `Undo assignment of ${name} to ${label} and remove ${assignmentStatus.learnedCount !== undefined ? formatSampleCount(assignmentStatus.learnedCount) : 'learned samples'}`
            : `Undo assignment of ${name} to ${label}`;
        }
      }
    } else if (assignmentStatus.kind === 'removed') {
      summary = assignmentStatus.profile
        ? `Removed ${assignmentStatus.profile.name} from ${label}. Any samples from this assignment were withdrawn.`
        : `Removed assignment for ${label}.`;
    } else {
      const name = assignmentStatus.profile?.name ?? 'assignment';
      if (assignmentStatus.preservedAssignment) {
        summary = assignmentStatus.withdrawnCount !== undefined && assignmentStatus.withdrawnCount > 0
          ? `Removed ${formatSampleCount(assignmentStatus.withdrawnCount)} added for ${name} from ${label}. ${name} stays assigned and earlier samples stay saved.`
          : `No new samples were withdrawn for ${name} from ${label}. ${name} stays assigned.`;
      } else {
        summary = assignmentStatus.withdrawnCount !== undefined && assignmentStatus.withdrawnCount > 0
          ? `Undid ${name} for ${label}. Assignment removed and ${formatSampleCount(assignmentStatus.withdrawnCount)} withdrawn.`
          : `Undid ${name} for ${label}. Assignment removed.`;
      }
    }
    return <View style={{
      gap: spacing.xs, backgroundColor: palette.surface, borderRadius: spacing.sm, padding: spacing.md,
    }}>
      <Text selectable accessibilityLiveRegion="polite" style={[body, { fontVariant: ['tabular-nums'] }]}>
        {summary}
      </Text>
      {undoDescription ? <Text style={muted}>{undoDescription}</Text> : null}
      {showUndo ? <ActionButton
        title="Undo"
        variant="outlined"
        disabled={busy}
        accessibilityLabel={undoA11yLabel}
        onPress={() => { void undoAssignment(); }}
      /> : null}
      {pending === 'undo' ? <Text accessibilityLiveRegion="polite" style={muted}>
        {assignmentStatus.kind === 'assigned' && assignmentStatus.wasAlreadyAssigned
          ? 'Undoing learned samples…'
          : 'Undoing assignment…'}
      </Text> : null}
      {undoError ? <Text selectable accessibilityLiveRegion="polite" style={error}>{undoError}</Text> : null}
    </View>;
  })();

  const displayedResults = Array.from(speakerIds).flatMap(speakerId => {
    const result = matchResults?.get(speakerId);
    if (result === undefined) return [];
    const status = matchStatusLabel(result.kind);
    const profile = !status && result.profileId !== undefined && matchIds.includes(result.profileId)
      ? profilesById.get(result.profileId)
      : undefined;
    if (!status && !profile) return [];
    const resultLabel = status ?? (result.kind === 'possible' ? `Possible: ${profile!.name}` : profile!.name);
    const guidance = result.kind === 'possible' ? 'Listen before confirming.' : undefined;
    const excerpts = result.excerpts.flatMap(excerpt => {
      if (!excerpt?.window || excerpt.window.speaker !== speakerId) return [];
      const outcome = excerptOutcome(excerpt.outcome, matchIds, profilesById);
      const scores = excerpt.scores?.flatMap(([id, score]) => {
        const profile = profilesById.get(id);
        return profile && matchIds.includes(id) ? [profile.name + ' ' + formatSimilarity(score)] : [];
      });
      return outcome ? [{ window: excerpt.window, outcome, scores }] : [];
    });
    return [{ speakerId, kind: result.kind, resultLabel, guidance, profile, excerpts }];
  });

  return <View style={{ gap: spacing.lg }}>
    {matchAvailable ? <View style={{ gap: spacing.sm }}>
      <ActionButton title="Match speakers" variant="outlined" onPress={() => {
        stopTurnPreview.current?.();
        if (matchOpen) {
          stopMatchPreview();
          updateMatchConfirm(null);
        }
        setMatchOpen(open => !open);
      }} />
      {matchOpen ? <View style={{ gap: spacing.md }}>
        {profiles.length ? <>
          <Text style={muted}>Choose saved voice profiles to match on {localDevice}. Suggestions require confirmation.</Text>
          {profiles.map(profile => <View key={profile.id}
            style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: spacing.md }}>
            <Text style={[body, { flex: 1 }]}>{profile.name}</Text>
            <RecorderSwitch value={matchIds.includes(profile.id)} enabled={!busy}
              label={`Include ${profile.name} in speaker match`}
              onCheckedChange={checked => selectForMatch(profile.id, checked)} />
          </View>)}
          <ActionButton title="Match selected speakers" variant="tonal"
            disabled={busy || !matchIds.length} onPress={() => { void match(); }} />
          {pending === 'match' ? <Text accessibilityLiveRegion="polite" style={muted}>Matching…</Text> : null}
          {pending === 'assign' ? <Text accessibilityLiveRegion="polite" style={muted}>Saving assignment…</Text> : null}
        </> : <Text style={muted}>Register a voice profile in Settings to match speakers.</Text>}
        {matchError ? <Text selectable accessibilityLiveRegion="polite" style={error}>{matchError}</Text> : null}
        {statusLocation === 'match' ? statusBanner : null}
        {matchResults ? <View style={{ gap: spacing.md }}>
          <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={heading}>Match results</Text>
          {displayedResults.length === 0 ? <Text style={muted}>No suggestions for the selected profiles.</Text> : null}
          {displayedResults.map(({ speakerId, kind, resultLabel, guidance, profile, excerpts }) => {
            const label = speakerLabel(speakerId);
            const current = profilesById.get(assignments[speakerId]);
            const alreadyAssigned = profile !== undefined && current?.id === profile.id;
            const assignmentLabel = alreadyAssigned ? 'Already assigned' : current ? `Current profile is ${current.name}` : undefined;
            const spokenResult = kind === 'suggested'
              ? `Suggested profile ${resultLabel}`
              : [resultLabel, guidance].filter(Boolean).join('. ');
            const excerptsOpen = !!expandedExcerpts[speakerId];
            const previewError = matchPreviewError?.speakerId === speakerId ? matchPreviewError.text : undefined;
            const speakerHasWindows = hasWindowsForSpeaker(speakerId, windows, excerpts.length);
            const confirming = profile !== undefined && matchConfirm?.speakerId === speakerId &&
              matchConfirm.profile.id === profile.id && matchConfirm.turnIndex === undefined ? matchConfirm : null;
            return <View key={speakerId} style={{ gap: spacing.xs }}>
              <View accessible accessibilityLabel={[label, spokenResult, assignmentLabel].filter(Boolean).join('. ')}
                style={{ gap: spacing.xs }}>
                <Text style={caption}>{label}</Text>
                <Text style={body}>{resultLabel}</Text>
                {guidance ? <Text style={muted}>{guidance}</Text> : null}
                {assignmentLabel ? <Text style={muted}>{assignmentLabel}</Text> : null}
              </View>
              {excerpts.length > 0 ? <View style={{ gap: spacing.xs }}>
                <Pressable accessibilityRole="button"
                  accessibilityLabel={`Review excerpts for ${label}`}
                  accessibilityState={{ expanded: excerptsOpen, disabled: busy }}
                  disabled={busy}
                  onPress={() => toggleExcerpts(speakerId)}
                  style={({ pressed }) => ({
                    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
                    gap: spacing.xs, minHeight: 48, paddingHorizontal: spacing.sm, paddingVertical: spacing.xs,
                    borderRadius: spacing.xs, borderWidth: 1, borderColor: palette.controlBorder,
                    backgroundColor: excerptsOpen || pressed ? palette.surface : palette.background,
                  })}>
                  <Text style={[typography.body, { color: palette.accent, fontWeight: '600', flexShrink: 1 }]}>
                    Review excerpts
                  </Text>
                  <Text style={caption}>{excerptsOpen ? 'Hide' : `${excerpts.length}`}</Text>
                </Pressable>
                {excerptsOpen ? <View style={{
                  gap: spacing.sm, backgroundColor: palette.surface, borderRadius: spacing.sm, padding: spacing.md,
                }}>
                  {!onPreviewSample ? <Text style={muted}>Excerpt playback is unavailable for {label}.</Text> : null}
                  {excerpts.map(({ window, outcome, scores }, excerptIndex) => {
                    const start = excerptTime(window.startMs);
                    const end = excerptTime(window.endMs);
                    const playing = matchPreview?.speakerId === speakerId && matchPreview.window === window;
                    const action = playing ? 'Stop' : 'Play';
                    return <View key={`${window.startMs}:${window.endMs}:${excerptIndex}`} style={{
                      flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
                      justifyContent: 'space-between', columnGap: spacing.sm, rowGap: spacing.xs,
                    }}>
                      <View style={{ flexShrink: 1, gap: spacing.xs }}>
                        <Text style={[body, { fontVariant: ['tabular-nums'] }]}>{start} – {end}</Text>
                        <Text style={outcome.matched ? body : muted}>{outcome.label}</Text>
                        {!!scores?.length && <Text style={muted}>{scores.join(' · ')} (threshold {matchPolicy.minimumCosine})</Text>}
                      </View>
                      {onPreviewSample ? <ActionButton title={action} variant="outlined" fullWidth={false}
                        disabled={previewLocked && !playing}
                        accessibilityLabel={`${action} excerpt for ${label}, ${start} to ${end}`}
                        onPress={() => { void toggleMatchPreview(speakerId, window); }} /> : null}
                    </View>;
                  })}
                  {previewError ? <Text selectable accessibilityLiveRegion="polite" style={error}>{previewError}</Text> : null}
                </View> : null}
              </View> : null}
              {profile && !alreadyAssigned ? (!speakerHasWindows ? (
                <ActionButton title="Use this profile" variant="tonal"
                  accessibilityLabel={`Assign ${profile.name} to ${label}`} disabled={busy}
                  onPress={() => { void assign(speakerId, profile.id, false, { fromSuggestion: true }); }} />
              ) : profile.learningConsent ? (
                <View style={{ gap: spacing.xs }}>
                  <ActionButton title="Use profile & learn" variant="tonal"
                    accessibilityLabel={`Assign ${profile.name} to ${label} and learn up to 2 samples`}
                    disabled={busy}
                    onPress={() => { void assign(speakerId, profile.id, true, { fromSuggestion: true }); }} />
                  <ActionButton title="Label only" variant="outlined"
                    accessibilityLabel={`Label ${label} as ${profile.name} without learning`}
                    disabled={busy}
                    onPress={() => { void assign(speakerId, profile.id, false, { fromSuggestion: true }); }} />
                  <Text style={caption}>Learns up to 2 verified samples on {localDevice}.</Text>
                </View>
              ) : confirming ? renderConsentCard({
                draft: confirming,
                draftRef: matchConfirmRef,
                updateDraft: updateMatchConfirm,
                alreadyAssigned: false,
                surfaceBackground: palette.surface,
                fromSuggestion: true,
              }) : (
                <View style={{ gap: spacing.xs }}>
                  <ActionButton title="Use this profile" variant="tonal"
                    accessibilityLabel={`Assign ${profile.name} to ${label}`} disabled={busy}
                    onPress={() => {
                      if (working.current || !active.current) return;
                      setMatchError('');
                      updateMatchConfirm({ speakerId, profile, consented: false });
                    }} />
                  <ActionButton title="Label only" variant="outlined"
                    accessibilityLabel={`Label ${label} as ${profile.name} without learning`}
                    disabled={busy}
                    onPress={() => { void assign(speakerId, profile.id, false, { fromSuggestion: true }); }} />
                </View>
              )) : null}
              {profile && alreadyAssigned && speakerHasWindows ? (profile.learningConsent ? (
                <ActionButton title="Learn from this meeting" variant="outlined"
                  accessibilityLabel={`Learn up to 2 samples for ${profile.name} from ${label}`}
                  disabled={busy}
                  onPress={() => { void assign(speakerId, profile.id, true, { fromSuggestion: true }); }} />
              ) : confirming ? renderConsentCard({
                draft: confirming,
                draftRef: matchConfirmRef,
                updateDraft: updateMatchConfirm,
                alreadyAssigned: true,
                surfaceBackground: palette.surface,
                fromSuggestion: true,
              }) : (
                <ActionButton title="Learn from this meeting" variant="outlined"
                  accessibilityLabel={`Opt in to learn samples for ${profile.name} from ${label}`}
                  disabled={busy}
                  onPress={() => {
                    if (working.current || !active.current) return;
                    setMatchError('');
                    updateMatchConfirm({ speakerId, profile, consented: false });
                  }} />
              )) : null}
            </View>;
          })}
        </View> : null}
      </View> : null}
    </View> : !onMatch ? <DeviceMatchNotice
      message={windows?.length && onPreviewSample
        ? `Automatic matching is unavailable for this transcript. ${selectVerb} a numbered speaker to review an excerpt or assign a voice profile manually.`
        : `Verified audio ranges are unavailable for this transcript. ${selectVerb} a numbered speaker to assign a voice profile manually. For automatic matching, start a new Pro transcription with Identify speakers on.`}
    /> : null}
    {statusLocation === 'top' ? statusBanner : null}
    {hasSavedEdit ? <ActionButton title={showNumbered ? 'Show saved edit' : 'Show numbered speakers'} variant="text"
      disabled={busy} onPress={() => {
        if (working.current) return;
        stopMatchPreview();
        stopTurnPreview.current?.();
        if (showNumbered) changeOpenTurn(undefined);
        setShowNumbered(!showNumbered);
      }} /> : null}
    {hasSavedEdit && !showNumbered ? savedEdit : <View style={{ gap: spacing.lg }}>
      {!turns.length ? <Text style={muted}>This transcript is empty.</Text> : null}
      {turns.map(({ timestamp, endTimestamp, text, speakerId }, index) => {
        const time = timestamp && endTimestamp ? `${timestamp} – ${endTimestamp}` : timestamp || endTimestamp;
        const speaker = numberedSpeaker(speakerId) ? speakerId : undefined;
        const label = speaker ? speakerLabel(speaker) : 'Unknown speaker';
        const assignedId = speaker ? assignments[speaker] : undefined;
        const profile = assignedId === undefined ? undefined : profilesById.get(assignedId);
        const expanded = !!speaker && openTurn?.index === index && openTurn.speakerId === speaker;
        const reviewFirst = expanded && !!onCreateAndAssign;
        const speakerHasWindows = speaker ? hasWindowsForSpeaker(speaker, windows) : false;
        const transcript = text ? <Text selectable style={body}>{text}</Text> : null;
        return <View key={index} style={{ gap: spacing.xs }}>
          {timestamp && renderTimestamp ? renderTimestamp(timestamp, endTimestamp)
            : time ? <Text style={[caption, { fontVariant: ['tabular-nums'] }]}>{time}</Text> : null}
          {speaker ? <Pressable accessibilityRole="button"
            accessibilityLabel={profile ? `${profile.name}, ${label}` : label}
            accessibilityHint={onCreateAndAssign
              ? 'Review meeting excerpts, create a profile, or choose a saved voice profile'
              : 'Review meeting excerpts or choose a saved voice profile'}
            accessibilityState={{ expanded, disabled: busy }} disabled={busy}
            onPress={() => {
              if (working.current) return;
              setAssignmentError('');
              changeOpenTurn(expanded ? undefined : { index, speakerId: speaker });
            }}
            style={({ pressed }) => ({
              alignSelf: 'flex-start', maxWidth: '100%', minHeight: 48, minWidth: 48,
              justifyContent: 'center', paddingVertical: spacing.xs, borderRadius: spacing.xs,
              backgroundColor: expanded || pressed ? palette.surface : palette.background,
            })}>
            <Text style={[typography.body, { color: palette.accent, fontWeight: '600', textDecorationLine: 'underline' }]}>
              {profile?.name ?? label}
            </Text>
            {profile ? <Text style={caption}>{label}</Text> : null}
          </Pressable> : !/^\s*Unknown speaker\s*:/i.test(text) ? <Text style={caption}>{label}</Text> : null}
          {statusLocation === 'turn' && assignmentStatus?.turnIndex === index ? statusBanner : null}
          {!reviewFirst ? transcript : null}
          {expanded ? <View style={{ gap: spacing.sm }}>
            <SpeakerSampleReview speaker={speaker} assignedProfileName={profile?.name}
              turns={turns} windows={windows} profiles={profiles} busy={busy}
              onPreviewSample={onPreviewSample} onAddReviewedSample={onAddReviewedSample ? addReviewedSample : undefined}
              onCreateAndAssign={onCreateAndAssign ? createAndAssign : undefined}
              onStartPreview={stopMatchPreview} stopPreviewRef={stopTurnPreview}>
              <View style={{
                gap: spacing.xs, backgroundColor: palette.surface, borderRadius: spacing.sm, padding: spacing.md,
              }}>
                <Text accessibilityRole="header" style={body}>Choose a profile for {label}</Text>
                {!speakerHasWindows ? <Text style={muted}>
                  {transcriptHasWindows
                    ? `Label only is available. ${label} has no verified audio range for learning.`
                    : `Label only is available. ${label} has no verified audio range for learning. Transcribe again with Identify speakers creates a new copy. Existing assignments stay on the original transcript.`}
                </Text> : null}
                {profiles.length === 0 ? <Text style={muted}>{onCreateAndAssign && onPreviewSample &&
                  windows?.some(window => window.speaker === speaker)
                  ? 'No saved voice profiles.' : 'Register a voice profile in Settings to assign a name.'}</Text> : null}
                {profiles.map(choice => {
                  const selected = choice.id === assignedId;
                  if (!speakerHasWindows) {
                    return <Pressable key={choice.id} accessibilityRole="button"
                      accessibilityLabel={selected ? `${choice.name}, current profile` : `Assign ${choice.name}`}
                      accessibilityState={{ selected, disabled: busy || selected }} disabled={busy || selected}
                      onPress={() => { void assign(speaker, choice.id, false, { turnIndex: index }); }}
                      style={({ pressed }) => ({
                        justifyContent: 'center', minHeight: 48, padding: spacing.sm, borderRadius: spacing.xs,
                        backgroundColor: selected || pressed ? palette.background : palette.surface,
                      })}>
                      <Text style={body}>{choice.name}</Text>
                      {selected ? <Text style={caption}>Current profile</Text> : null}
                    </Pressable>;
                  }
                  if (choice.learningConsent) {
                    return <View key={choice.id} style={{
                      gap: spacing.xs, backgroundColor: palette.background, borderRadius: spacing.sm,
                      padding: spacing.sm, borderWidth: 1, borderColor: palette.controlBorder,
                    }}>
                      <Text style={body}>{choice.name}</Text>
                      <Text style={caption}>{selected
                        ? `Current profile · Learns up to 2 verified samples on ${localDevice}`
                        : `Learns up to 2 verified samples on ${localDevice}`}</Text>
                      <ActionButton
                        title={selected ? 'Learn from this meeting' : 'Assign & learn'}
                        variant="tonal"
                        disabled={busy}
                        accessibilityLabel={selected
                          ? `Learn up to 2 samples for ${choice.name} from ${label}`
                          : `Assign ${choice.name} to ${label} and learn up to 2 samples`}
                        onPress={() => { void assign(speaker, choice.id, true, { turnIndex: index }); }}
                      />
                      {!selected ? <ActionButton
                        title="Label only"
                        variant="outlined"
                        disabled={busy}
                        accessibilityLabel={`Label ${label} as ${choice.name} without learning`}
                        onPress={() => { void assign(speaker, choice.id, false, { turnIndex: index }); }}
                      /> : null}
                    </View>;
                  }
                  const confirming = manualConfirm?.speakerId === speaker &&
                    manualConfirm.profile.id === choice.id && manualConfirm.turnIndex === index ? manualConfirm : null;
                  return <View key={choice.id} style={{ gap: spacing.xs }}>
                    <Pressable accessibilityRole="button"
                      accessibilityLabel={selected
                        ? `${choice.name}, current profile. Opt in to voice learning`
                        : `Choose ${choice.name} for ${label}`}
                      accessibilityState={{ selected, expanded: !!confirming, disabled: busy }}
                      disabled={busy}
                      onPress={() => {
                        if (working.current || !active.current) return;
                        setAssignmentError('');
                        updateManualConfirm(confirming ? null : { speakerId: speaker, profile: choice, consented: false, turnIndex: index });
                      }}
                      style={({ pressed }) => ({
                        justifyContent: 'center', minHeight: 48, padding: spacing.sm, borderRadius: spacing.xs,
                        backgroundColor: selected || confirming || pressed ? palette.background : palette.surface,
                      })}>
                      <Text style={body}>{choice.name}</Text>
                      {selected ? <Text style={caption}>Current profile · {selectVerb} to opt in to learning</Text> : null}
                    </Pressable>
                    {confirming ? renderConsentCard({
                      draft: confirming,
                      draftRef: manualConfirmRef,
                      updateDraft: updateManualConfirm,
                      alreadyAssigned: selected,
                      surfaceBackground: palette.background,
                    }) : null}
                  </View>;
                })}
                {assignedId !== undefined ? <ActionButton title="Remove assignment" variant="text" disabled={busy}
                  onPress={() => { void assign(speaker, null, false, { turnIndex: index }); }} /> : null}
                {pending === 'assign' ? <Text accessibilityLiveRegion="polite" style={muted}>Saving assignment…</Text> : null}
                {assignmentError ? <Text selectable accessibilityLiveRegion="polite" style={error}>{assignmentError}</Text> : null}
              </View>
            </SpeakerSampleReview>
          </View> : null}
          {reviewFirst ? transcript : null}
        </View>;
      })}
    </View>}
  </View>;
}
