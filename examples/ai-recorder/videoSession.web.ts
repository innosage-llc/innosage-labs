import { canStartCameraTake } from './ui/interviewCaptureGuard';
import { meetingFilename, saveMeeting } from './meetingLibrary.web';
import { startEncoding, type Take } from './videoEncoding.web';

type Stage = 'setup' | 'preview' | 'silent' | 'live' | 'lost' | 'ready' | 'saving' | 'saved' | 'failed' | 'incomplete';
type Input = 'camera' | 'mic';
const cameraVideo = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
const close = (stream?: MediaStream) => stream?.getTracks().forEach(t => t.stop());
const alive = (track?: MediaStreamTrack) => track?.readyState === 'live';

export function mobileCamera() {
  if (typeof navigator === 'undefined') return false;
  return (navigator as Navigator & { userAgentData?: { mobile: boolean } }).userAgentData?.mobile ||
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

// One owner above both responsive layouts. Late permissions cannot reopen an
// input after cancel, interruption, stop, or leaving Record.
export class VideoSession {
  stage: Stage = 'setup';
  busy = false;
  error = '';
  systemAudio: boolean;
  devices: MediaDeviceInfo[] = [];
  camera?: MediaStreamTrack;
  mic?: MediaStreamTrack;
  display?: MediaStream;
  take?: Take;
  name = '';
  private selected: Partial<Record<Input, string>> = {};
  private generation = 0;
  private opening?: AbortController;
  openingCamera = false;
  private screenPreview?: HTMLVideoElement;
  releasing = false;
  private closingCamera?: MediaStreamTrack;
  private encoding?: Awaited<ReturnType<typeof startEncoding>>;

  publisher?: typeof saveMeeting;
  continuationMode?: 'camera' | 'screen-camera';
  get mobile() { return this.continuationMode ? this.continuationMode === 'camera' : this.isMobile; }

  constructor(private readonly isMobile: boolean, private changed: () => void, private saved: () => void) {
    this.systemAudio = !this.mobile;
  }
  get screen() { return this.display?.getVideoTracks()[0]; }
  get sound() { return this.display?.getAudioTracks()[0]; }
  get active() { return !!this.encoding; }
  get locked() { return this.active || ['saving', 'failed', 'incomplete'].includes(this.stage); }
  get elapsed() { return this.encoding?.duration() ?? 0; }

  private setPreview(track?: MediaStreamTrack) {
    if (this.screenPreview) this.screenPreview.srcObject = null;
    this.screenPreview = undefined;
    if (!track) return;
    // The browser may deliver a still window just once, before Start or
    // Resume. Keep a player for this share only. Read it at user consent.
    const player = this.screenPreview = document.createElement('video');
    player.muted = player.playsInline = true;
    player.srcObject = new MediaStream([track]);
    void player.play().catch(() => {});
  }

  private release() {
    this.setPreview();
    ++this.generation;
    this.opening?.abort();
    this.openingCamera = false;
    this.closingCamera = undefined;
    this.releasing = false;
    this.busy = false;
    this.camera?.stop();
    this.mic?.stop();
    close(this.display);
    this.camera = this.mic = this.display = undefined;
  }

  reset() {
    if (this.locked) return;
    this.release();
    this.stage = 'setup';
    this.take = undefined;
    this.error = this.name = '';
    this.systemAudio = !this.mobile;
    this.selected = {};
    this.devices = [];
    this.changed();
  }

  leave() {
    if (this.active) void this.stop();
    else if (!this.locked) this.reset();
  }

  private watch(input: Input, track: MediaStreamTrack) {
    this[input]?.stop();
    this[input] = track;
    this.selected[input] = track.getSettings().deviceId;
    // Never keep a "Camera paused" promise on screen while a newly
    // consented camera is delivering frames to the encoder.
    if (input === 'camera' && this.openingCamera) {
      this.openingCamera = false;
      this.changed();
    }
    const ready = this.connect(input);
    track.onended = () => {
      if (this[input] !== track) return;
      this.selected[input] = undefined;
      this.opening?.abort();
      this.error = (input === 'mic' ? 'Microphone' : 'Camera') + ' disconnected. Choose or reconnect a device.';
      void this.turnOff(input, track);
    };
    return ready;
  }

  private connect(input: Input) {
    if (input === 'camera') return this.encoding?.camera(this.camera);
    else this.encoding?.mix(this.mic, this.sound);
  }

  async listDevices() {
    const token = this.generation;
    if (typeof navigator.mediaDevices?.enumerateDevices !== 'function') return;
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    if (token === this.generation) { this.devices = devices; this.changed(); }
  }

  async choose(audio = this.systemAudio) {
    if (this.busy || !['setup', 'preview', 'silent', 'lost'].includes(this.stage)) return;
    const token = ++this.generation;
    this.busy = true;
    this.error = '';
    this.changed();
    let requestingInput = this.mobile;
    try {
      if (!this.mobile) {
        // Invoke the native picker in the same user gesture, including when
        // enabling audio again. Never infer consent from the previous share.
        const options = {
          video: { frameRate: { ideal: 30, max: 30 } },
          audio: audio ? { echoCancellation: false, suppressLocalAudioPlayback: false } : false,
          systemAudio: audio ? 'include' : 'exclude', selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude',
        };
        const display = await navigator.mediaDevices.getDisplayMedia(options);
        if (token !== this.generation) return close(display);
        if (!audio) display.getAudioTracks().forEach(t => { t.stop(); display.removeTrack(t); });
        if (!alive(display.getVideoTracks()[0])) { close(display); throw new Error(); }
        close(this.display);
        this.display = display;
        this.setPreview(this.screen);
        this.systemAudio = audio;
        display.getTracks().forEach(t => {
          t.onended = () => { if (display === this.display) this.interrupt(); };
        });
      }
      if (!this.active && (!this.camera || !this.mic)) {
        requestingInput = true;
        const stream = await navigator.mediaDevices.getUserMedia({
          video: this.mobile ? false : cameraVideo, audio: { echoCancellation: true },
        });
        if (token !== this.generation) return close(stream);
        if ((!this.mobile && !alive(stream.getVideoTracks()[0])) || !alive(stream.getAudioTracks()[0])) {
          close(stream);
          throw new Error();
        }
        if (!this.mobile) this.watch('camera', stream.getVideoTracks()[0]);
        this.watch('mic', stream.getAudioTracks()[0]);
        await this.listDevices();
        if (token !== this.generation) return;
      }
      this.stage = audio && !alive(this.sound) ? 'silent' : this.active ? 'ready' : 'preview';
    } catch {
      if (token !== this.generation) return;
      if (!this.active && (!this.camera || !this.mic)) {
        this.release();
        this.stage = 'setup';
      }
      this.error = requestingInput
        ? this.mobile ? 'Allow microphone access, then try again.' : 'Allow camera and microphone access, then try again.'
        : this.active ? 'Sharing did not start. Your recording is still paused.'
          : this.screen ? 'Sharing did not change. The previous source is still selected.'
            : 'Screen sharing did not start. Allow sharing and choose a screen, window or tab.';
    } finally {
      if (token === this.generation) this.busy = false;
      this.changed();
    }
  }

  toggleAudio() {
    if (this.mobile || this.busy || !['setup', 'preview', 'silent'].includes(this.stage)) return;
    if (!this.systemAudio && this.screen) return void this.choose(true);
    this.systemAudio = !this.systemAudio;
    if (!this.systemAudio && this.sound) {
      const track = this.sound;
      track.stop();
      this.display?.removeTrack(track);
    }
    if (this.stage === 'silent') this.stage = this.active ? 'ready' : 'preview';
    this.changed();
  }

  canToggle(kind: Input) {
    if (kind === 'camera' && this.closingCamera) return false;
    // A pending permission prompt must never prevent turning off a live input.
    return this.stage === 'live' ? !!this[kind] || !this.busy : this.stage === 'preview' && !this.busy;
  }

  private async turnOff(kind: Input, old: MediaStreamTrack) {
    if (kind === 'camera' && this.encoding) {
      // Stop the original immediately. A worker can also own a clone,
      // so confirm Camera off only after release and the first black frame.
      this.closingCamera = old;
      const closed = this.encoding.camera();
      old.stop();
      this.changed();
      await closed;
      if (this.closingCamera !== old) return;
      this.closingCamera = undefined;
      if (this.camera !== old) return;
      this.camera = undefined;
    } else {
      this[kind] = undefined;
      this.connect(kind);
      old.stop();
    }
    this.changed();
  }

  async input(kind: Input, deviceId?: string) {
    if (!this.canToggle(kind) || (this.busy && deviceId !== undefined)) return;
    this.error = '';
    const old = this[kind];
    if (old && deviceId === undefined) return this.turnOff(kind, old);
    const token = ++this.generation;
    const id = deviceId ?? this.selected[kind];
    const constraint = id ? { deviceId: { exact: id } } : {};
    this.openingCamera = kind === 'camera' && !old;
    this.busy = true;
    this.changed();
    try {
      const stream = await navigator.mediaDevices.getUserMedia(kind === 'camera'
        ? { video: { ...constraint, ...cameraVideo } }
        : { audio: { ...constraint, echoCancellation: true } });
      if (token !== this.generation) return close(stream);
      const track = kind === 'camera' ? stream.getVideoTracks()[0] : stream.getAudioTracks()[0];
      if (!alive(track)) { close(stream); throw new Error(); }
      const ready = await this.watch(kind, track);
      if (token !== this.generation || this[kind] !== track) return;
      if (ready === false) {
        await this.turnOff(kind, track);
        throw Error('Device did not supply a frame');
      }
      // The device list is optional; finishing it must not gate live controls.
      void this.listDevices();
    } catch {
      if (token === this.generation) {
        this.selected[kind] = undefined;
        this.error = (kind === 'mic' ? 'Microphone' : 'Camera') + ' unavailable. Check permissions and try again.';
      }
    } finally {
      if (token === this.generation) {
        this.openingCamera = this.busy = false;
        this.changed();
      }
    }
  }

  get ready() {
    if (this.busy || this.stage !== 'preview') return false;
    if (this.mobile) return canStartCameraTake(alive(this.camera), alive(this.mic));
    return alive(this.camera) && alive(this.mic) && alive(this.screen) && (!this.systemAudio || alive(this.sound));
  }

  async start() {
    if (!this.ready) return;
    const token = ++this.generation;
    const { camera, mic, display } = this;
    const opening = this.opening = new AbortController();
    const current = () => token === this.generation && this.camera === camera && (!camera || alive(camera)) &&
      this.mic === mic && (!mic || alive(mic)) && (!display || alive(this.screen));
    this.busy = true;
    this.error = '';
    this.changed();
    try {
      let owner: typeof this.encoding;
      const encoder = await startEncoding(camera, mic, display, () => {
        if (owner && this.encoding === owner) void this.stop(true);
      }, current, opening.signal, this.screenPreview);
      this.setPreview();
      this.encoding = owner = encoder;
      this.stage = 'live';
    } catch {
      if (token === this.generation) this.error = 'Could not start recording. Check available memory or try a different browser.';
    } finally {
      if (this.opening === opening) this.opening = undefined;
      if (token === this.generation) { this.busy = false; this.changed(); }
    }
  }

  interrupt() {
    let blackout: Promise<unknown> | undefined;
    if (this.stage === 'live') {
      try { blackout = this.encoding!.pause(); } catch { void this.stop(true); return; }
    } else if (this.stage === 'ready' && this.busy) {
      blackout = Promise.resolve(this.encoding?.screen?.());
    }
    this.release();
    this.stage = this.active ? 'lost' : 'setup';
    if (blackout) {
      // A delayed worker can still own a live clone. Keep the recorders
      // paused and prevent resharing until both outputs have gone black.
      this.releasing = this.busy = true;
      const token = this.generation;
      void blackout.then(() => {
        if (this.generation === token) { this.releasing = this.busy = false; this.changed(); }
      });
    }
    this.error = this.active ? '' : 'Sharing ended. Choose a screen again to preview.';
    this.changed();
  }

  async resume() {
    if (this.busy || this.stage !== 'ready' || !this.encoding || !this.display) return;
    const { encoding, display, generation } = this;
    const available = () => alive(this.screen) && (!this.systemAudio || alive(this.sound));
    if (!available()) return this.interrupt();
    this.busy = true;
    this.changed();
    try {
      // Stop is still available while attaching. In that case save only the
      // paused take. A stale worker acknowledgement must never resume it.
      const ready = await encoding.screen?.(display.getVideoTracks()[0], this.screenPreview);
      if (this.generation !== generation || this.encoding !== encoding) return;
      if (ready === false || !available()) return this.interrupt();
      encoding.resume(display);
      this.setPreview();
      this.stage = 'live';
      this.busy = false;
      this.changed();
    } catch {
      if (this.encoding === encoding && this.generation === generation) void this.stop(true);
    }
  }

  async stop(fault = false) {
    if (!this.encoding) return;
    const encoder = this.encoding;
    this.encoding = undefined;
    this.stage = 'saving';
    this.error = '';
    const result = encoder.finish();
    this.release();
    this.changed();
    try {
      this.take = await result;
      const { audio, videos, recordedAt } = this.take;
      this.name = meetingFilename(audio, recordedAt);
      if (fault || this.take.incomplete || !audio.size || !videos.camera.size || (!this.mobile && !videos.screen?.size)) throw new Error();
    } catch {
      this.stage = 'incomplete';
      this.changed();
      return;
    }
    await this.save();
  }

  async save() {
    if (!this.take || this.busy || !['failed', 'saving'].includes(this.stage)) return;
    this.stage = 'saving';
    this.busy = true;
    this.changed();
    const { audio, duration, recordedAt, videos } = this.take;
    try {
      await (this.publisher ?? saveMeeting)(this.name, audio, duration, recordedAt, videos);
      this.stage = 'saved';
    } catch (error) {
      this.stage = 'failed';
      this.error = error instanceof DOMException && error.name === 'QuotaExceededError'
        ? 'Storage is full' : 'Recording not saved';
    } finally {
      this.busy = false;
      this.changed();
    }
    if (this.stage === 'saved') this.saved();
  }

  acknowledgeBackup() {
    if (this.stage !== 'failed' && this.stage !== 'incomplete') return;
    this.stage = 'setup';
    this.reset();
  }
}
