import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import type { File } from 'expo-file-system';
import { audioShareFilename } from './audioShareFilename';
import { openBrowserRecording } from './browserRecording.web';
import { downloadSelection, downloadVideos } from './videoDownload.web';
import { SmallerVideo, VideoPreview, videoSize } from './ui/SmallerVideo.web';
import { boundAudioMessage, makeVerifiedAudioRecoveryCopy, prepareImportedAudio } from './importedVideoAudio.web';
import { MissingSessionSource, finishFollowUp, canTranscribeVideoAudio, canUseSavedAudio, readMeetingEntry, recordingPrefix, unverifiedVideoAudio, type VideoSources } from './meetingLibrary.web';
import { runRecordingSubmit } from './recordingSubmit.web';
import type { LocalAudioCopy } from './localAudioRecoveryPolicy';
import { Transcript } from './Transcript';
import { ActionButton } from './ui/ActionButton';
import { WebRecordingDetailShell, WebRecordingTabs, WebVideoPreview } from './ui/web-recording-detail.web';
import { RecordingDeleteAction } from './ui/RecordingDeleteAction';
import type { RecordingSummary } from './ui/recording-display';
import { CompactRecordingPlayer, recordingProvenance, type RecordingWorkspace, type WebRecordingPresentation } from './ui/recording-workspace';
import { useSavedMedia } from './useSavedMedia.web';
import { useTheme } from './ui/theme';

type WebRecordingShare = RecordingWorkspace['share'];

function usableDuration(seconds?: number) {
  return seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export function downloadRecordingBlob(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try { link.click(); }
  finally { link.remove(); }
}

type DetailProps = {
  recording: RecordingSummary; disabled: boolean; deleting: boolean; message: string; editCopy?: boolean;
  onContinue: () => void;
  onBack: () => void; onCopy: (file: File, revision?: string) => Promise<void>; onDelete: () => void;
  registerNavigation: WebRecordingPresentation['registerNavigation'];
  onVideoSaved(uri: string): Promise<void>;
  onLibraryRefresh(): Promise<void>;
};

export function BrowserRecordingDetail(props: DetailProps) {
  const { recording } = props;
  return recording.videoKind && recording.uri.startsWith(recordingPrefix + 'Import-')
    ? <ImportedVideoDetail {...props} /> : <RecordingDetail {...props} />;
}

// Imported videos play their embedded sound against the movie clock. Local
// audio preparation belongs to the explicit submission, never to playback.
function ImportedVideoDetail({ recording, disabled, deleting, message, onBack, onCopy, onDelete, onVideoSaved,
  onLibraryRefresh, registerNavigation }: DetailProps) {
  const [entry, setEntry] = useState<Awaited<ReturnType<typeof readMeetingEntry>>>();
  const [file, setFile] = useState<File>();
  const [error, setError] = useState('');
  const [audioNotice, setAudioNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [audioPreparing, setAudioPreparing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const player = useRef<HTMLVideoElement>(null);
  const audioRepair = useRef<AbortController | undefined>(undefined);
  const locked = disabled || deleting || busy || audioPreparing;
  const backLabel = 'Back to Library';
  const source = entry?.videos?.camera;
  function pause() { player.current?.pause(); }
  const savedMedia = useSavedMedia(recording.uri, onBack, pause, setError);
  useEffect(() => () => {
    const controller = audioRepair.current;
    audioRepair.current = undefined;
    controller?.abort();
  }, []);
  useEffect(() => {
    if (!file) return registerNavigation({
      canSwitch: () => !locked, backLabel, backDisabled: locked,
      back: () => { if (!locked) onBack(); },
    });
  });
  useEffect(() => {
    let current = true;
    void Promise.all([readMeetingEntry(recording.uri, { playback: true }), openBrowserRecording(recording.uri)])
      .then(([saved, local]) => {
        if (!saved.videos?.camera?.size) throw Error();
        if (current) { savedMedia.bind(saved); setEntry(saved); setFile(local); }
      }).catch(() => { if (current) setError('Could not open the saved video.'); });
    return () => { current = false; };
  }, [recording.uri, attempt]);
  if (!source || !file || !entry) return <WebRecordingDetailShell title={recording.label} backLabel={backLabel}
    backDisabled={locked} onBack={onBack}>
    {error ? <div className="recorder-imported-video">
      <div role="alert">{error}</div>
      <ActionButton title="Try again" onPress={() => { setError(''); setAttempt(value => value + 1); }} />
      <RecordingDeleteAction label={recording.label} disabled={locked} onDelete={onDelete} />
    </div> : <ActivityIndicator accessibilityLabel="Opening saved video" />}
  </WebRecordingDetailShell>;

  function download(name: string, blob: Blob) {
    setError('');
    void downloadSelection(name, [[name, blob]], savedMedia.handoff()).catch(() => setError('Download failed. Please try again.'));
  }
  const verifiedAudio = canUseSavedAudio(entry);
  async function repairAudio(operation: { id?: string; blocked: boolean; copy?: LocalAudioCopy }) {
    if (!entry || locked || (operation.blocked && !operation.copy) || audioRepair.current) return;
    const controller = new AbortController();
    audioRepair.current = controller;
    setAudioPreparing(true);
    setError('');
    setAudioNotice('');
    pause();
    try {
      if (operation.copy) {
        // A fresh local row is the only safe route for an already-bound upload.
        // The UI does not open or transcribe the copy on the user's behalf.
        const copy = await makeVerifiedAudioRecoveryCopy(recording.uri, controller.signal);
        await onLibraryRefresh().catch(() => {});
        if (!controller.signal.aborted) setAudioNotice(copy.label + ' is saved in Library. Your previous transcription was not changed.');
        return;
      }
      const held = await runRecordingSubmit('transcription.' + entry.name, operation.id, async () => {
        const prepared = await prepareImportedAudio(recording.uri, controller.signal);
        const local = await openBrowserRecording(recording.uri);
        controller.signal.throwIfAborted();
        savedMedia.bind(prepared);
        setEntry(prepared);
        setFile(local);
      });
      if (!held && !controller.signal.aborted) setError(boundAudioMessage);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not prepare audio on this device.');
    } finally {
      if (audioRepair.current === controller) {
        audioRepair.current = undefined;
        setAudioPreparing(false);
      }
    }
  }
  const preview = <div className="recorder-imported-video">
    <VideoPreview file={source} player={player} />
    <div role="status">{entry.originalVideoBytes
      ? videoSize(entry.originalVideoBytes) + ' → ' + videoSize(source.size) + ' · ' + Math.round((1 - source.size / entry.originalVideoBytes) * 100) + '% smaller'
      : 'Original ' + recording.label.split('.').pop()?.toUpperCase() + ' · ' + videoSize(source.size)}</div>
  </div>;
  return <Transcript recording={file} recordingTitle={recording.label} recordingSummary={recording}
    onClose={onBack} backLabel={backLabel} onCopyRecording={verifiedAudio ? onCopy : undefined}
    audioSubmissionBlocked={locked} workspace={{
      player: preview, pause, duration: entry.audioDurationMillis ? entry.audioDurationMillis / 1000 : recording.durationSeconds,
      seekTo: time => {
        const video = player.current;
        if (video && Number.isFinite(video.duration)) {
          video.currentTime = Math.max(0, Math.min(video.duration, time + (entry.subtitleOffsetMs ?? 0) / 1000));
        }
      },
      share: { label: entry.originalVideoBytes ? 'Download smaller MP4' : 'Download original', icon: 'download', disabled: locked, onPress: () => download(recording.label, source) },
      remove: () => { pause(); onDelete(); }, disabled: locked, message: message || error,
      web: {
        registerNavigation, handoff: savedMedia.handoff,
        audioNeedsProof: !verifiedAudio,
        async prepareAudio(signal, resumeBoundAudio) {
          pause();
          const prepared = await prepareImportedAudio(recording.uri, signal, resumeBoundAudio);
          signal.throwIfAborted();
          savedMedia.bind(prepared);
          setEntry(prepared);
          return openBrowserRecording(recording.uri);
        },
        renderTabs: props => <WebRecordingTabs {...props} />,
        renderDetail: props => <WebRecordingDetailShell {...props}
          videoActions={<>
            <SmallerVideo sourceUri={recording.uri} source={source} title={recording.label} duration={recording.durationSeconds}
              disabled={props.workspaceHeader?.share.disabled} pause={pause} onBusy={setBusy} onSaved={onVideoSaved} />
            {verifiedAudio ? <ActionButton title="Download audio" variant="outlined" icon="download"
              fullWidth={false} disabled={props.workspaceHeader?.share.disabled}
              onPress={() => download(recording.label.replace(/\.[^.]+$/, '.m4a'), entry.content)} />
              : props.localAudioOperation && (entry.content.size > 0 || props.localAudioOperation.copy) ? <>
                <p>{props.localAudioOperation.copy === 'reserved'
                  ? 'This reserved transcription cannot resume with verified audio. Create a local copy instead; nothing is uploaded.'
                  : props.localAudioOperation.copy === 'unconfirmed'
                    ? 'The app cannot verify whether the earlier submission succeeded. Create a local copy without changing that submission or uploading anything.'
                    : props.localAudioOperation.blocked ? boundAudioMessage : unverifiedVideoAudio}</p>
                {audioPreparing ? <ActionButton title="Cancel audio preparation" variant="outlined" fullWidth={false}
                  onPress={() => audioRepair.current?.abort()} />
                  : <ActionButton title={props.localAudioOperation.copy ? 'Create verified audio copy' : 'Prepare audio for export'}
                    variant="outlined" fullWidth={false}
                    disabled={props.workspaceHeader?.share.disabled ||
                      (props.localAudioOperation.blocked && !props.localAudioOperation.copy)}
                    onPress={() => { if (props.localAudioOperation) void repairAudio(props.localAudioOperation); }} />}
                {audioNotice ? <p role="status">{audioNotice}</p> : null}
              </> : null}
          </>} />,
      },
    }} />;
}

function RecordingDetail({ recording, onContinue, onLibraryRefresh, disabled, deleting, message, editCopy, onBack, onCopy, onDelete, onVideoSaved, registerNavigation }: DetailProps) {
  const { palette, spacing, typography } = useTheme();
  const [file, setFile] = useState<File>();
  const [fileError, setFileError] = useState('');
  const [sessions, setSessions] = useState<RecordingWorkspace['sessions']>();
  const [unfinished, setUnfinished] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [fileAttempt, setFileAttempt] = useState(0);
  const [audioAttempt, setAudioAttempt] = useState(0);
  const [position, setPosition] = useState(0);
  const [mediaDuration, setMediaDuration] = useState<number>();
  const [mediaReady, setMediaReady] = useState(false);
  const [audioUnavailable, setAudioUnavailable] = useState(false);
  const [audioVerified, setAudioVerified] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [downloadUrl, setDownloadUrl] = useState<string>();
  const [video, setVideo] = useState<{ name: string; sources: VideoSources; audio: HTMLAudioElement }>();
  const [downloading, setDownloading] = useState(false);
  const [converting, setConverting] = useState(false);
  const [shareError, setShareError] = useState('');
  const original = useRef<Blob | null>(null);
  const audio = useRef<HTMLAudioElement | undefined>(undefined);
  const [storageNotice, setStorageNotice] = useState('');
  const saved = useSavedMedia(recording.uri, onBack, () => audio.current?.pause(), setStorageNotice);
  const seekValue = useRef(0);
  const title = recording.label;
  // A browser copy keeps the imported display name and no capture time,
  // but its local URI starts with Recording- rather than Import-.
  const extracted = /\.(mov|mp4|m4v)$/i.test(title) && /\.m4a$/i.test(recording.uri)
    && (recording.recordedAt === undefined || recording.uri.startsWith('recorder-local:/recordings/Import-'));

  useEffect(() => {
    let current = true;
    void (async () => {
      const entry = await readMeetingEntry(recording.uri, { playback: true });
      const timeline = entry.timeline;
      if (timeline && timeline.takes[0]?.id !== entry.name) throw new Error('Invalid recording owner.');
      const files = await Promise.all((timeline?.takes.map(take => recordingPrefix + take.id) ?? [recording.uri])
        .map(async (uri, index) => {
          try { return await openBrowserRecording(uri, entry.name); }
          catch (error) {
            if (index > 0 && error instanceof MissingSessionSource) return undefined;
            throw error;
          }
        }));
      if (!current) return;
      setUnfinished(entry.pending?.take.name);
      setSessions(timeline && { timeline, files });
      setFile(files[0]);
    })().catch(error => {
      if (current) setFileError(error instanceof Error ? error.message : 'Could not open this recording for transcription.');
    });
    return () => { current = false; };
  }, [recording.uri, fileAttempt]);

  useEffect(() => {
    let current = true;
    let url: string | undefined;
    let embeddedUrl: string | undefined;
    let standaloneFailed = false;
    const verification = new AbortController();
    const mixes: Blob[] = [];
    const player = new Audio();
    audio.current = player;
    player.preload = 'metadata';
    // Embedded mixes are for local playback only. Never pass a video Blob
    // to the transcript workspace, even when the standalone audio is damaged.
    const nextMix = () => {
      const mix = mixes.shift();
      if (!mix) return false;
      if (embeddedUrl) URL.revokeObjectURL(embeddedUrl);
      embeddedUrl = URL.createObjectURL(mix);
      player.src = embeddedUrl;
      setMediaError('');
      setMediaReady(false);
      setMediaDuration(undefined);
      return true;
    };
    const readDuration = () => {
      const length = usableDuration(player.duration);
      // Some older takes stopped writing standalone audio when the last mic
      // was muted. Use the embedded mix for playback to retain the silent tail.
      if (!embeddedUrl && player.paused && !player.currentTime && length && recording.durationSeconds &&
          length + 0.25 < recording.durationSeconds && nextMix()) return;
      setMediaDuration(length);
    };
    const ready = () => {
      setMediaReady(true);
      readDuration();
    };
    player.ondurationchange = readDuration;
    player.onloadedmetadata = player.oncanplay = ready;
    player.ontimeupdate = () => {
      if (Number.isFinite(player.currentTime)) setPosition(player.currentTime);
    };
    player.onplay = () => setPlaying(true);
    player.onplaying = () => {
      ready();
      setPlaying(true);
    };
    player.onpause = player.onended = () => setPlaying(false);
    player.onerror = () => {
      setPlaying(false);
      if (!embeddedUrl && recording.videoKind) {
        standaloneFailed = true;
        setAudioUnavailable(true);
      }
      if (nextMix()) return;
      // A short but decodable standalone track is still useful if both
      // embedded mixes fail. Never retry a corrupt sidecar in a loop.
      if (embeddedUrl && url && !standaloneFailed) {
        URL.revokeObjectURL(embeddedUrl);
        embeddedUrl = undefined;
        player.src = url;
        return;
      }
      setMediaError('This browser could not play the audio. Download it to play in another app.');
    };
    setVideo(undefined);
    void readMeetingEntry(recording.uri, { playback: true }).then(entry => {
      if (!current) return;
      saved.bind(entry);
      const { content: blob, videos, name } = entry;
      if (videos) {
        setVideo({ sources: videos, name, audio: player });
        for (const source of [videos.camera, videos.screen]) {
          if (source instanceof Blob && source.size) mixes.push(source);
        }
      }
      original.current = blob;
      url = URL.createObjectURL(blob);
      player.src = url;
      setDownloadUrl(url);
      if (videos) {
        void canTranscribeVideoAudio(blob, verification.signal).catch(() => false).then(verified => {
          if (!current) return;
          if (verified) { setAudioVerified(true); return; }
          standaloneFailed = true;
          setAudioUnavailable(true);
          if (!embeddedUrl && player.paused && !player.currentTime) nextMix();
        });
      }
    }, () => {
      if (!current) return;
      setMediaError('Could not load the recording from browser storage.');
      if (recording.videoKind) setAudioUnavailable(true);
    });
    return () => {
      current = false;
      verification.abort();
      saved.bind();
      audio.current = undefined;
      original.current = null;
      player.ondurationchange = player.onloadedmetadata = player.oncanplay = player.ontimeupdate = null;
      player.onplay = player.onplaying = player.onpause = player.onended = player.onerror = null;
      player.pause();
      player.removeAttribute('src');
      player.load();
      if (url) URL.revokeObjectURL(url);
      if (embeddedUrl) URL.revokeObjectURL(embeddedUrl);
    };
  }, [recording.uri, recording.durationSeconds, recording.videoKind, audioAttempt]);

  const duration = mediaDuration ?? (mediaReady ? usableDuration(recording.durationSeconds) : undefined);
  const pending = disabled || deleting || converting;
  const failedAudio = audioUnavailable || (!!recording.videoKind && file?.size === 0);
  const blockAudioSubmission = !!recording.videoKind && (!audioVerified || !mediaReady || failedAudio);
  const audioNotice = failedAudio ? 'Transcription is unavailable because the separate audio track could not be opened.'
    : recording.videoKind && !audioVerified ? 'Checking audio for transcription…' : '';
  const seekDuration = mediaReady && !mediaError ? duration : undefined;

  function close() {
    audio.current?.pause();
    onBack();
  }
  useEffect(() => {
    if (!file) return registerNavigation({ back: close, backLabel: 'Back to Library', backDisabled: deleting, canSwitch: () => !disabled && !deleting });
  });
  function seekTo(value: number) {
    const player = audio.current;
    if (!player || seekDuration === undefined || pending || !Number.isFinite(value) || player.error ||
        player.readyState < HTMLMediaElement.HAVE_METADATA) return;
    try {
      player.currentTime = Math.min(Math.max(value, 0), seekDuration);
      if (Number.isFinite(player.currentTime)) setPosition(player.currentTime);
    } catch { /* The source may become unavailable while seeking. */ }
  }
  function toggle() {
    const player = audio.current;
    if (!player || !downloadUrl || disabled || deleting) return;
    const source = player.src;
    if (!player.paused) player.pause();
    else void saved.handoff()(() => {
      if (audio.current !== player || source !== player.src) return;
      setStorageNotice('');
      return player.play().catch(error => {
        if (audio.current !== player || source !== player.src || player.error || error?.name === 'AbortError') return;
        setPlaying(false);
        setMediaError('Could not play the recording. Try again or download it.');
      });
    }).catch(() => {});
  }
  function filename() {
    const stored = recording.uri.slice(recording.uri.lastIndexOf('/') + 1);
    if (sessions) return stored.replace(/\.[^.]+$/, original.current?.type === 'audio/mp4' ? '.m4a' : '.webm');
    if (extracted) return audioShareFilename(title.replace(/\.[^.]+$/, '.m4a'));
    return stored.endsWith('.m4a') && /\.m4a$/i.test(title) ? audioShareFilename(title) : stored;
  }
  function download() {
    if (!downloadUrl) return;
    void saved.handoff()(() => downloadRecordingBlob(downloadUrl, filename())).catch(() => {});
  }
  function shareOriginal() {
    if (!downloadUrl || pending || !original.current) return;
    setShareError('');
    void saved.withCurrent(({ content }) => {
      const payload = { files: [new window.File([content], filename(), { type: content.type })] };
      if (!navigator.share || !navigator.canShare?.(payload)) {
        downloadRecordingBlob(downloadUrl, filename());
        return;
      }
      return navigator.share(payload).catch(error => {
        if (error?.name !== 'AbortError') setShareError('Could not open sharing. Download the audio instead.');
      });
    }).catch(() => {});
  }
  const share: WebRecordingShare = video ? {
    label: video.sources.screen ? 'Download both' : 'Download video', icon: 'download',
    disabled: pending || downloading, onPress: () => {
      setDownloading(true);
      setShareError('');
      void downloadVideos(video.name, video.sources, undefined, saved.handoff())
        .catch(() => setShareError('Could not download video. Check free space and try again.'))
        .finally(() => setDownloading(false));
    },
  } : shareError
    ? { label: 'Download audio', icon: 'download', disabled: pending || !downloadUrl, onPress: download }
    : { label: sessions ? 'Share recording' : extracted ? 'Share extracted audio' : 'Share original', disabled: pending || !downloadUrl, onPress: shareOriginal };
  async function downloadCombined() {
    if (downloading || !video?.sources.screen) return;
    setDownloading(true);
    setShareError('');
    try {
      const authorize = saved.handoff();
      await authorize(() => {});
      const { combinedViews } = await import('./joinedRecording.web');
      const movie = await combinedViews(video.sources);
      const base = video.name.replace(/\.[^.]+$/, '') + '-combined';
      await downloadSelection(base, [[base + (movie.type === 'video/mp4' ? '.mp4' : '.webm'), movie]], authorize);
    } catch {
      setShareError('Could not combine the views. Retry or download both files.');
    } finally { setDownloading(false); }
  }
  const localMessage = message || mediaError || storageNotice || shareError;
  function remove() {
    audio.current?.pause();
    onDelete();
  }
  function retryAudio() {
    setAudioUnavailable(false);
    setAudioVerified(false);
    setMediaError('');
    setDownloadUrl(undefined);
    setPosition(0);
    setMediaDuration(undefined);
    setMediaReady(false);
    setPlaying(false);
    setAudioAttempt(attempt => attempt + 1);
  }
  async function retrySession(discard: boolean) {
    if (!unfinished || saving) return;
    setSaving(true);
    setStorageNotice('');
    setShareError('');
    audio.current?.pause();
    try {
      await finishFollowUp(recording.uri, unfinished, discard);
      await onLibraryRefresh();
      setFile(undefined);
      setFileAttempt(value => value + 1);
      retryAudio();
    } catch (error) {
      setStorageNotice(error instanceof MissingSessionSource
        ? 'The pending session is missing. Discard this attempt to clear its reference and keep the saved sessions.'
        : 'Could not update this session. Reopen the recording and try again.');
    } finally { setSaving(false); }
  }
  const missing = sessions?.files.some(file => !file);
  const player = <>
    {missing && <Text accessibilityLiveRegion="polite" style={{ color: palette.onSurface }}>
      A session source is missing. You can play and share the combined recording and work with saved sessions. Continuing requires every source.
    </Text>}
    {unfinished && <View>
      <Text style={{ color: palette.onSurface }}>A follow-up is waiting to be saved.</Text>
      <ActionButton title="Retry saving session" disabled={saving} onPress={() => { void retrySession(false); }} />
      <ActionButton title="Discard this attempt" disabled={saving} variant="text" onPress={() => { void retrySession(true); }} />
    </View>}
    {video && <WebVideoPreview sources={video.sources} audio={video.audio} />}
    <CompactRecordingPlayer title={title} playing={playing} duration={duration}
      disabled={pending || !downloadUrl || !!mediaError} onToggle={toggle}
      seek={seekDuration === undefined ? undefined : {
        value: Math.min(Math.max(position, 0), seekDuration), max: seekDuration, onValueChange: value => { seekValue.current = value; },
        onValueChangeFinished: () => seekTo(seekValue.current),
      }} />
  </>;
  if (file) {
    return <Transcript recording={file} recordingTitle={title} recordingSummary={recording} editCopy={editCopy}
      audioSubmissionBlocked={blockAudioSubmission} onCopyRecording={blockAudioSubmission ? undefined : onCopy} onClose={close} backLabel="Back to Library" workspace={{
        sessions, continueRecording: !missing && !unfinished && !!duration
          ? () => { void saved.handoff()(onContinue).catch(() => {}); } : undefined,
        markerPlayer: { position, currentPosition: () => audio.current?.currentTime ?? 0,
          available: () => !!audio.current && mediaReady && !mediaError },
        player: <>{player}{mediaError ? <View style={{ marginHorizontal: spacing.xl }}>
          <ActionButton title="Retry playback" fullWidth={false} variant="text" onPress={retryAudio} />
        </View> : null}</>,
        duration: seekDuration, seekTo: seekDuration === undefined ? undefined : seekTo, pause: () => audio.current?.pause(),
        share,
        remove, disabled: pending || saving, message: localMessage || audioNotice,
        web: { registerNavigation, handoff: saved.handoff, renderTabs: props => <WebRecordingTabs {...props} />,
          renderDetail: props => <WebRecordingDetailShell {...props} videoActions={sessions && video?.sources.screen ?
            <ActionButton title={downloading ? 'Preparing video…' : 'Download combined video'} variant="outlined"
              fullWidth={false} disabled={downloading || props.workspaceHeader?.share.disabled}
              onPress={() => { void downloadCombined(); }} /> : video && !sessions &&
            <SmallerVideo sourceUri={recording.uri} source={video.sources.camera} title={title} duration={recording.durationSeconds}
              cameraOnly={!!video.sources.screen} disabled={props.workspaceHeader?.share.disabled}
              pause={() => audio.current?.pause()} onBusy={setConverting} onSaved={onVideoSaved} />} />,
        },
      }} />;
  }
  return <WebRecordingDetailShell title={title} backLabel="Back to Library" onBack={close} backDisabled={deleting}
    workspaceHeader={{ metadata: recordingProvenance(recording, 'web-library'), player, share }}>
      <View style={{ padding: spacing.xl, gap: spacing.md }}>
        {fileError ? <>
          <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.onSurface }]}>{fileError}</Text>
          <ActionButton title="Try again" variant="tonal" onPress={() => {
            setFileError('');
            setFileAttempt(attempt => attempt + 1);
            if (mediaError || audioUnavailable) retryAudio();
          }} />
          {!audioUnavailable && <ActionButton title="Download audio" variant="text" disabled={!downloadUrl} onPress={download} />}
          <RecordingDeleteAction label={title} disabled={pending} onDelete={remove} />
        </> : <ActivityIndicator color={palette.primary} accessibilityLabel="Opening recording" />}
        {localMessage ? <Text accessibilityLiveRegion="polite" style={{ color: palette.onSurface }}>{localMessage}</Text> : null}
      </View>
  </WebRecordingDetailShell>;
}
