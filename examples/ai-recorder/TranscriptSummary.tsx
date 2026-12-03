import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Host, Picker, TextInput, useNativeState } from '@expo/ui';
import { RecorderSwitch } from './RecorderSwitch';
import { randomUUID } from 'expo-crypto';
import { File } from './recorderFiles';
import * as SecureStore from './credentialStore';
import { meetingEssentials, thinkingBudgets, type ThinkingEffort } from './OpenAIClient';
import { openAIAccess } from './OpenAIAccess';
import { useTheme } from './ui/theme';
import { ActionButton } from './ui/ActionButton';
import { readSummaryInput } from './summaryDraftLifecycle';
import { savedSummaryFiles } from './savedRecordingDocuments';
import { SummaryDocument, type Summary } from './SummaryDocument';

export type RecipeRequest = Pick<Summary, 'recipe'|'model'|'source'> & {effort:ThinkingEffort; webSearch:boolean; instructions?:string};
export type SummaryProps = {
  recordingTitle: string;
  original: File;
  hasRevision: boolean;
  readRevision: () => Promise<string | undefined>;
  output: File;
  save: (file: File, text: string) => Promise<void>;
  onLockChange: (locked: boolean) => void;
  onSaved: () => void;
};

function SummaryPicker<T extends string>({ label, value, options, onChange, disabled = false }: {
  label: string; value: T; options: readonly {label: string; value: T}[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  const { mode, palette, spacing, typography } = useTheme();
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
    columnGap: spacing.md, paddingVertical: spacing.xs, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.outlineVariant }}>
    <Text style={[typography.body, { color: palette.text }]}>{label}</Text>
    <Host matchContents colorScheme={mode} seedColor={palette.primary} style={{ maxWidth: '100%', minHeight: 48, justifyContent: 'center' }}>
      <Picker testID={'summary-' + label.toLowerCase().replaceAll(' ', '-')} selectedValue={value} onValueChange={onChange} enabled={!disabled}>
        {options.map(option => <Picker.Item key={option.value} {...option} />)}
      </Picker>
    </Host>
  </View>;
}

const formats = [{ label: meetingEssentials.label, value: meetingEssentials.id }, { label: 'Custom recipe', value: 'custom' }] as const;
const sources = [{ label: 'Original transcript', value: 'original' }, { label: 'Saved revision', value: 'revision' }] as const;
const efforts = thinkingBudgets.map(({ label, effort }) => ({ label, value: effort }));

type PendingSummary = { summary: Summary; state: 'review' | 'save'; hasSaved: boolean };
type ModelStatus = 'loading' | 'missing' | 'ready' | 'error';

export function TranscriptSummary({ recordingTitle, original, hasRevision, readRevision, output, save, onLockChange, onSaved,
  generateInDraft, onCancel }: SummaryProps & {
    generateInDraft?: (request: RecipeRequest, signal: AbortSignal) => Promise<void>;
    onCancel?: () => void;
}) {
  const { mode, palette, spacing, typography } = useTheme();
  const [recipe, setRecipe] = useState<(typeof formats)[number]['value']>(meetingEssentials.id);
  const [effort, setEffort] = useState<ThinkingEffort>('medium');
  const recipeInput = useNativeState('');
  const [instructions, setInstructions] = useState('');
  const [webSearch, setWebSearch] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [modelStatus, setModelStatus] = useState<ModelStatus>('loading');
  const [refresh, setRefresh] = useState(0);
  const [addingKey, setAddingKey] = useState(false);
  const key = useNativeState('');
  const [hasKeyInput, setHasKeyInput] = useState(false);
  const [source, setSource] = useState<Summary['source']>('original');
  const [pending, setPending] = useState<PendingSummary>();
  const [activity, setActivity] = useState<'Preparing summary…' | 'Generating summary…' | 'Saving summary…' | 'Checking key…' | 'Opening recipe…' | 'Saving recipe…'>();
  const [feedback, setFeedback] = useState<{text: string; error: boolean}>();
  const customLoaded = useRef(false);
  const active = useRef<AbortController | null>(null);
  const busy = activity !== undefined;
  const selectedSource = hasRevision ? source : 'original';

  useEffect(() => {
    const controller = new AbortController();
    setModelStatus('loading');
    void openAIAccess.profile().then(async configured => {
      if (controller.signal.aborted) return;
      if (!configured) {
        setModels([]);
        setModel('');
        setModelStatus('missing');
        return;
      }
      const available = await openAIAccess.summaryModels(controller.signal);
      if (!controller.signal.aborted) applyModels(available);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setModelStatus('error');
      setFeedback({text: error instanceof Error ? error.message : 'Could not check your OpenAI key.', error: true});
    });
    return () => controller.abort();
  }, [refresh]);
  useEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => { onLockChange(busy || !!pending); }, [busy, pending, onLockChange]);

  function applyModels(available: string[]) {
    setModels(available);
    setModel(previous => available.includes(previous) ? previous
      : available.includes('gpt-5.6-mini') ? 'gpt-5.6-mini' : available.length === 1 ? available[0] : '');
    setModelStatus('ready');
  }

  async function run(label: NonNullable<typeof activity>, action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setActivity(label);
    setFeedback(undefined);
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({text: error instanceof Error ? error.message : 'Could not complete the summary action.', error: true});
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setActivity(undefined);
    }
  }

  function chooseRecipe(next: typeof recipe) {
    setRecipe(next);
    if (next !== 'custom' || customLoaded.current) return;
    void run('Opening recipe…', async () => {
      const raw = await SecureStore.getItemAsync('recorder.custom-summary-recipe');
      if (raw) {
        const saved = JSON.parse(raw);
        if (typeof saved.instructions === 'string') {
          setInstructions(saved.instructions);
          recipeInput.set(saved.instructions);
        }
        setWebSearch(saved.webSearch === true);
      }
      customLoaded.current = true;
    });
  }

  async function persist(result: Summary, hasSaved: boolean) {
    setActivity('Saving summary…');
    try {
      const previous = savedSummaryFiles(output);
      const next = new File(output.parentDirectory, output.name + '.' + Date.now() + '-' + randomUUID() + '.json');
      await save(next, JSON.stringify(result));
      for (const file of previous) {
        try { await file.delete(); } catch { /* The new summary has already been saved. */ }
      }
      try { if (output.exists) await output.delete(); } catch { /* Legacy copy. */ }
    } catch {
      setPending({ summary: result, state: 'save', hasSaved });
      throw new Error('Your summary is ready. Retry saving it to this device.');
    }
    setPending(undefined);
    onSaved();
  }

  const custom = recipe === 'custom';
  const searchEnabled = custom && webSearch;
  function generate() {
    if (!model || modelStatus !== 'ready' || (custom && !instructions.trim())) return;
    void run('Preparing summary…', async signal => {
      const request = { recipe, model, source: selectedSource, effort, webSearch: searchEnabled,
        instructions: custom ? instructions.trim() : undefined };
      if (generateInDraft) {
        setActivity('Generating summary…');
        await generateInDraft(request, signal);
        return;
      }
      const transcript = await readSummaryInput(selectedSource, () => original.text(), readRevision);
      signal.throwIfAborted();
      setActivity('Generating summary…');
      const result = await openAIAccess.summarize(model, transcript, request, signal);
      signal.throwIfAborted();
      const resolved: Summary = { recipe, model, source: selectedSource, effort, webSearch: searchEnabled, ...result };
      if (output.exists || savedSummaryFiles(output).length) {
        setPending({ summary: resolved, state: 'review', hasSaved: true });
      } else {
        await persist(resolved, false);
      }
    });
  }

  function openKey() {
    key.set('');
    setHasKeyInput(false);
    setFeedback(undefined);
    setAddingKey(true);
  }

  function saveKey() {
    void run('Checking key…', async signal => {
      applyModels(await openAIAccess.configureForSummary(key.get(), signal));
      key.set('');
      setHasKeyInput(false);
      setAddingKey(false);
    });
  }

  const body = [typography.body, { color: palette.text }];
  const muted = [typography.body, { color: palette.muted }];
  const input = { width: '100%' as const, borderWidth: 1, borderColor: palette.outline, borderRadius: 10, padding: spacing.md };
  const column = { width: '100%' as const, alignSelf: 'center' as const, maxWidth: 680, paddingHorizontal: spacing.xl };

  let status = '';
  let primary: ReactNode;
  if (pending) {
    status = pending.state === 'review' ? 'This replaces the saved summary for this recording.' : '';
    primary = <>
      <ActionButton title={pending.state === 'review' ? 'Replace saved summary' : 'Retry saving summary'} variant="primary"
        disabled={busy} onPress={() => void run('Saving summary…', () => persist(pending.summary, pending.hasSaved))} />
      <ActionButton title={pending.hasSaved ? 'Keep saved summary' : 'Discard unsaved summary'} variant="text"
        disabled={busy} onPress={() => { setPending(undefined); setFeedback(undefined); if (pending.hasSaved) onSaved(); }} />
    </>;
  } else if (addingKey) {
    primary = <>
      <ActionButton title="Verify and save key" variant="primary" disabled={busy || !hasKeyInput} onPress={saveKey} />
      <ActionButton title="Cancel key setup" variant="text" disabled={busy} onPress={() => { key.set(''); setHasKeyInput(false); setAddingKey(false); setFeedback(undefined); }} />
    </>;
  } else if (modelStatus === 'loading') {
    status = 'Checking OpenAI access…';
  } else if (modelStatus === 'missing') {
    status = 'An OpenAI API key is required to generate a summary.';
    primary = <ActionButton title="Set up OpenAI key" variant="primary" onPress={openKey} disabled={busy} />;
  } else if (modelStatus === 'error' || models.length === 0) {
    status = modelStatus === 'ready' ? 'Your OpenAI key has no compatible summary model.' : '';
    primary = <>
      <ActionButton title="Check OpenAI access again" variant="primary" disabled={busy} onPress={() => { setFeedback(undefined); setRefresh(count => count + 1); }} />
      <ActionButton title="Use a different key" variant="text" disabled={busy} onPress={openKey} />
    </>;
  } else {
    status = !model ? 'Choose an OpenAI model.' : custom && !instructions.trim() ? 'Add instructions for your custom recipe.' :
      searchEnabled ? 'Uses your OpenAI project quota. OpenAI may use details from the transcript to form public web queries.' :
      'Sends the selected transcript text to OpenAI and uses your project quota.';
    primary = <ActionButton title="Generate summary" variant="primary" disabled={busy || !model || (custom && !instructions.trim())} onPress={generate} />;
  }

  return <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView key={pending ? 'result' : addingKey ? 'key' : 'setup'} testID="summary-setup-scroll" style={{ flex: 1 }}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[column, { paddingTop: spacing.xl, paddingBottom: spacing.xxl, gap: spacing.lg }]}>
      {onCancel && !pending ? <ActionButton title="Back to summary" variant="text" fullWidth={false} disabled={busy} onPress={onCancel} /> : null}
      <View style={{ gap: spacing.xs }}>
        <Text accessibilityRole="header" style={[typography.title, { color: palette.text }]}>{pending ? 'Review new summary' : recordingTitle}</Text>
        {pending ? <Text style={muted}>{recordingTitle} · {pending.summary.source === 'revision' ? 'Saved revision' : 'Original transcript'}</Text> : null}
      </View>
      {pending ? <SummaryDocument summary={pending.summary} /> : <>
        <View>
          <SummaryPicker label="Format" value={recipe} options={formats} onChange={chooseRecipe} disabled={busy} />
          <Text style={[muted, { marginVertical: spacing.sm }]}>
            {custom ? 'Use your own instructions for this transcript.' : 'An overview, key decisions, action items and open questions.'}
          </Text>
          {hasRevision ? <SummaryPicker label="Transcript" value={selectedSource} options={sources} onChange={setSource} disabled={busy} />
            : <Text style={muted}>Uses the original transcript.</Text>}
          {modelStatus === 'ready' && models.length > 0 ? <SummaryPicker label="Model" value={model} onChange={setModel} disabled={busy}
            options={model ? models.map(value => ({ label: value, value })) : [{ label: 'Choose a model', value: '' }, ...models.map(value => ({ label: value, value }))]} /> : null}
        </View>
        {addingKey ? <View style={{ gap: spacing.sm }}>
          <Text accessibilityRole="header" style={[typography.heading, { color: palette.text }]}>OpenAI API key</Text>
          <Text style={muted}>Your key is saved on this device. Verifying access does not send your transcript.</Text>
          <Host matchContents={{ vertical: true }} colorScheme={mode}>
            <TextInput accessibilityLabel="OpenAI API key" placeholder="Paste your OpenAI API key" value={key}
              onChangeText={value => setHasKeyInput(!!value.trim())} secureTextEntry autoCapitalize="none"
              autoCorrect={false} editable={!busy} textStyle={{ color: palette.text }} style={input} />
          </Host>
        </View> : <>
          {custom ? <View style={{ gap: spacing.sm }}>
            <Text accessibilityRole="header" style={[typography.heading, { color: palette.text }]}>Instructions</Text>
            <Host matchContents={{ vertical: true }} colorScheme={mode}>
              <TextInput accessibilityLabel="Custom recipe instructions" placeholder="Focus on decisions, owners and deadlines."
                multiline numberOfLines={4} maxLength={4000} value={recipeInput} onChangeText={setInstructions}
                editable={!busy} textStyle={{ color: palette.text }} style={input} />
            </Host>
            <ActionButton title="Save custom recipe" variant="text" fullWidth={false} disabled={busy || !instructions.trim()}
              onPress={() => void run('Saving recipe…', async () => {
                await SecureStore.setItemAsync('recorder.custom-summary-recipe', JSON.stringify({ instructions: instructions.trim(), webSearch }));
                customLoaded.current = true;
                setFeedback({text: 'Custom recipe saved on this device.', error: false});
              })} />
          </View> : null}
          <View style={{ gap: spacing.sm }}>
            <ActionButton title={advanced ? 'Hide advanced options' : 'Advanced options'} variant="text" fullWidth={false}
              disabled={busy} onPress={() => setAdvanced(open => !open)} />
            {advanced ? <>
              <SummaryPicker label="Thinking effort" value={effort} options={efforts} onChange={setEffort} disabled={busy} />
              {custom ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center',
                justifyContent: 'space-between', gap: spacing.sm }}>
                <Text style={body}>Search the web</Text>
                <RecorderSwitch label="Search the web" enabled={!busy} value={webSearch} onCheckedChange={setWebSearch} />
              </View> : null}
            </> : null}
          </View>
        </>}
      </>}
    </ScrollView>
    <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.outlineVariant, backgroundColor: palette.background }}>
      <View style={[column, { paddingVertical: spacing.md, gap: spacing.sm }]}>
        {activity || status ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          {activity || modelStatus === 'loading' ? <ActivityIndicator color={palette.primary} /> : null}
          <Text accessibilityLiveRegion="polite" style={[typography.dayLabel, { flex: 1, color: palette.muted }]}>{activity ?? status}</Text>
        </View> : null}
        {feedback ? <Text accessibilityLiveRegion="polite"
          style={[typography.body, { color: feedback.error ? palette.error : palette.text }]}>{feedback.text}</Text> : null}
        {primary}
      </View>
    </View>
  </KeyboardAvoidingView>;
}
