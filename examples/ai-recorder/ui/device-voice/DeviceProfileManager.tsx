import { Host, TextInput, useNativeState } from '@expo/ui';
import { RadioButton } from '@expo/ui/jetpack-compose';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useEnrollmentMedia } from '../../enrollmentMedia.android';
import { RecorderSwitch } from '../../RecorderSwitch';
import { ActionButton } from '../ActionButton';
import { DetailShell } from '../DetailShell';
import { useTheme } from '../theme';

type Profile = { id: string; name: string };
type Clip = { uri: string; label: string };
type Selection = { uri: string; recordedClip?: Clip; profileId?: string; consented: boolean };

type Props = {
  visible: boolean;
  clips: readonly Clip[];
  onList: () => Promise<readonly Profile[]>;
  onEnroll: (uri: string, name: string, consented: boolean) => Promise<void>;
  onAddSample: (uri: string, profileId: string, consented: boolean) => Promise<boolean>;
  onDelete: (id: string) => Promise<void>;
  onClose: () => void;
};

type Operation = 'list' | 'register' | 'delete';
type Notice = {
  section: 'register' | 'profiles';
  text: string;
  error?: boolean;
  retryList?: boolean;
  profileId?: string;
};

export function DeviceProfileManager({ visible, clips, onList, onEnroll, onAddSample, onDelete, onClose }: Props) {
  const { mode, palette, spacing, typography } = useTheme();
  const [profiles, setProfiles] = useState<readonly Profile[]>();
  const currentProfiles = useRef<readonly Profile[] | undefined>(undefined);
  const [pending, setPending] = useState<Operation | null>('list');
  const working = useRef(false);
  const initialList = useRef(onList);
  const [notice, setNotice] = useState<Notice>();
  const [showClips, setShowClips] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const currentSelection = useRef<Selection | undefined>(undefined);
  // Invalidate the callback immediately while the hook settles the capture phase.
  const acceptingRecording = useRef(false);
  const name = useNativeState('');
  const [trimmedName, setTrimmedName] = useState('');
  const [deleteId, setDeleteId] = useState<string>();

  const { previewUri, playPreview, stopPreview, phase, startRecording, stopRecording, discardTake, message } =
    useEnrollmentMedia(onRecorded);

  const clip = selection?.recordedClip ?? clips.find(item => item.uri === selection?.uri);
  const newProfile = selection?.profileId === undefined;
  const targetProfile = profiles?.find(profile => profile.id === selection?.profileId);
  const consented = selection?.consented === true;
  const previewing = !!clip && previewUri === clip.uri;
  const choosingLibrary = showClips && clips.length > 0;
  const busy = pending !== null;
  const controlsDisabled = busy || phase !== 'idle';
  const canWrite = !controlsDisabled && profiles !== undefined && !notice?.retryList;
  const canClose = pending !== 'register' && pending !== 'delete';
  const savedNames = new Set(profiles?.map(profile => profile.name.trim().toLowerCase()));
  const duplicateName = trimmedName !== '' && savedNames.has(trimmedName.toLowerCase());

  const updateSelection = useCallback((next: Selection | undefined) => {
    currentSelection.current = next;
    setSelection(next);
  }, []);

  const updateProfiles = useCallback((saved: readonly Profile[] | undefined) => {
    currentProfiles.current = saved;
    setProfiles(saved);
    const selected = currentSelection.current;
    if (saved && selected?.profileId !== undefined && !saved.some(profile => profile.id === selected.profileId)) {
      updateSelection({ ...selected, profileId: undefined, consented: false });
    }
  }, [updateSelection]);

  const chooseClip = useCallback((next: Clip | undefined, recorded = false) => {
    acceptingRecording.current = false;
    stopPreview();
    if (!recorded) discardTake();
    const previous = currentSelection.current;
    const sameClip = !!next && !recorded && previous?.uri === next.uri && !previous?.recordedClip;
    setShowClips(false);
    if (!sameClip) {
      updateSelection(next ? {
        uri: next.uri,
        recordedClip: recorded ? next : undefined,
        consented: false,
      } : undefined);
      setNotice(previousNotice => previousNotice?.section === 'register' ? undefined : previousNotice);
    }
  }, [discardTake, stopPreview, updateSelection]);

  useEffect(() => {
    if (selection && !clip && currentSelection.current === selection) {
      chooseClip(undefined);
    }
  }, [chooseClip, clip, selection]);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const saved = await initialList.current();
        if (active) updateProfiles(saved);
      } catch {
        if (active) setNotice({ section: 'profiles', error: true, retryList: true, text: 'Could not load saved profiles.' });
      } finally {
        if (active) setPending(null);
      }
    }
    void load();
    return () => { active = false; };
  }, [updateProfiles]);

  async function run(operation: Operation, work: () => Promise<void>) {
    if (busy || working.current) return;
    working.current = true;
    setPending(operation);
    setNotice(undefined);
    try {
      await work();
    } finally {
      working.current = false;
      setPending(null);
    }
  }

  async function refresh(section: Notice['section'], success?: string) {
    try {
      updateProfiles(await onList());
      setNotice(success ? { section, text: success } : undefined);
    } catch {
      const text = 'Could not refresh saved profiles.';
      updateProfiles(undefined);
      setNotice({ section: 'profiles', error: true, retryList: true, text: success ? `${success} ${text}` : text });
    }
  }

  function onRecorded(recordedClip: Clip) {
    if (acceptingRecording.current) chooseClip(recordedClip, true);
  }

  function recordClip() {
    if (!canWrite || working.current) return;
    chooseClip(undefined);
    acceptingRecording.current = true;
    startRecording();
  }

  function cancelRecording() {
    if (acceptingRecording.current && !working.current) chooseClip(undefined);
  }

  function chooseTarget(profileId?: string) {
    if (!canWrite || choosingLibrary || working.current || !selection || currentSelection.current !== selection ||
        currentProfiles.current !== profiles || selection.profileId === profileId) return;
    updateSelection({ ...selection, profileId, consented: false });
    setNotice(previousNotice => previousNotice?.section === 'register' ? undefined : previousNotice);
  }

  function register() {
    // The native press must still match the clip, target, and consent shown when it was bound.
    if (!canWrite || choosingLibrary || !clip || !selection?.consented || currentSelection.current !== selection ||
        currentProfiles.current !== profiles || (!newProfile && !targetProfile)) return;
    const submittedName = newProfile ? name.get().trim() : '';
    if (newProfile && (!submittedName || savedNames.has(submittedName.toLowerCase()))) {
      setTrimmedName(submittedName);
      return;
    }
    const uri = clip.uri;
    void run('register', async () => {
      stopPreview();
      let success = 'Voice profile registered on this phone.';
      try {
        if (targetProfile) {
          const added = await onAddSample(uri, targetProfile.id, true);
          success = added ? `Sample added to ${targetProfile.name}.`
            : `This sample is already in ${targetProfile.name}’s profile.`;
        } else {
          await onEnroll(uri, submittedName, true);
        }
      } catch {
        const text = targetProfile ? `Could not add this clip to ${targetProfile.name}.` : 'Could not register this clip.';
        setNotice({ section: 'register', error: true, text: `${text} Your choices are still here.` });
        return;
      }
      chooseClip(undefined);
      name.set('');
      setTrimmedName('');
      await refresh('register', success);
    });
  }

  function remove(id: string) {
    if (!canWrite || deleteId !== id) return;
    void run('delete', async () => {
      try {
        await onDelete(id);
      } catch {
        setNotice({
          section: 'profiles', profileId: id, error: true,
          text: 'Could not delete this profile. Try again or cancel.',
        });
        return;
      }
      setDeleteId(undefined);
      updateProfiles(currentProfiles.current?.filter(profile => profile.id !== id));
      await refresh('profiles', 'Voice profile deleted.');
    });
  }

  function renderNotice(section: Notice['section'], profileId?: string) {
    if (notice?.section !== section || notice.profileId !== profileId) return null;
    return <>
      <Text selectable accessibilityLiveRegion="polite"
        style={[typography.body, { color: notice.error ? palette.danger : palette.text }]}>
        {notice.text}
      </Text>
      {notice.retryList ? <ActionButton title="Refresh profiles" variant="outlined" disabled={busy}
        onPress={() => { void run('list', () => refresh(section)); }} /> : null}
    </>;
  }

  function close() {
    if (canClose && (!working.current || pending === 'list')) {
      stopPreview();
      onClose();
    }
  }

  const heading = [typography.heading, { color: palette.text }];
  const body = [typography.body, { color: palette.text }];
  const muted = [typography.body, { color: palette.muted }];
  const recordTitle = {
    idle: selection?.recordedClip ? 'Record again' : 'Record a new clip',
    starting: 'Starting recording…',
    recording: 'Stop recording',
    saving: 'Saving clip…',
  }[phase];
  const previewTitle = previewing ? 'Stop preview' : 'Play preview';
  const submitTitle = targetProfile
    ? (pending === 'register' ? 'Adding sample…' : `Add sample to ${targetProfile.name}`)
    : (pending === 'register' ? 'Registering…' : 'Register on this phone');

  function renderRadioOption(key: string, label: string, checked: boolean, onPress: () => void) {
    return <Pressable key={key} accessibilityRole="radio" accessibilityLabel={label}
      accessibilityState={{ checked, disabled: controlsDisabled }} disabled={controlsDisabled}
      onPress={onPress} style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 48,
        paddingVertical: spacing.sm, paddingHorizontal: spacing.md, borderRadius: spacing.sm,
        backgroundColor: checked || pressed ? palette.surface : palette.background,
      })}>
      <Text style={[body, { flex: 1 }]}>{label}</Text>
      <View importantForAccessibility="no-hide-descendants" pointerEvents="none">
        <Host matchContents colorScheme={mode}>
          <RadioButton selected={checked} enabled={!controlsDisabled}
            colors={{ selectedColor: palette.accent, unselectedColor: palette.muted }} />
        </Host>
      </View>
    </Pressable>;
  }

  return <Modal visible={visible} onRequestClose={close}>
    <DetailShell title="Voice profiles" onBack={close} backLabel="Back to Settings" backDisabled={!canClose}>
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{ padding: spacing.xxl, paddingBottom: spacing.xxxl, gap: spacing.xxxl }}>
          <View style={{ gap: spacing.md }}>
            <Text accessibilityRole="header" style={heading}>Register a voice</Text>
            <Text style={muted}>请用平时开会的语速朗读下面这段话。</Text>
            <Text style={body}>
              我先说一下今天的安排。上午我们一起看看上次留下的问题，下午再试一次录音。等大家说完，我们再决定下一步怎么做。
            </Text>
            <ActionButton title={recordTitle} variant="outlined"
              disabled={phase !== 'recording' && !canWrite}
              onPress={phase === 'recording' ? stopRecording : recordClip} />
            {phase === 'starting' || phase === 'recording' ? <ActionButton title="Cancel recording"
              variant="text" fullWidth={false} onPress={cancelRecording} /> : null}
            {phase === 'recording' ? <Text accessibilityLiveRegion="polite" style={muted}>
              Record for 2–30 seconds.
            </Text> : null}
            {clips.length > 0 ? <ActionButton
              title={choosingLibrary ? 'Hide clips' : clip && !selection?.recordedClip
                ? 'Change Library clip' : 'Choose Library clip'}
              variant="outlined" disabled={controlsDisabled} onPress={() => {
                if (controlsDisabled || working.current) return;
                stopPreview();
                setShowClips(open => !open);
              }} /> : <Text style={muted}>No eligible Library clips.</Text>}
            {choosingLibrary ? clips.map(item => renderRadioOption(
              item.uri, item.label, !selection?.recordedClip && item.uri === selection?.uri, () => {
                if (!controlsDisabled && !working.current) chooseClip(item);
              },
            )) : clip ? <>
              <Text style={body}>{clip.label}</Text>
              <ActionButton title={previewTitle} variant="outlined" disabled={controlsDisabled && !previewing}
                accessibilityLabel={`${previewTitle} of ${clip.label}`} onPress={() => {
                  if (previewing) {
                    stopPreview();
                  } else if (!controlsDisabled && !working.current && currentSelection.current === selection) {
                    playPreview(clip.uri);
                  }
                }} />
              {selection?.recordedClip ? <ActionButton title="Discard take" variant="text" fullWidth={false}
                disabled={controlsDisabled} onPress={() => {
                  if (!controlsDisabled && !working.current &&
                    currentSelection.current?.recordedClip === selection.recordedClip) {
                    chooseClip(undefined);
                  }
                }} /> : null}
            </> : null}
            {message ? <Text selectable accessibilityLiveRegion="polite" style={muted}>{message}</Text> : null}
            {!choosingLibrary && clip && selection && (newProfile || targetProfile) ? <>
              {profiles && profiles.length > 0 ? <View accessibilityRole="radiogroup" style={{ gap: spacing.xs }}>
                <Text style={body}>Save clip to</Text>
                {renderRadioOption('new-profile', 'New profile', newProfile, () => chooseTarget())}
                {profiles.map(profile => renderRadioOption(
                  `profile:${profile.id}`, profile.name, selection.profileId === profile.id, () => chooseTarget(profile.id),
                ))}
              </View> : null}
              {newProfile ? <>
                <Text style={body}>Participant name</Text>
                <Host matchContents={{ vertical: true }} colorScheme={mode} style={{ width: '100%' }}>
                  <TextInput accessibilityLabel="Participant name" value={name} editable={!controlsDisabled}
                    onChangeText={text => setTrimmedName(text.trim())} textStyle={{ color: palette.text }}
                    style={{ width: '100%', borderColor: palette.controlBorder, borderWidth: 1, padding: spacing.md }} />
                </Host>
                {duplicateName ? <Text selectable accessibilityLiveRegion="polite"
                  style={[typography.body, { color: palette.danger }]}>
                  A profile already uses this name. Enter a different name.
                </Text> : null}
              </> : null}
              <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: spacing.md }}>
                <Text style={[body, { flex: 1 }]}>
                  {targetProfile ? 'The participant consented to adding this clip to their voice profile on this phone.'
                    : 'The participant consented to using this clip to register their voice on this phone.'}
                </Text>
                <RecorderSwitch key={JSON.stringify([clip.uri, selection.profileId])} value={consented} enabled={!controlsDisabled}
                  label={targetProfile ? `Participant consent to add ${clip.label} to the voice profile for ${targetProfile.name} on this phone`
                    : `Participant consent to register their voice from ${clip.label} on this phone`}
                  onCheckedChange={checked => {
                    if (!controlsDisabled && !working.current && currentSelection.current === selection) {
                      updateSelection({ ...selection, consented: checked });
                    }
                  }} />
              </View>
              <ActionButton title={submitTitle} variant="primary"
                disabled={!canWrite || !consented || (newProfile && (!trimmedName || duplicateName))} onPress={register} />
            </> : null}
            {renderNotice('register')}
          </View>

          <View style={{ gap: spacing.md }}>
            <Text accessibilityRole="header" style={heading}>Saved profiles</Text>
            {renderNotice('profiles')}
            {pending === 'list'
              ? <ActivityIndicator color={palette.accent} accessibilityLabel="Loading saved profiles" /> : null}
            {profiles?.length === 0 && !busy && !notice?.retryList
              ? <Text style={muted}>No voice profiles saved on this phone.</Text> : null}
            {profiles?.map(profile => <View key={profile.id} style={{ gap: spacing.xs }}>
              <Text selectable style={body}>{profile.name}</Text>
              {deleteId === profile.id ? <>
                <Text style={muted}>Delete this voice profile from this phone?</Text>
                {renderNotice('profiles', profile.id)}
                <ActionButton title={pending === 'delete' ? 'Deleting…' : 'Delete profile'} variant="outlined"
                  accessibilityLabel={`Confirm deletion of ${profile.name}`} disabled={!canWrite}
                  onPress={() => remove(profile.id)} />
                <ActionButton title="Cancel" variant="text" disabled={busy} onPress={() => {
                  setDeleteId(undefined);
                  if (notice?.section === 'profiles' && !notice.retryList) setNotice(undefined);
                }} />
              </> : <ActionButton title="Delete…" variant="text" fullWidth={false}
                accessibilityLabel={`Delete profile ${profile.name}`} disabled={!canWrite}
                onPress={() => {
                  setDeleteId(profile.id);
                  setNotice(undefined);
                }} />}
            </View>)}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </DetailShell>
  </Modal>;
}
