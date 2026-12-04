export type ReaderCommand = {
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress: () => void;
};

export type ReaderControls = {
  menuLabel?: string;
  share?: ReaderCommand;
  readShareMarkdown?: () => Promise<{ filename: string; markdown: string }>;
  overflowShare?: { label: string; disabled?: boolean; readMarkdown: NonNullable<ReaderControls['readShareMarkdown']> };
  more: ReaderCommand[];
  bottom: ReaderCommand[];
};
