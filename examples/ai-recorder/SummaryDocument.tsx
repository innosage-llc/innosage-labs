import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Linking, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { File } from './recorderFiles';
import { meetingEssentials, type ThinkingEffort, type SummaryCitation } from './OpenAIClient';
import { useTheme } from './ui/theme';
import { ActionButton } from './ui/ActionButton';
import { DetailShell } from './ui/DetailShell';
import { readSavedRecordingSummary } from './savedRecordingDocuments';
import { summaryReaderSections } from './ui/document-content';

export type Summary = { recipe: string; model: string; source: 'original' | 'revision'; text: string; citations?: SummaryCitation[]; effort?: ThinkingEffort; webSearch?: boolean };

export function SavedRecordingSummary({ recording, recordingTitle, onClose, onViewTranscript, onNewVersion,
  backLabel = 'Back to recording details', embedded = false }: {
  recording: File;
  recordingTitle: string;
  onClose: () => void;
  onViewTranscript?: () => void;
  onNewVersion?: () => void;
  backLabel?: string;
  embedded?: boolean;
}) {
  const { palette, spacing, typography } = useTheme();
  const [summary, setSummary] = useState<Summary>();
  const [message, setMessage] = useState('Opening saved summary…');
  const [retry, setRetry] = useState(0);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const offsets = useRef(new Map<number, number>());
  useEffect(() => {
    let current = true;
    offsets.current.clear();
    setMessage('Opening saved summary…');
    setSummary(undefined);
    void readSavedRecordingSummary(recording).then(saved => {
      if (!current) return;
      setSummary(saved);
      setMessage(saved ? '' : 'No readable summary is saved on this device.');
    }, () => {
      if (current) setMessage('Could not read the saved summary.');
    });
    return () => { current = false; };
  }, [recording, retry]);

  const headings = summary ? visibleSummarySections(summary).filter(section => section.heading) : [];
  const more = headings.length > 1 ? headings.map(section => ({
    label: section.heading!, onPress: () => { const y = offsets.current.get(section.start); if (y !== undefined) scroll.current?.scrollTo({ y, animated: false }); },
  })) : [];
  const bottom = [];
  if (onViewTranscript) bottom.push({ label: 'View transcript', onPress: onViewTranscript });
  if (summary && onNewVersion) bottom.push({ label: 'New version', accessibilityLabel: 'Generate a new summary version', onPress: onNewVersion });
  const content = (
    <DetailShell title="Summary" compactBack quietTitle backLabel={backLabel} onBack={onClose}
      readerControls={{ more, bottom, moreLabel: 'Summary sections', bottomLabel: 'Summary actions' }}>
      <ScrollView ref={scroll} testID="saved-summary-scroll" contentContainerStyle={{ width: '100%', maxWidth: 680, alignSelf: 'center',
        paddingHorizontal: spacing.xl, paddingTop: spacing.xxl, paddingBottom: spacing.xxxl, gap: spacing.xl }}>
        <View style={{ gap: spacing.xs, paddingBottom: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.outlineVariant }}>
          <Text accessibilityRole="header" style={[typography.title, { color: palette.text }]}>{recordingTitle}</Text>
          {summary ? <>
            <Text style={[typography.body, { color: palette.muted }]}>{summary.recipe === 'custom' ? 'Custom summary' : meetingEssentials.label} · Saved on this device</Text>
            <Text style={[typography.dayLabel, { color: palette.muted }]}>{summary.source === 'revision' ? 'Saved revision' : 'Original transcript'} · {summary.model}</Text>
          </> : null}
        </View>
        {summary ? <SummaryDocument summary={summary}
          onSectionLayout={(id, y) => offsets.current.set(id, y)} /> :
          <View style={{ gap: spacing.md }}>
            <Text accessibilityLiveRegion="polite" style={[typography.body, { color: palette.muted }]}>{message}</Text>
            {message === 'Could not read the saved summary.' ? <ActionButton title="Retry opening summary" onPress={() => setRetry(attempt => attempt + 1)} /> : null}
          </View>}
      </ScrollView>
    </DetailShell>
  );
  return embedded ? content : <Modal onRequestClose={onClose}>{content}</Modal>;
}

function visibleSummarySections(summary: Summary) {
  const sections = summaryReaderSections(summary.text).filter(section => section.heading || section.end > section.start);
  const citations = summary.citations ?? [];
  return citations.some(citation => !sections.some(section =>
    (citation.start ?? citation.end) >= section.start && citation.end <= section.end))
    ? [] : sections;
}

export function SummaryDocument({ summary, onSectionLayout }: {
  summary: Summary; onSectionLayout?: (id: number, y: number) => void;
}) {
  const { palette, spacing, typography } = useTheme();
  const sections = visibleSummarySections(summary);
  const citations = summary.citations ?? [];
  const text = Array.from(summary.text);
  const origin = useRef(0);
  const sectionOffsets = useRef(new Map<number, number>());
  return <View style={{ gap: spacing.xl }} onLayout={onSectionLayout ? event => {
    origin.current = event.nativeEvent.layout.y;
    for (const [id, y] of sectionOffsets.current) onSectionLayout(id, origin.current + y);
  } : undefined}>
    {summary.webSearch && !citations.length ? <Text style={[typography.dayLabel, { color: palette.muted }]}>
      OpenAI returned no sources for this summary.
    </Text> : null}
    {sections.length === 0 ? <CitedSummary summary={summary} /> : sections.map(section => {
      const content = text.slice(section.start, section.end).join('');
      const sources = citations.filter(citation => (citation.start ?? citation.end) >= section.start && citation.end <= section.end)
        .map(citation => ({ ...citation, start: citation.start === undefined ? undefined : citation.start - section.start, end: citation.end - section.start }));
      const blocks = content.trim().split(/\r?\n(?=\s*(?:[-*]\s+|\d+[.)]\s+))|\n{2,}/);
      return <View key={section.start} style={{ gap: spacing.sm }} onLayout={onSectionLayout ? event => {
        const y = event.nativeEvent.layout.y;
        sectionOffsets.current.set(section.start, y);
        onSectionLayout(section.start, origin.current + y);
      } : undefined}>
        {section.heading ? <Text accessibilityRole="header" style={[typography.heading, { color: palette.text }]}>{section.heading}</Text> : null}
        {sources.length ? <CitedSummary summary={{ ...summary, text: content, citations: sources }} /> :
          blocks.filter(block => block.trim()).map((block, index) => {
            const item = /^([-*]|\d+[.)])\s+([\s\S]*)$/.exec(block.trim());
            const ink = [typography.body, { color: palette.text, lineHeight: 24 }];
            return item ? <View key={index} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
              <Text accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={ink}>
                {item[1] === '-' || item[1] === '*' ? '•' : item[1]}
              </Text>
              <Text selectable style={[ink, { flex: 1 }]}>{item[2].trim()}</Text>
            </View> : <Text selectable key={index} style={ink}>{block.trim()}</Text>;
          })}
      </View>;
    })}
  </View>;
}

function CitedSummary({ summary }: { summary: Summary }) {
  const { palette, typography } = useTheme();
  const characters = Array.from(summary.text);
  const citations = (summary.citations ?? []).filter(citation => Number.isInteger(citation.end) &&
    citation.end > 0 && citation.end <= characters.length && /^https?:\/\//i.test(citation.url))
    .sort((a, b) => a.end - b.end);
  let start = 0;
  const parts = citations.map((citation, index) => {
    const span = citation.start !== undefined && citation.start >= start && citation.start < citation.end
      ? characters.slice(citation.start, citation.end).join('') : '';
    const linkText = span.trim().replace(/^\((.*)\)$/, '$1');
    const existingLink = /^(?:\[[^\]]+\]\(https?:\/\/.+\)|https?:\/\/\S+)$/i.test(linkText);
    const fragment = characters.slice(start, existingLink ? citation.start : citation.end).join('');
    start = citation.end;
    return <Text key={index}>{fragment}<Text accessibilityRole="link" accessibilityLabel={citation.title}
      style={{ textDecorationLine: 'underline', color: palette.text }}
      onPress={() => { void Linking.openURL(citation.url).catch(() => {}); }}> [{index + 1}]</Text></Text>;
  });
  return <Text selectable style={[typography.body, { color: palette.text, lineHeight: 24 }]}>{parts}{characters.slice(start).join('')}</Text>;
}
