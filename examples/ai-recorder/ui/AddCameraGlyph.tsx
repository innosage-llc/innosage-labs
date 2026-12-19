import { RecorderGlyph } from './RecorderGlyph';

export function AddCameraGlyph({ color }: { color: string; surface: string }) {
  return <RecorderGlyph name="library_camera" color={color} />;
}
