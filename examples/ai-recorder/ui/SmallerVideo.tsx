export type SmallerVideoProps = {
  source: Blob;
  result?: Blob;
  onChange(result?: Blob): void;
  disabled?: boolean;
  onBusy?(busy: boolean): void;
  filename?: string;
};

// The browser export uses WebCodecs and the browser file picker.
export function SmallerVideo(_props: SmallerVideoProps) { return null; }
