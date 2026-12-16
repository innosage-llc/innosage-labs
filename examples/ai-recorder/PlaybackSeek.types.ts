export type PlaybackSeekProps = { max: number; value: number; enabled: boolean; label: string;
  onValueChange: (value: number) => void; onValueChangeFinished: () => void; useRecordingPalette?: boolean; waveform?: boolean; video?: boolean };
