export type ReaderCommand = {
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress: () => void;
};

export type ReaderControls = {
  share?: ReaderCommand;
  more: ReaderCommand[];
  bottom: ReaderCommand[];
};
