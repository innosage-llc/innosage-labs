import { useEffect, useRef, useState } from 'react';
import { Image, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SmallerVideo } from './SmallerVideo';
import { ActionButton } from './ActionButton';
import { useTheme } from './theme';
import { RecorderSwitch } from '../RecorderSwitch';
import { PlaybackSeek } from '../PlaybackSeek';
import { loadMeeting } from '../meetingData';
import { frame, deliver, copyGuide, watchMeeting } from '../meetingTransfer';
import { PartialSaveError, availableAssets, defaultSelection, guide, readable, selection, timeLabel, type Asset, type Source, type Meeting } from '../meetingPackage';

function size(n: number) {
  return n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.ceil(n / 1000) + ' KB';
}

export function MeetingShare({ source, close, initialCameraCopy }: {
  source: Source; close(): void; initialCameraCopy?: Blob;
}) {
  const { palette, typography } = useTheme();
  const [data, setData] = useState<Meeting>();
  const [cameraCopy, setCameraCopy] = useState<Blob | undefined>(initialCameraCopy);
  const [chosen, setChosen] = useState(new Set<string>());
  const [instructions, setInstructions] = useState(true);
  const [original, setOriginal] = useState(false);
  const [preview, setPreview] = useState<Asset>();
  const [at, setAt] = useState(0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const working = useRef(false);
  const scroll = useRef<React.ElementRef<typeof ScrollView>>(null);
  const initial = useRef(source);
  const onRemove = useRef(close);
  useEffect(() => watchMeeting(initial.current, () => onRemove.current()), []);
  useEffect(() => {
    let current = true;
    setNote('');
    void loadMeeting(initial.current).then(result => {
      if (!current) return;
      setData(result);
      const selected = defaultSelection(result);
      const camera = result.assets.find(a => a.kind === 'camera');
      if (initialCameraCopy && camera && selected.delete(camera.name)) selected.add('camera-smaller.mp4');
      setChosen(selected);
      setOriginal(!!result.original);
    }).catch(() => { if (current) setNote('Could not open local files. Check the recording and try again.'); });
    return () => { current = false; };
  }, [retry]);

  const camera = data?.assets.find(a => a.kind === 'camera');
  const sharing = cameraCopy && data ? {
    ...data, assets: data.assets.map(a => a === camera ? {
      ...a, blob: cameraCopy, name: 'camera-smaller.mp4', bytes: cameraCopy.size, label: 'Smaller camera video',
    } : a),
  } : data;
  const files = sharing ? selection(sharing, chosen, instructions, original) : [];
  const light = readable(files);
  const text = files.find(item => item.kind === 'text');
  const views = data?.assets.filter(a => a.kind === 'camera' || a.kind === 'screen') ?? [];
  const web = Platform.OS === 'web';
  const body = [typography.body, { color: palette.onSurface }];
  const hint = [typography.dayLabel, { color: palette.onSurfaceVariant }];
  const changePage = (file?: Asset) => {
    setPreview(file);
    setNote('');
    scroll.current?.scrollTo({ y: 0, animated: false });
  };
  function back() {
    if (working.current) return;
    if (preview) changePage();
    else close();
  }
  function choose(name: string, on: boolean) {
    setChosen(value => {
      const next = new Set(value);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
    setNote('');
  }
  async function run(action: () => Promise<unknown>, errorMessage: string) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setNote('');
    try { await action(); }
    catch (error) {
      if (error instanceof PartialSaveError) setNote(error.message);
      else if (!(error instanceof Error && (error.name === 'AbortError' || /cancelled|canceled/i.test(error.message)))) setNote(errorMessage);
    } finally { working.current = false; setBusy(false); }
  }
  function share(items: Asset[], save = false) {
    if (!data || !items.length) return;
    void run(() => deliver(data.owner, items, save), save
      ? 'Could not save all files. Check available space and any copies already saved.'
      : 'Could not share these files. Try fewer attachments or save the files first.');
  }
  function addFrame(view: Asset) {
    if (!data) return;
    const stamp = timeLabel(at);
    const name = view.kind + '-' + stamp.replace(/[:.]/g, '-') + '.jpg';
    void run(async () => {
      const jpeg = await frame(view, at);
      if (!jpeg) throw Error();
      const bytes = Math.floor(jpeg.replace(/=+$/, '').length * 3 / 4);
      const item: Asset = { kind: 'frame', name, label: view.kind + ' · ' + stamp, jpeg, bytes };
      setData({ ...data, assets: [...data.assets.filter(a => a.name !== name), item] });
      choose(name, true);
      changePage(item);
    }, 'Could not read that frame. Try a different time.');
  }
  const toggle = (label: string, description: string, on: boolean, update: (value: boolean) => void) =>
    <View key={label} style={{ flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 52 }}>
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={body}>{label}</Text>
        <Text style={hint}>{description}</Text>
      </View>
      <RecorderSwitch value={on} enabled={!busy} label={label} onCheckedChange={value => { update(value); setNote(''); }} />
    </View>;
  const message = note ? <Text accessibilityLiveRegion="polite" style={body}>{note}</Text> : null;
  return <Modal visible presentationStyle="pageSheet" onRequestClose={back} animationType="slide">
    <SafeAreaView style={{ flex: 1, backgroundColor: palette.background }}>
      <View style={{ width: '100%', maxWidth: 600, alignSelf: 'center', flex: 1 }}>
        <View style={{ paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text accessibilityRole="header" style={[typography.title, { color: palette.onSurface }]}>Send to AI</Text>
          <ActionButton title={preview ? 'Back' : 'Close'} fullWidth={false} variant="text" disabled={busy} onPress={back} />
        </View>
        <ScrollView ref={scroll} contentContainerStyle={{ padding: 20, gap: 14 }}>
          {preview ? <>
            <Text style={body}>{preview.name}</Text>
            {preview.jpeg ? <>
              <Image source={{ uri: 'data:image/jpeg;base64,' + preview.jpeg }}
                accessibilityLabel={preview.label} resizeMode="contain" style={{ width: '100%', height: 320 }} />
              <ActionButton title="Remove frame" variant="text" onPress={() => {
                if (data) setData({ ...data, assets: data.assets.filter(a => a.name !== preview.name) });
                choose(preview.name, false);
                changePage();
              }} />
            </> : <>
              {preview.kind !== 'text' || !instructions ? null :
                <ActionButton title="Copy instructions" disabled={busy} onPress={() => {
                  void run(async () => { await copyGuide(guide); setNote('Instructions copied.'); }, 'Select and copy the text below.');
                }} />}
              {message}
              <Text selectable style={body}>{preview.text}</Text>
            </>}
          </> : !data ? note ? <>{message}<ActionButton title="Try again" onPress={() => setRetry(n => n + 1)} /></>
            : <Text style={body}>Reading local files…</Text> : <>
            <Text style={body}>Choose what to share. Continue in your own AI app.</Text>
            {toggle('Reading guide', 'File list and instructions in meeting.txt', instructions, setInstructions)}
            {data.original ? toggle('Original transcript', 'Include in meeting.txt', original, setOriginal)
              : <Text style={hint}>No original transcript available. You can still share the recording.</Text>}
            {text && <ActionButton title="Preview meeting.txt" variant="text" disabled={busy} onPress={() => changePage(text)} />}
            {web && camera?.blob && chosen.has(cameraCopy ? 'camera-smaller.mp4' : camera.name) && <SmallerVideo source={camera.blob} result={cameraCopy} disabled={busy}
              onBusy={value => { working.current = value; setBusy(value); }}
              onChange={copy => {
                setCameraCopy(copy);
                choose(copy ? camera.name : 'camera-smaller.mp4', false);
                choose(copy ? 'camera-smaller.mp4' : camera.name, true);
              }} />}
            {availableAssets(sharing!, chosen).map(a => <View key={a.name}>
              {toggle(a.label, a.name + ' · ' + size(a.bytes), chosen.has(a.name), value => choose(a.name, value))}
              {(a.text || a.jpeg) && <ActionButton title={'Preview ' + a.name} variant="text" disabled={busy} onPress={() => changePage(a)} />}
            </View>)}
            {data.warnings.map(w => <Text key={w} style={hint}>{w}</Text>)}
            {!!views.length && !!data.duration && <>
              <Text style={body}>Add a frame · {timeLabel(at)}</Text>
              <PlaybackSeek max={Math.max(0.001, data.duration - 0.05)} value={at} enabled={!busy}
                label="Frame position" onValueChange={setAt} onValueChangeFinished={() => {}} />
              {views.map(a => <ActionButton key={a.kind} title={'Add ' + a.kind + ' frame'} variant="outlined" disabled={busy}
                onPress={() => addFrame(a)} />)}
            </>}
            <Text style={hint}>Only selected files leave Recorder when you share. The receiving app may upload them.</Text>
            {message}
            <Text style={body}>{files.length} {files.length === 1 ? 'file' : 'files'} · {size(files.reduce((n, a) => n + a.bytes, 0))}</Text>
            <ActionButton title={busy ? 'Preparing…' : 'Share files'} variant="primary" disabled={busy || !files.length} onPress={() => share(files)} />
            {light.length > 0 && light.length < files.length && <ActionButton
              title={'Share text & images (' + light.length + ')'} variant="tonal" disabled={busy}
              onPress={() => share(readable(selection({ ...data, assets: data.assets.filter(a => light.includes(a)) }, chosen, instructions, original)))} />}
            <ActionButton title={web ? 'Download files' : 'Save files'} disabled={busy || !files.length} variant="text" onPress={() => share(files, true)} />
          </>}
        </ScrollView>
      </View>
    </SafeAreaView>
  </Modal>;
}
