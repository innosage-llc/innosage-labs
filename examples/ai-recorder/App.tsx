import { clearMeetingShares } from './meetingTransfer';
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react';
import { BackHandler, Modal, Platform, ScrollView, StyleSheet, Text, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  useAudioPlayer,
  useAudioPlayerStatus,
  useAudioRecorderState,
} from 'expo-audio';
import { Transcript } from './Transcript';
import { recordingDurationMillis } from './NativeUpload';
import { copySubtitleOffset, extractInterviewAudio, pickNativeImport } from './nativeSubtitleMedia';
import { subtitleMediaMessage } from './subtitleMediaErrors';
import { pruneTranscriptShareCache } from './transcriptTransfer';
import { DeviceVoiceSettings } from './DeviceVoiceScreens';
import { ProSettings } from './ProSettings';
import { RootShell } from './ui/RootShell';
import { ActionButton } from './ui/ActionButton';
import { DetailShell } from './ui/DetailShell';
import { LibraryView, type LibraryViewHandle } from './ui/library-view';
import { RecordingDeleteAction } from './ui/RecordingDeleteAction';
import { useRecordCamera } from './ui/record-camera';
import { RecordView } from './ui/record-view';
import { useInterviewVideo } from './ui/interview-video';
import { allowsInterviewAudio, interviewAudioFilename, interviewKey, interviewSummary, type InterviewVideo } from './ui/interviewLibraryModel';
import { createCaptureInterlock } from './ui/interviewCaptureGuard';
import { CompactRecordingPlayer, recordingProvenance } from './ui/recording-workspace';
import { formatRecordingTime, type RecordingSummary } from './ui/recording-display';
import { timestampM4AFilename } from './audioShareFilename';
import { shareRecording } from './recordingShare';
import { handoffReducer, initialHandoff, locateRecording } from './ui/libraryHandoff';
import { hasSavedFeedback } from './ui/recordFeedback';
import { canSwitchDestination, type RootDestination } from './ui/navigation';
import { ThemeProvider, useTheme } from './ui/theme';
import { selectedService } from './ProAccess';
import { services } from './ServiceConfig';
import { Directory, File, Paths } from 'expo-file-system';
import { importLibraryMedia, importSaved, libraryImportAction } from './libraryImport';
import { randomUUID } from 'expo-crypto';
import { SettingsRow } from './ui/SettingsRow';
import { GuestErasureSettings } from './ui/GuestErasureSettings';
import { getCaptureSession, readCaptureMetadata } from './captureOwner';
import { gatewayAvailable } from './GatewayConnection';
import { publicStore, stagingInterviewBridge } from './ReleaseMode';
import { deleteLocalRecording, recordingDeletionPending, recoverRecordingDeletions } from './recordingDeletion';

// Web launch/navigation is supported; native filesystem capture/import is not.
// Never construct the native Directory at Web module initialization.
const recordings = Platform.OS === 'web' ? undefined : new Directory(Paths.document, 'recordings');

function listRecordings() {
  if (!recordings?.exists) return [];
  return recordings.list()
    .filter((entry): entry is File => entry instanceof File && entry.name.endsWith('.m4a'))
    .sort((a, b) => Number(b.name.split('-')[1]) - Number(a.name.split('-')[1]));
}

function recordingLabel(file: File, capture = readCaptureMetadata(file)) {
  try {
    const label = new File(file.parentDirectory, file.name + '.name');
    if (label.exists) {
      const name = label.textSync();
      if (name.trim()) return name;
    }
  } catch { /* Labels are optional. */ }
  if (file.name.startsWith('Import-')) return 'Imported audio';
  if (capture) return capture.filename;
  // Without a saved local name, use a stable fallback across time zones.
  const fallback = file.name.startsWith('Recording-') ? timestampM4AFilename(Number(file.name.split('-')[1]), true) : undefined;
  return fallback ?? file.name;
}

function summarizeRecordings(files: File[]): RecordingSummary[] {
  return files.map(file => {
    const capture = readCaptureMetadata(file);
    const createdAt = capture?.recordedAt ?? Number(file.name.split('-')[1]);
    return {
      uri: file.uri,
      label: recordingLabel(file, capture),
      createdAt,
      recordedAt: file.name.startsWith('Recording-') ? createdAt : undefined,
    };
  });
}

function RecorderScreen() {
  useEffect(() => { pruneTranscriptShareCache(); void clearMeetingShares().catch(() => {}); }, []);
  const { mode, palette, spacing, typography } = useTheme();
  const [destination, setDestination] = useState<RootDestination>('record');
  const [showPro, setShowPro] = useState(false);
  const [files, setFiles] = useState(listRecordings);
  const [recordingDurations, setRecordingDurations] = useState(() => new Map<string, number | undefined>());
  const durationRequests = useRef(new Map<string, Promise<number | undefined>>());
  const fileSummaries = useMemo(() => summarizeRecordings(files), [files]);
  const summaries = useMemo(() => fileSummaries.map(summary => {
    const durationSeconds = recordingDurations.get(summary.uri);
    return durationSeconds === undefined ? summary : { ...summary, durationSeconds };
  }), [fileSummaries, recordingDurations]);
  const session = getCaptureSession();
  const [savingVideo, setSavingVideo] = useState(false);
  const importAttempt = useRef<AbortController | null>(null);
  useEffect(() => () => importAttempt.current?.abort(), []);
  const capture = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const latestCapture = capture.savedUri;
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const pending = files.filter(file => !recordingDurations.has(file.uri));
    if (!pending.length) return;
    const latest = pending.find(file => file.uri === latestCapture);
    const ordered = latest ? [latest, ...pending.filter(file => file !== latest)] : pending;
    const requests = durationRequests.current;
    let current = true;
    async function readDurations() {
      // Use the local metadata reader so opening Library leaves playback idle.
      const resolved = new Map(recordingDurations);
      for (const file of ordered) {
        let request = requests.get(file.uri);
        if (!request) {
          request = recordingDurationMillis(file).catch(() => undefined);
          requests.set(file.uri, request);
        }
        const millis = await request;
        if (!current) return;
        resolved.set(file.uri, millis === undefined ? undefined : millis / 1000);
        if (file === latest && ordered.length > 1) {
          // Show saved feedback promptly even during an initial scan of a large Library.
          setRecordingDurations(resolved);
          return;
        }
      }
      setRecordingDurations(resolved);
    }
    void readDurations();
    return () => { current = false; };
  }, [files, recordingDurations, latestCapture]);
  useEffect(() => {
    let current = true;
    void session.ready.then(async () => {
      if (!current) return;
      if (recordings && session.getSnapshot().phase === 'idle') {
        session.setPhase('deleting');
        try { await recoverRecordingDeletions(recordings); }
        catch { session.setMessage('Could not finish a recording deletion. Reopen the app or try again from Library.'); }
        finally { session.setPhase('idle'); }
      }
      if (current) setFiles(listRecordings());
    });
    return () => { current = false; };
  }, [session]);
  const { phase, message } = capture;
  const [captureInterlock] = useState(createCaptureInterlock);
  const audioClaim = useRef<symbol | null>(null);
  const interview = useInterviewVideo(destination === 'record' && phase === 'idle', parkPlayback, captureInterlock, videoCommitted, destination === 'library');
  const androidCameraHandoff = Platform.OS === 'android' && interview !== undefined;
  const allowVideoAudio = allowsInterviewAudio({
    platform: Platform.OS, camera: !!interview, publicStore, stagingBridge: stagingInterviewBridge,
  });
  const interviewAudio = useMemo(() => allowVideoAudio
    ? new Directory(Paths.document, 'recorder-interview-audio') : undefined, [allowVideoAudio]);
  const videos = interview?.videos;
  const librarySummaries = useMemo(() => videos?.length ? [...summaries, ...videos.map(interviewSummary)] : summaries, [summaries, videos]);
  useEffect(() => {
    if (phase === 'idle' && session.getSnapshot().phase === 'idle') releaseAudioClaim();
  }, [phase]);
  const interviewBusy = interview?.retrySave?.busy || (interview?.selected === true && interview.phase !== 'idle');
  const setCapturePhase = session.setPhase;
  const setMessage = session.setMessage;
  const playRequest = useRef(0);
  const sharing = useRef(false);
  const [sharePending, setSharePending] = useState(false);
  const [handoff, dispatchHandoff] = useReducer(handoffReducer, initialHandoff);
  const camera = useRecordCamera({
    interlock: captureInterlock,
    ready: () => destination === 'record' && session.getSnapshot().phase === 'idle' && !session.canRetrySave(),
    beforeOpen: () => {
      parkPlayback();
      dispatchHandoff({ type: 'reset' });
      setMessage('');
    },
    message: setMessage,
  });
  const audioSaved = camera?.audioSaved;
  const canNavigate = !interviewBusy && !camera?.busy && canSwitchDestination(phase);
  const retryAudio = (androidCameraHandoff || !!camera) && session.canRetrySave();
  const library = useRef<LibraryViewHandle>(null);
  const [serviceLabel, setServiceLabel] = useState<string>();
  const [serviceState, setServiceState] = useState<'loading' | 'ready' | 'error'>('loading');
  const player = useAudioPlayer();
  const playback = useAudioPlayerStatus(player);
  // Clear before the old player's deferred release; old cleanup cannot clear a newer binding.
  useLayoutEffect(() => session.bindPlayback(() => player.pause()), [session, player]);
  const [detailUri, setDetailUri] = useState<string>();
  const [videoDetailId, setVideoDetailId] = useState<string>();
  const videoDetail = videos?.find(item => item.id === videoDetailId);
  const [videoAudioDetail, setVideoAudioDetail] = useState<{ clip: InterviewVideo; file: File }>();
  const activeVideoAudio = videoAudioDetail?.file.uri === detailUri ? videoAudioDetail : undefined;
  const [editDetailCopy, setEditDetailCopy] = useState(false);
  const [, refreshDetail] = useReducer((revision: number) => revision + 1, 0);
  const detailRecording = activeVideoAudio ? {
    ...interviewSummary(activeVideoAudio.clip),
    uri: activeVideoAudio.file.uri,
  } : summaries.find(recording => recording.uri === detailUri);
  const detailFile = activeVideoAudio?.file ?? files.find(file => file.uri === detailUri);
  const detailDeletePending = !!detailFile && recordingDeletionPending(detailFile);
  const [playingFile, setPlayingFile] = useState<string>();
  const androidPlayRequested = useRef<{ status: typeof playback; deadline: number } | undefined>(undefined);
  const [androidPlayPending, setAndroidPlayPending] = useState(false);
  const [seekPosition, setSeekPosition] = useState<number>();
  const pendingSeek = useRef<number>(undefined);
  const position = Math.min(seekPosition ?? playback.currentTime, playback.duration);
  const playbackError = (playback as typeof playback & { error?: string | null }).error;
  useEffect(() => {
    if (Platform.OS !== 'android' || !detailUri || detailUri !== playingFile) return;
    if (playbackError) {
      ++playRequest.current;
      androidPlayRequested.current = undefined;
      setAndroidPlayPending(false);
      player.pause();
      setPlayingFile(undefined);
      setMessage('Could not play the recording.');
      return;
    }
    const pending = androidPlayRequested.current;
    if (!androidPlayPending || !pending) return;
    if (playback.playing || (playback.didJustFinish && playback !== pending.status)) {
      androidPlayRequested.current = undefined;
      setAndroidPlayPending(false);
      return;
    }
    // A refused native audio-focus request can return without a status event.
    const timeout = setTimeout(() => {
      if (androidPlayRequested.current !== pending) return;
      ++playRequest.current;
      androidPlayRequested.current = undefined;
      setAndroidPlayPending(false);
      player.pause();
      setMessage('Playback did not start. Try again.');
    }, Math.max(0, pending.deadline - Date.now()));
    return () => clearTimeout(timeout);
  }, [androidPlayPending, detailUri, player, playingFile, playback, playbackError, setMessage]);
  const recorder = session.recorder;
  const lastHandedOffAudio = useRef(0);
  useEffect(() => {
    if (!capture.savedUri || capture.phase !== 'idle' || capture.saveVersion <= lastHandedOffAudio.current) return;
    if (androidCameraHandoff && !session.hasAndroidLibrarySave(capture.saveVersion, capture.savedUri)) return;
    lastHandedOffAudio.current = capture.saveVersion;
    const committed = listRecordings();
    setFiles(committed);
    if (androidCameraHandoff) {
      if (committed.some(file => file.uri === capture.savedUri && file.exists)) {
        dispatchHandoff({ type: 'committed', uri: capture.savedUri });
        setDetailUri(undefined);
        setVideoDetailId(undefined);
        setDestination('library');
        setMessage('Audio saved to Library.');
      } else {
        setMessage('Could not find the saved audio on this device.');
      }
    } else if (audioSaved) {
      dispatchHandoff({ type: 'reset' });
      setMessage('');
      audioSaved();
    } else {
      dispatchHandoff({ type: 'saved', uri: capture.savedUri });
    }
  }, [capture.savedUri, capture.saveVersion, capture.phase, androidCameraHandoff, setMessage, audioSaved, session]);
  const { durationMillis } = useAudioRecorderState(recorder, 500);

  useEffect(() => {
    let current = true;
    void (stagingInterviewBridge ? Promise.resolve('staging' as const) : selectedService())
      .then(id => {
        if (!current) return;
        setServiceLabel(services[id].label);
        setServiceState('ready');
      })
      .catch(() => {
        if (!current) return;
        setServiceLabel(undefined);
        setServiceState('error');
      });
    return () => { current = false; };
  }, [showPro]);

  const currentServiceText = serviceState === 'ready' && serviceLabel
    ? serviceLabel
    : serviceState === 'loading' ? 'Loading…' : 'Unavailable';

  function videoCommitted(clip: InterviewVideo) {
    dispatchHandoff({ type: 'committed', uri: interviewKey(clip.id) });
    setDetailUri(undefined);
    setVideoDetailId(undefined);
    setMessage('Video saved to Library.');
    setDestination('library');
  }

  function navigate(next: RootDestination) {
    if (interviewBusy || camera?.busy || !canSwitchDestination(session.getSnapshot().phase) || next === destination) return;
    camera?.clear();
    interview?.leave();
    dispatchHandoff({ type: 'leave' });
    setDetailUri(undefined);
    setVideoDetailId(undefined);
    setVideoAudioDetail(undefined);
    setDestination(next);
    setMessage('');
  }

  function openRecording(uri: string, existingFile?: File) {
    if (session.getSnapshot().phase !== 'idle') return;
    setVideoAudioDetail(undefined);
    const clip = videos?.find(item => interviewKey(item.id) === uri);
    if (clip) {
      parkPlayback();
      dispatchHandoff({ type: 'leave' });
      setDetailUri(undefined);
      setMessage('');
      setVideoDetailId(clip.id);
      return;
    }
    setVideoDetailId(undefined);
    const file = existingFile ?? files.find(file => file.uri === uri && file.exists);
    if (!file) {
      setFiles(listRecordings());
      setMessage('This recording is no longer available on this device.');
      return;
    }
    dispatchHandoff({ type: 'leave' });
    setMessage('');
    setDetailUri(uri);
    setEditDetailCopy(false);
    if (Platform.OS !== 'web' && playingFile !== uri && !recordingDeletionPending(file)) {
      ++playRequest.current;
      try {
        preparePlayback(file);
      } catch {
        setMessage('Could not load the recording.');
      }
    }
  }

  function closeRecording() {
    ++playRequest.current;
    pausePlayback();
    pendingSeek.current = undefined;
    setSeekPosition(undefined);
    setDetailUri(undefined);
    setVideoAudioDetail(undefined);
    if (activeVideoAudio) setVideoDetailId(activeVideoAudio.clip.id);
    setMessage('');
  }

  function viewSavedRecording() {
    if (session.getSnapshot().phase !== 'idle' || !handoff.savedUri) return;
    if (!files.some(file => file.uri === handoff.savedUri && file.exists)) {
      dispatchHandoff({ type: 'reset' });
      setMessage('This recording is no longer available on this device.');
      return;
    }
    dispatchHandoff({ type: 'view' });
    setMessage('');
    setDestination('library');
  }

  // A navigation request is not a committed screen. Keep the process-owned
  // result pending until the destination mounted with that exact recording.
  // A replacement screen can still pick it up if the old render was aborted.
  useEffect(() => {
    const uri = handoff.request?.uri;
    if (!androidCameraHandoff || destination !== 'library' || !uri || !library.current
        || interview?.selected || !librarySummaries.some(item => item.uri === uri)) return;
    if (uri === capture.savedUri) {
      session.claimAndroidLibrarySave(capture.saveVersion, uri);
    } else {
      const saved = videos?.find(item => interviewKey(item.id) === uri);
      if (saved && !saved.originalVideoBytes) interview?.acknowledgeCommit?.(saved.id);
    }
  }, [androidCameraHandoff, destination, handoff.request, librarySummaries, capture.savedUri,
    capture.saveVersion, capture.phase, session, videos, interview]);

  useEffect(() => {
    const request = handoff.request;
    if (destination !== 'library' || !request || request.located) return;
    return locateRecording(() => {
      if (!library.current?.locateRecording(request.uri)) return false;
      dispatchHandoff({ type: 'located', id: request.id });
      return true;
    }, () => {
      dispatchHandoff({ type: 'expire', id: request.id });
      setMessage('Find your saved recording by its date and time in Library.');
    });
  }, [destination, librarySummaries, handoff.request]);

  useEffect(() => {
    const request = handoff.request;
    // The copy opens in detail first. Keep its highlight until Library is visible.
    if (!request?.located || videoDetailId || detailUri) return;
    const timer = setTimeout(() => dispatchHandoff({ type: 'expire', id: request.id }), 5000);
    return () => clearTimeout(timer);
  }, [handoff.request, videoDetailId, detailUri]);


  async function copyForTranscript(source: File, plainRevision?: string) {
    if (!recordings || !source.exists || !source.size) throw new Error('Audio unavailable');
    const name = `Import-${Date.now()}-${randomUUID()}.m4a`;
    const copy = new File(recordings, name);
    const temporary = new File(recordings, name + '.pending');
    const label = new File(recordings, name + '.name');
    const sidecars = [label];
    try {
      await source.copy(temporary);
      if (temporary.size !== source.size) throw new Error('Incomplete audio copy');
      await label.write(recordingLabel(source) + ' · ' + (plainRevision === undefined ? new Date().toLocaleTimeString() : 'Plain-text copy'));
      if (plainRevision !== undefined) {
        for (const suffix of ['.original.txt', '.speakers.json']) {
          const existing = new File(source.parentDirectory, source.name + suffix);
          if (suffix === '.speakers.json' && !existing.exists) continue;
          const copied = new File(recordings, name + suffix);
          sidecars.push(copied);
          await existing.copy(copied);
        }
        const edited = new File(recordings, name + '.revision.txt');
        sidecars.push(edited);
        await edited.write(plainRevision);
      }
      const subtitleOffset = await copySubtitleOffset(source, copy);
      if (subtitleOffset) sidecars.push(subtitleOffset);
      await temporary.move(copy);
    } catch (error) {
      if (temporary.exists) temporary.delete();
      if (!copy.exists) for (const file of sidecars) if (file.exists) file.delete();
      throw error;
    }
    setFiles(listRecordings());
    openRecording(copy.uri, copy);
    setEditDetailCopy(plainRevision !== undefined);
  }

  async function importAudio() {
    if (!recordings || session.getSnapshot().phase !== 'idle') return;
    const result = await importLibraryMedia({
      attempt: importAttempt, pick: () => pickNativeImport(recordings), uuid: randomUUID,
      setBusy(busy) {
        setCapturePhase(busy ? 'importing' : 'idle');
        if (busy) {
          dispatchHandoff({ type: 'reset' });
          setMessage('');
        }
      },
    });
    if (!result) return;
    if (result.kind === 'saved') {
      try { setFiles(listRecordings()); }
      catch { setMessage('Audio imported. Reopen Library to refresh the list.'); return; }
    }
    setMessage(result.message);
  }

  async function importVideo() {
    if (!recordings || !interview?.importVideo || session.getSnapshot().phase !== 'idle' || importAttempt.current) return;
    const controller = new AbortController();
    importAttempt.current = controller;
    setCapturePhase('importing');
    setMessage('');
    dispatchHandoff({ type: 'reset' });
    let selection: Awaited<ReturnType<typeof pickNativeImport>>;
    try {
      selection = await pickNativeImport(recordings, true);
      if (!selection || controller.signal.aborted) return;
      if (!/\.(mp4|mov)$/i.test(selection.name) || !selection.media.size) {
        setMessage('Choose a playable MP4 or MOV video.');
        return;
      }
      // The picker has already copied the file. The private move is the commit point.
      setSavingVideo(true);
      const clip = await interview.importVideo(selection.cacheName, selection.name);
      if (!clip) {
        setMessage('Could not open this video. Choose a playable MP4 or MOV.');
        return;
      }
      parkPlayback();
      setVideoDetailId(clip.id);
    } catch {
      if (!controller.signal.aborted) setMessage('Could not import the video. Check available storage and try again.');
    } finally {
      try { selection?.dispose?.(); } catch { /* The picker copy may already have moved. */ }
      importAttempt.current = null;
      setSavingVideo(false);
      setCapturePhase('idle');
    }
  }

  async function prepareInterviewAudio(clip: InterviewVideo, source: string) {
    if (!interviewAudio || clip.hasAudio === false || (stagingInterviewBridge && !gatewayAvailable('staging'))) {
      throw new Error('Audio transcription is not available for this recording.');
    }
    if (session.getSnapshot().phase !== 'idle' || importAttempt.current) return;
    const name = interviewAudioFilename(clip.id);
    const file = new File(interviewAudio, name);
    const controller = new AbortController();
    importAttempt.current = controller;
    setCapturePhase('importing');
    try {
      const video = new File(source);
      if (video.name !== clip.id || !video.exists) throw new Error('This local video is not available.');
      // Reuse one derivative and speech operation on reopening. The MP4 branch only reads
      // the original and commits the AAC plus its movie-time offset before opening Transcript.
      if (recordingDeletionPending(file)) throw new Error('Finish deleting this recording first.');
      if (!file.exists) {
        if (interview?.prepareSavedAudio) {
          // Native pass-through keeps large, app-owned camera movies out of JS memory.
          const uri = await interview.prepareSavedAudio(clip.id);
          if (!uri || !file.exists) throw new Error('Could not prepare audio from this recording.');
        } else {
          await extractInterviewAudio(video, clip.id, interviewAudio, name, controller.signal);
        }
      }
      controller.signal.throwIfAborted();
      if (!file.size) throw new Error('The audio track is empty.');
    } catch (error) {
      if (controller.signal.aborted) return;
      throw new Error(error instanceof Error && ['This local video is not available.',
        'Finish deleting this recording first.', 'Could not prepare audio from this recording.'].includes(error.message)
        ? error.message : subtitleMediaMessage(error));
    } finally {
      importAttempt.current = null;
      setCapturePhase('idle');
    }
    openRecording(file.uri, file);
    setVideoAudioDetail({ clip, file });
  }

  async function shareAudio(file: File, label: string) {
    if (!recordings || sharing.current || session.getSnapshot().phase !== 'idle') return;
    sharing.current = true;
    setSharePending(true);
    setMessage('');
    try {
      const result = await shareRecording(file, label);
      if (result === 'missing') setMessage('This recording is unavailable on this device.');
      if (result === 'unavailable') setMessage('Audio sharing is unavailable on this device.');
      if (result === 'no-space') setMessage('Free up storage to share a copy of this recording.');
      if (result === 'failed') setMessage('Could not share the audio. Check available storage and try again.');
    } finally {
      sharing.current = false;
      setSharePending(false);
    }
  }

  async function removeRecording(file: File, label: string) {
    if (!recordings || sharing.current || session.getSnapshot().phase !== 'idle') return;
    ++playRequest.current;
    pausePlayback();
    setCapturePhase('deleting');
    setMessage('');
    try {
      await deleteLocalRecording(file, recordings, label);
      closeRecording();
      setMessage('Recording deleted from this device.');
    } catch {
      setMessage('Could not finish deleting this recording. Try again.');
    } finally {
      setFiles(listRecordings());
      setCapturePhase('idle');
    }
  }

  function releaseAudioClaim() {
    if (audioClaim.current === null) return;
    captureInterlock.release(audioClaim.current);
    audioClaim.current = null;
  }

  async function start() {
    if (session.getSnapshot().phase !== 'idle') return;
    const acquired = captureInterlock.tryClaim();
    if (acquired === null) return;
    audioClaim.current = acquired;
    camera?.clear();
    dispatchHandoff({ type: 'reset' });
    ++playRequest.current;
    cancelAndroidPlayRequest();
    try { await session.start(); }
    finally { if (session.getSnapshot().phase === 'idle') releaseAudioClaim(); }
  }

  async function stop() {
    try { await session.stop(); }
    finally { if (session.getSnapshot().phase === 'idle') releaseAudioClaim(); }
  }

  async function retryAudioSave() {
    const owned = captureInterlock.tryClaim();
    if (owned === null) return;
    audioClaim.current = owned;
    try { await session.retryLastSave(); }
    finally { if (session.getSnapshot().phase === 'idle') releaseAudioClaim(); }
  }

  function cancelAndroidPlayRequest() {
    androidPlayRequested.current = undefined;
    setAndroidPlayPending(false);
  }

  function pausePlayback() {
    cancelAndroidPlayRequest();
    player.pause();
  }

  function parkPlayback() {
    ++playRequest.current;
    pausePlayback();
  }

  useEffect(() => {
    if (detailDeletePending) parkPlayback();
  }, [detailDeletePending]);

  function preparePlayback(file: File) {
    pausePlayback();
    pendingSeek.current = undefined;
    setSeekPosition(undefined);
    player.replace(file.uri);
    setPlayingFile(file.uri);
  }

  async function togglePlayback(file: File) {
    if (session.getSnapshot().phase !== 'idle') return;
    const request = ++playRequest.current;
    try {
      if (playingFile === file.uri) {
        const shouldPause = Platform.OS === 'android'
          ? androidPlayRequested.current || playback.playing : player.playing;
        if (shouldPause) {
          pausePlayback();
          return;
        }
      } else {
        preparePlayback(file);
      }
      if (Platform.OS === 'android') {
        // Native can defer Play until focus is granted. A second tap cancels that request.
        androidPlayRequested.current = { status: playback, deadline: Date.now() + 5000 };
        setAndroidPlayPending(true);
      }
      if (playingFile === file.uri && player.duration > 0 && player.currentTime >= player.duration) {
        await player.seekTo(0);
      }
      if (request !== playRequest.current || session.getSnapshot().phase !== 'idle') return;
      player.play();
    } catch {
      if (request !== playRequest.current) return;
      cancelAndroidPlayRequest();
      setMessage('Could not play the recording.');
    }
  }

  async function finishSeek() {
    if (session.getSnapshot().phase !== 'idle') return;
    const target = pendingSeek.current;
    if (target === undefined) return;
    pendingSeek.current = undefined;
    try {
      await player.seekTo(target);
    } catch {
      setMessage('Could not seek in the recording.');
    } finally {
      if (pendingSeek.current === undefined) setSeekPosition(undefined);
    }
  }

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (interview?.selected) { interview.back(); return true; }
      if (!canNavigate) return true;
      if (destination === 'record') return false;
      navigate('record');
      return true;
    });
    return () => subscription.remove();
  }, [destination, phase, canNavigate, interview]);

  const showSavedFeedback = !androidCameraHandoff && hasSavedFeedback(phase, handoff.savedUri, message);
  const positiveNotice = showSavedFeedback || message === 'Audio saved to Library.' || message === 'Video saved to Library.'
    || message === importSaved
    || message === 'Recording deleted from this device.';
  const detailOwnsPlayer = detailUri !== undefined && playingFile === detailUri;
  const seek = detailOwnsPlayer && playback.isLoaded && playback.duration > 0 ? {
    max: playback.duration,
    value: position,
    onValueChange: (value: number) => {
      pendingSeek.current = value;
      setSeekPosition(value);
    },
    onValueChangeFinished: finishSeek,
  } : undefined;
  function seekToTime(seconds: number) {
    if (!seek) return;
    seek.onValueChange(seconds);
    void finishSeek();
  }
  const libraryImport = libraryImportAction(phase, !recordings, importAudio, () => importAttempt.current?.abort());
  const videoImport = !!interview?.importVideo;
  const emptyLibraryImport = !videoImport && Platform.OS === 'ios' && librarySummaries.length === 0;
  const deletingDetail = phase === 'deleting';
  const closeDeletionRecovery = () => { if (!deletingDetail) closeRecording(); };

  // Keep the camera surface in the activity window, not behind app chrome or inside a scroll view.
  if (interview?.selected) return interview.immersive;

  return (
    <RootShell selected={destination} onSelect={navigate} enabled={canNavigate}
      libraryImport={videoImport || emptyLibraryImport ? undefined : libraryImport}>
      {destination === 'library' && videoImport ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: spacing.lg, gap: spacing.sm, paddingBottom: spacing.sm }}>
          <ActionButton title={savingVideo ? 'Saving video…' : libraryImport.label} variant="outlined" fullWidth={false}
            disabled={savingVideo || libraryImport.disabled} onPress={libraryImport.onPress} />
          {!libraryImport.importing && <ActionButton title="Import video" variant="outlined" fullWidth={false}
            disabled={libraryImport.disabled} onPress={importVideo} />}
        </View>
      ) : null}
      {destination === 'library' && interview?.error ?
        <Text accessibilityRole="alert" style={[typography.body, { color: palette.onErrorContainer, padding: spacing.md }]}>
          {interview.error}
        </Text> : null}
      {destination === 'library' && interview?.retrySave ?
        <View style={{ padding: spacing.md, gap: spacing.sm }}>
          <Text style={[typography.body, { color: palette.onSurface }]}>A camera recording is waiting to be saved.</Text>
          <ActionButton title={interview.retrySave.busy ? 'Saving video…' : 'Retry saving video'} variant="tonal"
            disabled={phase !== 'idle' || interview.retrySave.busy} onPress={interview.retrySave.run} />
        </View> : null}
      {videoDetail && interview ? interview.detail(videoDetail, () => setVideoDetailId(undefined),
        copy => {
          setVideoDetailId(copy.id);
          dispatchHandoff({ type: 'committed', uri: interviewKey(copy.id) });
        }, interviewAudio ? prepareInterviewAudio : undefined) : null}
      {detailRecording && detailFile ? detailDeletePending || deletingDetail ? (
        <Modal onRequestClose={closeDeletionRecovery}>
          <DetailShell title={detailRecording.label} compactBack compactRecording backLabel="Back to Library"
            onBack={closeDeletionRecovery} backDisabled={deletingDetail}>
            <ScrollView contentContainerStyle={{ paddingHorizontal: spacing.xl, paddingVertical: spacing.md, gap: spacing.md }}>
              <Text style={[typography.dayLabel, { color: palette.secondary }]}>{recordingProvenance(detailRecording)}</Text>
              <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onSurface }]}>
                {deletingDetail ? 'Deleting recording…' : message || 'Finish deleting this recording from this device.'}
              </Text>
              <RecordingDeleteAction label={detailRecording.label} disabled={phase !== 'idle' || sharePending}
                onDelete={() => { void removeRecording(detailFile, detailRecording.label); }} />
            </ScrollView>
          </DetailShell>
        </Modal>
      ) : <Transcript
        key={`recording:${detailUri}`}
        recording={detailFile}
        recordingTitle={detailRecording.label}
        recordingSummary={detailRecording}
        editCopy={editDetailCopy}
        backLabel={activeVideoAudio ? 'Back to video' : 'Back to Library'}
        onClose={closeRecording}
        onDeletionPending={refreshDetail}
        onCopyRecording={activeVideoAudio ? undefined : text => copyForTranscript(detailFile, text)}
        workspace={{
          clip: activeVideoAudio?.clip,
          player: <CompactRecordingPlayer title={detailRecording.label} seek={seek}
            duration={detailRecording.durationSeconds} playing={detailOwnsPlayer && (playback.playing || androidPlayPending)}
            disabled={phase !== 'idle'} onToggle={() => { void togglePlayback(detailFile); }} />,
          duration: seek?.max, seekTo: seek ? seekToTime : undefined, pause: parkPlayback,
          disabled: phase !== 'idle', message,
          share: { label: 'Share audio', disabled: sharePending, onPress: () => { void shareAudio(detailFile, detailRecording.label); } },
          remove: activeVideoAudio ? undefined : () => { void removeRecording(detailFile, detailRecording.label); },
        }}
      /> : null}
      {!publicStore && !stagingInterviewBridge && showPro ? <ProSettings onClose={() => setShowPro(false)} /> : null}
      {phase === 'recording' && destination !== 'record' ? <View style={[styles.recordingBanner, { backgroundColor: palette.liveContainer, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.outlineVariant }]}>
        <View style={{ flex: 1 }}>
          <Text accessibilityLiveRegion="polite" style={{ color: palette.onLiveContainer, fontWeight: '700', fontVariant: ['tabular-nums'] }}>Recording · {formatRecordingTime(durationMillis / 1000)}</Text>
        </View>
        <ActionButton title="Return" fullWidth={false} variant="text" onPress={() => navigate('record')} />
      </View> : null}
      {message && destination !== 'record' && !detailRecording ? <View style={[styles.notice, { backgroundColor: positiveNotice ? palette.inverseSurface : palette.errorContainer }]}>
        <Text accessibilityLiveRegion="polite" selectable style={{ color: positiveNotice ? palette.inverseOnSurface : palette.onErrorContainer }}>{message}</Text>
        {showSavedFeedback ? <ActionButton title="View in Library" variant="tonal"
          fullWidth={false} onPress={viewSavedRecording} /> : null}
      </View> : null}
      {destination === 'record' ? <RecordView
        phase={phase}
        message={message}
        durationMillis={durationMillis}
        savedUri={androidCameraHandoff ? undefined : handoff.savedUri}
        savedRecording={androidCameraHandoff ? undefined : summaries.find(item => item.uri === handoff.savedUri)}
        cameraHome={phase === 'idle' && !retryAudio ? camera?.home : undefined}
        readyAccessory={retryAudio
          ? <ActionButton title="Retry save" onPress={retryAudioSave} />
          : interview?.readyAccessory}
        recordDisabled={retryAudio || camera?.busy}
        onPressRecord={phase === 'recording' ? stop : start}
        onViewInLibrary={viewSavedRecording}
      /> : destination === 'settings' ? Platform.OS !== 'web' ? (
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}>
          <View style={[styles.iosGroup, { backgroundColor: palette.surfaceContainerLow, borderColor: palette.outlineVariant }]}>
            {publicStore || stagingInterviewBridge ? (
              <View style={{ paddingHorizontal: spacing.lg, paddingVertical: spacing.md, gap: spacing.xs }}>
                <Text accessibilityRole="header" style={[typography.body, { color: palette.text, fontWeight: '600' }]}>Transcription service</Text>
                <Text style={[typography.body, { color: palette.muted }]}>{currentServiceText}</Text>
              </View>
            ) : (
              <>
                <DeviceVoiceSettings recordings={summaries} busy={phase !== 'idle' || showPro} key={String(showPro)} onOpen={() => { ++playRequest.current; pausePlayback(); }} />
                <SettingsRow title="Transcription service" value={currentServiceText} disclosure
                  disabled={phase !== 'idle'} onPress={() => setShowPro(true)} />
              </>
            )}
          </View>
          {publicStore ? (
              <Text style={[typography.dayLabel, { color: palette.muted, paddingHorizontal: spacing.lg }]}>
                InnoSage processes audio only when you choose to transcribe a recording. The original recording remains on this phone.
              </Text>
          ) : null}
          {publicStore || gatewayAvailable('production') ? <GuestErasureSettings disabled={phase !== 'idle'} /> : null}
        </ScrollView>
      ) : <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}>
        <Text accessibilityRole="header" style={[typography.title, { color: palette.text }]}>Services and access</Text>
        <Text style={[styles.copy, { color: palette.muted }]}>Recordings and saved results stay on this device. Services are used only when you request transcription or a summary.</Text>
        <View style={[styles.valueCard, { backgroundColor: palette.surface }]}>
          <Text style={[styles.cardTitle, { color: palette.text }]}>Transcription service</Text>
          <Text style={[styles.support, { color: palette.muted }]}>{currentServiceText}</Text>
          <Text style={[styles.support, { color: palette.muted }]}>Choose the service for new transcriptions. Existing jobs keep the service they started with.</Text>
          <ActionButton title="Choose service and manage keys" variant="primary" disabled={phase !== 'idle'} onPress={() => setShowPro(true)} />
        </View>
      </ScrollView> : <LibraryView
        ref={library}
        recordings={librarySummaries}
        importAction={emptyLibraryImport ? libraryImport : undefined}
        phase={phase}
        highlightedUri={handoff.request?.located ? handoff.request.uri : undefined}
        onOpenRecording={openRecording}
      />}
    </RootShell>
  );
}

export default function App() {
  const scheme = useColorScheme();
  const mode = scheme === 'dark' ? 'dark' : 'light';
  return <SafeAreaProvider><ThemeProvider mode={mode}><RecorderScreen /></ThemeProvider></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  copy: { fontSize: 16, lineHeight: 24 },
  support: { fontSize: 14, lineHeight: 21 },
  cardTitle: { fontSize: 17, lineHeight: 24, fontWeight: '600' },
  valueCard: { padding: 20, gap: 12, borderRadius: 24 },
  iosGroup: { borderRadius: 12, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  recordingBanner: { paddingHorizontal: 20, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 8 },
  notice: { padding: 16, gap: 8 },
});
