import { useEffect, useId, useRef, useState } from 'react';
import {
  canShareTranscriptFile,
  downloadTranscriptFile,
  shareTranscriptFile,
  transcriptMarkdownFile,
} from '../transcriptTransfer.web';
import type { MediaHandoff, ReaderControls } from './reader-controls';
import { RecorderGlyph } from './RecorderGlyph';

type Props = {
  label: string;
  disabled?: boolean;
  readMarkdown: NonNullable<ReaderControls['readShareMarkdown']>;
  inMenu?: boolean;
};
type Snapshot = { handoff?: MediaHandoff; markdown: string; file: File; canShare: boolean };

export function TranscriptShare({ label, disabled, readMarkdown, inMenu }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const session = useRef<object | null>(null);
  const heading = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      const element = dialog.current;
      if (event.key !== 'Escape' || !element?.open) return;
      // The reader also closes on Escape keyup. Capture it even when a
      // pending transfer disables the focused button.
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'keyup') element.close();
    }
    window.addEventListener('keydown', handleEscape, true);
    window.addEventListener('keyup', handleEscape, true);
    return () => {
      window.removeEventListener('keydown', handleEscape, true);
      window.removeEventListener('keyup', handleEscape, true);
    };
  }, []);

  function isOpen(current: object) {
    return dialog.current?.open && session.current === current;
  }

  async function open() {
    const element = dialog.current;
    if (!element || element.open) return;
    const current = {};
    session.current = current;
    setSnapshot(undefined);
    setPending(false);
    setNotice('Preparing saved transcript…');
    element.showModal();
    headingRef.current?.focus();

    try {
      const { filename, markdown, handoff } = await readMarkdown();
      if (!isOpen(current)) return;
      const file = transcriptMarkdownFile(filename, markdown);
      setSnapshot({ markdown, file, handoff, canShare: canShareTranscriptFile(file) });
      setNotice('');
    } catch {
      if (isOpen(current)) setNotice('Could not read the saved transcript. Close this window and try again.');
    }
  }

  async function handoff(action: 'copy' | 'share' | 'download') {
    const current = session.current;
    if (!current || !snapshot || pending) return;
    setPending(true);
    setNotice('');
    try {
      const start = async () => {
        if (!isOpen(current)) return;
        if (action === 'copy') {
          await navigator.clipboard.writeText(snapshot.markdown);
          if (isOpen(current)) setNotice('Markdown copied. Paste it into your chat.');
        } else if (action === 'share') {
          await shareTranscriptFile(snapshot.file);
        } else {
          downloadTranscriptFile(snapshot.file);
          setNotice('Markdown download started.');
        }
      };
      await (snapshot.handoff ? snapshot.handoff(start) : start());
    } catch {
      if (isOpen(current)) setNotice(action === 'copy'
        ? 'Could not copy to the clipboard. Download the Markdown file to attach it.'
        : action === 'share'
          ? 'Could not open the share picker. Copy or download the Markdown instead.'
          : 'Could not start the download. Check your browser’s download settings and try again.');
    } finally {
      if (isOpen(current)) setPending(false);
    }
  }

  const canCopy = typeof navigator.clipboard?.writeText === 'function';
  return <>
    <button type="button" aria-label={label} title={label} aria-haspopup="dialog"
      disabled={disabled} onClick={() => { void open(); }}>
      {inMenu ? label : <RecorderGlyph name="share" />}
    </button>
    <dialog ref={dialog} className="transcript-share-dialog" aria-labelledby={heading}
      onClose={() => { if (!dialog.current?.open) setSnapshot(undefined); }}>
      <h2 id={heading} ref={headingRef} tabIndex={-1}>{label}</h2>
      <p>{canCopy
        ? 'Copy the Markdown and paste it into Codex or ChatGPT. To attach a file, download the .md.'
        : 'Download the Markdown file and attach it in Codex or ChatGPT.'}</p>
      <div className="transcript-share-actions">
        {canCopy ? <button type="button" disabled={!snapshot || pending}
          onClick={() => { void handoff('copy'); }}>Copy Markdown</button> : null}
        {snapshot?.canShare ? <button type="button" disabled={pending}
          onClick={() => { void handoff('share'); }}>Share file…</button> : null}
        <button type="button" disabled={!snapshot || pending}
          onClick={() => { void handoff('download'); }}>Download Markdown</button>
      </div>
      <div className="transcript-share-destinations">
        <a href="codex://threads/new">Open desktop app</a>
        <a href="https://chatgpt.com/" target="_blank" rel="noopener noreferrer">Open ChatGPT in a new tab</a>
      </div>
      <p role="status" className="transcript-share-notice">{notice}</p>
      <form method="dialog"><button type="submit">Close</button></form>
    </dialog>
  </>;
}
