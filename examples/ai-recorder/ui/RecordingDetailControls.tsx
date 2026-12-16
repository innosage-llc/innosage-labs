import { useState } from 'react';
import { Box, DropdownMenu, DropdownMenuItem, Host, Icon, IconButton, Row, Text, TextButton } from '@expo/ui/jetpack-compose';
import { background, clip, defaultMinSize, semantics, Shapes, size } from '@expo/ui/jetpack-compose/modifiers';
import ExpandIcon from '@expo/material-symbols/keyboard_arrow_down.xml';
import FullscreenIcon from '@expo/material-symbols/fullscreen.xml';
import { ComposeRecorderGlyph } from './RecorderGlyph.android';
import { recordingButtonSizing } from './recording-button-sizing';
import { recordingSpeeds, type RecordingSpeed } from './recording-playback';
import { useTheme } from './theme';

export type PlayButtonProps = {
  playing: boolean; title: string; disabled: boolean; onPress: () => void;
  recording?: boolean; overlay?: boolean;
};

export type RecordingSpeedProps = { value: RecordingSpeed; onSelect: (value: RecordingSpeed) => void; disabled: boolean };
export type RecordingTabsProps = {
  pane: import('./recording-workspace').RecordingPane;
  disabled: boolean;
  onSelect: (pane: import('./recording-workspace').RecordingPane) => void;
};

export function PlayButton({ playing, title, disabled, onPress, recording, overlay }: PlayButtonProps) {
  const { palette, mode } = useTheme();
  const action = playing ? 'Pause' : 'Play';
  const target = overlay ? 56 : recordingButtonSizing.androidTarget;
  const face = overlay ? target : recordingButtonSizing.iconFace;
  return <Host style={{ width: target, height: target }} colorScheme={mode}>
    <IconButton enabled={!disabled} onClick={onPress}
      modifiers={[size(target, target), semantics({ contentDescription: `${action} ${title}` })]}>
      <Box contentAlignment="center" modifiers={[
        size(face, face), clip(Shapes.Circle),
        background(overlay ? '#000000BB' : disabled ? palette.surfaceContainerHigh : recording ? palette.primary : palette.surfaceContainerHighest),
      ]}>
        <ComposeRecorderGlyph name={playing ? 'pause' : 'play_arrow'}
          color={overlay ? '#FFFFFF' : disabled ? palette.onSurfaceVariant : recording ? palette.onPrimary : palette.onSurface} />
      </Box>
    </IconButton>
  </Host>;
}

export function PlaybackSpeed({ value, onSelect, disabled }: RecordingSpeedProps) {
  const { palette, mode } = useTheme();
  const [open, setOpen] = useState(false);
  return <Host matchContents colorScheme={mode}>
    <DropdownMenu expanded={open} onDismissRequest={() => setOpen(false)} color={palette.surfaceContainer}>
      <DropdownMenu.Trigger>
        <TextButton enabled={!disabled} onClick={() => setOpen(true)}
          colors={{ containerColor: palette.surfaceContainerHigh, contentColor: palette.onSurface }}
          modifiers={[defaultMinSize({ minWidth: 48, minHeight: 48 }),
            semantics({ contentDescription: `Playback speed, ${value}×` })]}>
          <Row verticalAlignment="center">
            <Text color={palette.onSurface} style={{ typography: 'labelLarge' }}>{value}×</Text>
            <Icon source={ExpandIcon} size={16} tint={palette.onSurface} />
          </Row>
        </TextButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Items>
        {recordingSpeeds.map(rate => <DropdownMenuItem key={rate}
          onClick={() => { setOpen(false); onSelect(rate); }}
          modifiers={[defaultMinSize({ minHeight: 48 }),
            semantics({ contentDescription: rate === value ? `${rate}×, selected` : `${rate}×` })]}>
          <DropdownMenuItem.Text><Text>{rate}×</Text></DropdownMenuItem.Text>
          {rate === value ? <DropdownMenuItem.TrailingIcon><ComposeRecorderGlyph name="check" /></DropdownMenuItem.TrailingIcon> : null}
        </DropdownMenuItem>)}
      </DropdownMenu.Items>
    </DropdownMenu>
  </Host>;
}

export function NativeRecordingTabs(_props: RecordingTabsProps) { return null; }

export function VideoFullscreenButton({ onPress, disabled }: { onPress: () => void; disabled: boolean }) {
  return <Host style={{ width: 48, height: 48 }}>
    <IconButton enabled={!disabled} onClick={onPress}
      modifiers={[size(48, 48), semantics({ contentDescription: 'Fullscreen' })]}>
      <Icon source={FullscreenIcon} size={24} tint="#FFFFFF" />
    </IconButton>
  </Host>;
}
