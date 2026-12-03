export type ReaderCommand = {
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPress: () => void;
};

export type ReaderControls = {
  share?: ReaderCommand;
  moreLabel?: string;
  bottomLabel?: string;
  more: ReaderCommand[];
  bottom: ReaderCommand[];
};
