import type { ReaderCommand } from './reader-controls';

export function ReaderDock({ commands }: { commands: ReaderCommand[] }) {
  return <div className="reader-dock" role="group" aria-label="Transcript actions">
    {commands.map(command => <button key={command.label} type="button"
      aria-label={command.accessibilityLabel} disabled={command.disabled}
      onClick={command.onPress}>{command.label}</button>)}
  </div>;
}
