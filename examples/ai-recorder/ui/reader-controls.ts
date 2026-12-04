export type ReaderCommand = {
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress: () => void;
};

export type ReaderControls = {
  share?: ReaderCommand & {
    readMarkdown: () => Promise<{ filename: string; markdown: string }>;
  };
  more: ReaderCommand[];
  bottom: ReaderCommand[];
};
