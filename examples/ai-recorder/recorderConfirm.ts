import { Alert } from 'react-native';
export function confirmRecorderAction(title: string, message: string, ok: string, action: () => void, cancel = 'Cancel', destructive = false) {
  Alert.alert(title, message, [{ text: cancel, style: 'cancel' }, { text: ok, onPress: action, style: destructive ? 'destructive' : 'default' }]);
}

// Native navigation already owns its leave confirmation.
export function useTranscriptUnloadGuard(_active: boolean) {}
