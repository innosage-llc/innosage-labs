import { useEffect, useState } from 'react';
import { requireOptionalNativeModule } from 'expo';
import { InterviewDetail, type SavedVideoService } from './InterviewDetail';
import type { InterviewVideoControls } from './interview-video';
import { mergeInterviews, type InterviewVideo } from './interviewLibraryModel';
import type { CaptureInterlock } from './interviewCaptureGuard';

// The disabled module exposes access() only. Listing never requests capture permissions.
const bridge = requireOptionalNativeModule<SavedVideoService & { prepareAudio(id: string): Promise<string | null>; access(): object | null }>('RecorderInterview');
const saved = bridge?.access() && typeof bridge.listVideos === 'function' ? bridge : undefined;

export function useInterviewVideo(_enabled: boolean, _beforeStart: () => void, _interlock: CaptureInterlock,
  _onCommitted: (clip: InterviewVideo) => void, inLibrary: boolean): InterviewVideoControls | undefined {
  const [videos, setVideos] = useState<InterviewVideo[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!saved || !inLibrary) return;
    let active = true;
    setError('');
    void saved.listVideos().then(entries => {
      if (active) setVideos(mergeInterviews([], entries));
    }).catch(() => {
      if (active) setError('Could not load camera videos. Reopen Library to try again.');
    });
    return () => { active = false; };
  }, [inLibrary]);

  if (!saved) return undefined;
  return {
    prepareSavedAudio: id => saved.prepareAudio(id),
    selected: false, phase: 'idle', videos, error, immersive: null, readyAccessory: null,
    back: () => {}, leave: () => {},
    detail: (clip, close, prepareAudio) =>
      <InterviewDetail key={clip.id} clip={clip} close={close} service={saved} prepareAudio={prepareAudio}
        onRemoved={() => { setVideos(items => items.filter(item => item.id !== clip.id)); close(); }} />,
  };
}
