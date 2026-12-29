export type ReaderCommand = {
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  recordingAction?: 'send' | 'smaller' | 'delete';
  onPress: () => void;
};

export type MediaHandoff = <T>(start: () => T | Promise<T>) => Promise<T>;

export type ReaderControls = {
  menuLabel?: string;
  share?: ReaderCommand;
  readShareMarkdown?: () => Promise<{ filename: string; markdown: string; handoff?: MediaHandoff }>;
  overflowShare?: { label: string; disabled?: boolean; readMarkdown: NonNullable<ReaderControls['readShareMarkdown']> };
  more: ReaderCommand[];
  bottom: ReaderCommand[];
};
