import { useEffect, useState } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { InterviewDetail, type SavedVideoService } from './InterviewDetail';
import type { InterviewVideoControls } from './interview-video';
import { mergeInterviews, type InterviewVideo } from './interviewLibraryModel';
import type { CaptureInterlock } from './interviewCaptureGuard';

// The disabled module exposes access() only. Listing never requests capture permissions.
const bridge = requireOptionalNativeModule<SavedVideoService & {
  prepareAudio(id: string): Promise<{ uri: string } | { error: 'timeline' | 'tooLarge' | 'tooLong' | 'export' | 'unavailable' }>;
  pendingVideo(): Promise<string | null>;
  retrySaveVideo(id: string): Promise<boolean>;
  access(): object | null;
}>('RecorderInterview');
const saved = bridge?.access() && typeof bridge.listVideos === 'function' ? bridge : undefined;

export function useInterviewVideo(_enabled: boolean, _beforeStart: () => void, interlock: CaptureInterlock,
  _onCommitted: (clip: InterviewVideo) => void, inLibrary: boolean): InterviewVideoControls | undefined {
  const [videos, setVideos] = useState<InterviewVideo[]>([]);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!saved || !inLibrary) return;
    let active = true;
    setError('');
    setPending(null);
    void saved.pendingVideo().then(id => { if (active) setPending(id); }).catch(() => {
      if (active) setError('Could not check for unsaved video. Reopen Library to try again.');
    });
    void saved.listVideos().then(entries => {
      if (active) setVideos(items => mergeInterviews(items, entries));
    }).catch(() => {
      if (active) setError('Could not load camera videos. Reopen Library to try again.');
    });
    return () => { active = false; };
  }, [inLibrary, revision]);

  if (!saved) return undefined;
  return {
    importVideo: saved.importVideo && (async (cacheName, label) => {
      const clip = await saved.importVideo!(cacheName, label);
      if (clip) setVideos(items => mergeInterviews(items, [clip]));
      return clip;
    }),
    retrySave: pending ? {
      busy: saving,
      run() {
        const claim = interlock.tryClaim();
        if (!claim) return;
        setSaving(true);
        setError('');
        void saved.retrySaveVideo(pending).then(ok => {
          if (!ok) throw new Error();
          setPending(null);
          setRevision(value => value + 1);
        }).catch(() => setError('Could not save this video. Free some space and try again.'))
          .finally(() => { setSaving(false); interlock.release(claim); });
      },
    } : undefined,
    async prepareSavedAudio(id) {
      const result = await saved.prepareAudio(id);
      if ('uri' in result) return result.uri;
      if (result.error === 'timeline') throw new Error('This video uses an unsupported audio edit timeline.');
      if (result.error === 'tooLarge') throw new Error('The audio track exceeds the 512 MiB limit. Choose a shorter video.');
      if (result.error === 'tooLong') throw new Error('This video exceeds the 4-hour transcription limit.');
      if (result.error === 'export') throw new Error('Could not export audio. Check available storage and try again.');
      return null;
    },
    forgetTake: id => setVideos(items => items.filter(clip => clip.id !== id)),
    selected: false, phase: 'idle', videos, error, immersive: null, readyAccessory: null,
    back: () => {}, leave: () => {},
    detail: (clip, close, onCopy, prepareAudio, continuation) =>
      <InterviewDetail key={clip.id} clip={clip} continuation={continuation} close={close} service={saved} prepareAudio={prepareAudio}
        onCreated={copy => { setVideos(items => mergeInterviews(items, [copy])); onCopy(copy); }}
        onRemoved={() => { setVideos(items => items.filter(item => item.id !== clip.id)); close(); }} />,
  };
}
