import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { HandoffDiagnostic } from '../handoffDiagnostic';
import { ActionButton } from './ActionButton';
import { useTheme } from './theme';

export function HandoffDiagnosticButton({diagnostic}: {diagnostic: HandoffDiagnostic}) {
  // Showing an already prepared in-memory receipt must never call storage or a service.
  const [shownReference, setShownReference] = useState<string>();
  useEffect(() => { setShownReference(undefined); }, [diagnostic.reference]);
  const { palette, typography, spacing } = useTheme();
  if (shownReference !== diagnostic.reference) return <ActionButton title="View handoff diagnostic" variant="text"
    onPress={() => setShownReference(diagnostic.reference)} />;

  const body = { ...typography.body, color: palette.onSurface };
  const muted = { ...typography.body, color: palette.muted };
  return <View style={{ gap: spacing.sm, padding: spacing.md, borderRadius: 8, backgroundColor: palette.surfaceContainerHigh }}>
    <Text accessibilityRole="header" style={{ ...typography.heading, color: palette.onSurface }}>Handoff diagnostic</Text>
    <Text style={body}>{diagnostic.environment} · Unconfirmed handoff</Text>
    <Text style={muted}>{diagnostic.source}: {diagnostic.observedAt}</Text>
    <Text style={body}>Private support reference</Text>
    <Text style={body}>{diagnostic.reference}</Text>
    <Text style={muted}>Nothing was refreshed, retried or sent. This does not confirm engine acceptance.</Text>
    <ActionButton title="Hide diagnostic" variant="text" onPress={() => setShownReference(undefined)} />
  </View>;
}
