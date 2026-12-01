export function confirmRecorderAction(title: string, message: string, _ok: string, action: () => void) {
  if (globalThis.confirm(title + '\n\n' + message)) action();
}
