import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { webServiceEnvironment } from './browserEnvironment.web';
import { gatewayAvailable } from './GatewayConnection';
import { supportsProUpload } from './NativeUpload';
import { openAIAccess } from './OpenAIAccess';
import { clientForService, selectedService, selectService } from './ProAccess';
import { services, type ServiceId } from './ServiceConfig';
import { settingsAvailability, settingsCapabilities } from './SettingsCapabilities';
import { ActionButton } from './ui/ActionButton';
import { DetailShell } from './ui/DetailShell';
import { useTheme } from './ui/theme';

function accessFor(id: ServiceId) {
  return id === 'openai' ? openAIAccess : clientForService(id);
}

function capabilitiesFor(id: ServiceId) {
  return settingsCapabilities(id, supportsProUpload, id !== 'openai' && gatewayAvailable(id));
}

function keyStatusLabel(configured: boolean | undefined, busy: boolean): string {
  if (configured === undefined) return busy ? 'Loading…' : 'Key status unavailable';
  return configured ? 'Key saved on this browser' : 'No key saved for this service';
}

function serviceSummary(id: ServiceId): string {
  if (id === 'openai') {
    return 'Uses your OpenAI Platform API key for new transcriptions.';
  }
  return 'Free transcription works without a key. Add an optional Pro key for longer recordings.';
}

type FeedbackState = {
  text: string;
  tone: 'info' | 'error' | 'success';
};

export function ProSettings({ onClose }: { onClose: () => void }) {
  const { palette, spacing, typography } = useTheme();
  const innoSageEnvironment = webServiceEnvironment();
  const choices: readonly ServiceId[] = innoSageEnvironment
    ? [innoSageEnvironment, 'openai']
    : ['openai'];

  const working = useRef(false);
  const [service, setService] = useState<ServiceId>();
  const [keyValue, setKeyValue] = useState('');
  const [configured, setConfigured] = useState<boolean>();
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState<FeedbackState>();

  const access = service ? accessFor(service) : undefined;
  const isOpenAI = service === 'openai';
  const capabilities = service ? capabilitiesFor(service) : undefined;
  const canConfigureKey = capabilities?.canManageKey === true;
  const keyStatus = keyStatusLabel(configured, busy);
  const availabilityDescription =
    service && capabilities ? settingsAvailability(service, capabilities) : undefined;

  useEffect(() => {
    let active = true;
    void selectedService()
      .then(async id => {
        if (!active) return;
        const resolved: ServiceId =
          id === 'openai' || id === innoSageEnvironment ? id : 'openai';
        setService(resolved);
        try {
          const profile = await accessFor(resolved).profile();
          if (active) setConfigured(Boolean(profile));
        } catch {
          if (active) {
            setFeedback({
              text: 'Could not read the saved key status for this service. Check browser storage and reopen Settings.',
              tone: 'error',
            });
          }
        }
      })
      .catch(() => {
        if (active) {
          setFeedback({
            text: 'Could not read your saved transcription settings. Select a service below to reset.',
            tone: 'error',
          });
        }
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [innoSageEnvironment]);

  async function changeService(id: ServiceId) {
    if (busy || working.current || id === service || !capabilitiesFor(id).selectable) return;
    working.current = true;
    setBusy(true);
    setFeedback(undefined);
    setKeyValue('');
    try {
      await selectService(id);
      setService(id);
      setConfigured(undefined);
      try {
        const profile = await accessFor(id).profile();
        setConfigured(Boolean(profile));
        setFeedback({
          text: 'Default saved for new transcriptions. Existing jobs keep their service.',
          tone: 'success',
        });
      } catch {
        setFeedback({
          text: 'Default saved, but key status could not be read. Reopen Settings to retry.',
          tone: 'error',
        });
      }
    } catch {
      setFeedback({
        text: 'Could not change service. Your previous selection was kept.',
        tone: 'error',
      });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function saveKey() {
    if (!access || !canConfigureKey || busy || working.current) return;
    const trimmed = keyValue.trim();
    if (!trimmed) {
      setFeedback({
        text: isOpenAI
          ? 'Enter an OpenAI API key before saving.'
          : 'Enter an InnoSage Pro API key before saving, or leave it blank to use Free transcription.',
        tone: 'error',
      });
      return;
    }
    working.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      await access.configure(trimmed);
      setKeyValue('');
      setConfigured(true);
      setFeedback({
        text: isOpenAI
          ? 'OpenAI model access verified. Your first transcription checks quota and billing.'
          : 'Pro transcription access verified and saved.',
        tone: 'success',
      });
    } catch (error) {
      setFeedback({
        text:
          error instanceof Error && error.message
            ? error.message
            : 'Could not validate transcription access. Check your API key and connection, then try again.',
        tone: 'error',
      });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function removeKey() {
    if (!access || busy || working.current) return;
    working.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      await access.remove();
      setKeyValue('');
      setConfigured(false);
      setFeedback({
        text: 'Key removed from this browser.',
        tone: 'success',
      });
    } catch {
      setFeedback({
        text: 'Could not remove the saved key. Try again.',
        tone: 'error',
      });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function handleClose() {
    if (busy || working.current) return;
    setKeyValue('');
    onClose();
  }

  const feedbackBackground =
    feedback?.tone === 'success'
      ? palette.inverseSurface
      : feedback?.tone === 'error'
        ? palette.errorContainer
        : palette.surfaceContainer;
  const feedbackInk =
    feedback?.tone === 'success'
      ? palette.inverseOnSurface
      : feedback?.tone === 'error'
        ? palette.onErrorContainer
        : palette.onSurface;

  return (
    <Modal onRequestClose={handleClose}>
      <DetailShell
        title="Transcription service"
        onBack={handleClose}
        backLabel="Back to settings"
        backDisabled={busy}
      >
        <ScrollView
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[
            styles.content,
            { padding: spacing.lg, gap: spacing.lg },
          ]}
        >
          <View style={{ gap: spacing.sm }}>
            <Text style={[typography.body, { color: palette.onSurfaceVariant }]}>
              Choose the service for new transcriptions. Existing jobs keep the service they started with.
            </Text>
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel="Transcription service"
              style={[
                styles.group,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderColor: palette.outlineVariant,
                },
              ]}
            >
              {choices.map((id, index) => {
                const checked = service === id;
                const selectable = capabilitiesFor(id).selectable;
                const optionDisabled = busy || !selectable;
                return (
                  <Pressable
                    key={id}
                    accessibilityRole="radio"
                    accessibilityLabel={services[id].label}
                    accessibilityState={{ checked, disabled: optionDisabled }}
                    disabled={optionDisabled}
                    onPress={() => {
                      void changeService(id);
                    }}
                    style={({ pressed }) => [
                      styles.radioRow,
                      {
                        paddingHorizontal: spacing.lg,
                        paddingVertical: spacing.md,
                        gap: spacing.md,
                        borderTopWidth: index > 0 ? StyleSheet.hairlineWidth : 0,
                        borderTopColor: palette.outlineVariant,
                        backgroundColor:
                          pressed && !optionDisabled
                            ? palette.surfaceContainerHigh
                            : checked
                              ? palette.secondaryContainer
                              : 'transparent',
                        opacity: optionDisabled ? 0.48 : 1,
                      },
                    ]}
                  >
                    <View
                      pointerEvents="none"
                      accessible={false}
                      style={[
                        styles.radioOuter,
                        {
                          borderColor: checked ? palette.primary : palette.outline,
                        },
                      ]}
                    >
                      {checked ? (
                        <View
                          style={[
                            styles.radioInner,
                            { backgroundColor: palette.primary },
                          ]}
                        />
                      ) : null}
                    </View>
                    <View style={[styles.radioCopy, { gap: spacing.xs }]}>
                      <Text
                        style={[
                          typography.body,
                          styles.radioTitle,
                          { color: checked ? palette.onSecondaryContainer : palette.onSurface },
                        ]}
                      >
                        {services[id].label}
                      </Text>
                      <Text
                        style={[
                          typography.caption,
                          { color: checked ? palette.onSecondaryContainer : palette.onSurfaceVariant },
                        ]}
                      >
                        {serviceSummary(id)}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {service ? (
            <View
              style={[
                styles.section,
                {
                  backgroundColor: palette.surfaceContainerLow,
                  borderColor: palette.outlineVariant,
                  padding: spacing.lg,
                  gap: spacing.md,
                },
              ]}
            >
              <View style={{ gap: spacing.xs }}>
                <Text
                  accessibilityRole="header"
                  style={[typography.heading, { color: palette.onSurface }]}
                >
                  {services[service].label}
                </Text>
                {availabilityDescription ? (
                  <Text style={[typography.body, { color: palette.onSurfaceVariant }]}>
                    {availabilityDescription}
                  </Text>
                ) : null}
                <Text style={[typography.caption, { color: palette.onSurfaceVariant }]}>
                  Keys are saved separately per service and are never displayed again after saving.
                </Text>
              </View>

              <Text
                accessibilityLiveRegion="polite"
                style={[typography.body, { color: palette.onSurface, fontWeight: '600' }]}
              >
                {keyStatus}
              </Text>

              {canConfigureKey ? (
                <View style={{ gap: spacing.md }}>
                  <TextInput
                    accessibilityLabel={
                      isOpenAI
                        ? 'OpenAI API key'
                        : `${services[service].label} Pro API key (optional)`
                    }
                    placeholder={
                      isOpenAI
                        ? 'Enter OpenAI API key'
                        : `Optional ${service === 'production' ? 'Production' : 'Staging'} Pro API key`
                    }
                    placeholderTextColor={palette.onSurfaceVariant}
                    value={keyValue}
                    onChangeText={setKeyValue}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!busy}
                    onSubmitEditing={() => {
                      void saveKey();
                    }}
                    style={[
                      styles.input,
                      typography.body,
                      {
                        color: palette.onSurface,
                        backgroundColor: palette.background,
                        borderColor: palette.outline,
                        padding: spacing.md,
                      },
                    ]}
                  />
                  <View style={[styles.actions, { gap: spacing.sm }]}>
                    <ActionButton
                      title={busy ? 'Checking…' : 'Verify and save key'}
                      variant="primary"
                      fullWidth={false}
                      disabled={busy}
                      onPress={() => {
                        void saveKey();
                      }}
                    />
                    {configured === true ? (
                      <ActionButton
                        title="Remove key"
                        variant="outlined"
                        fullWidth={false}
                        disabled={busy}
                        onPress={() => {
                          void removeKey();
                        }}
                      />
                    ) : null}
                  </View>
                </View>
              ) : configured === true ? (
                <View style={[styles.actions, { gap: spacing.sm }]}>
                  <ActionButton
                    title="Remove key"
                    variant="outlined"
                    fullWidth={false}
                    disabled={busy}
                    onPress={() => {
                      void removeKey();
                    }}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {feedback ? (
            <View
              style={[
                styles.feedback,
                {
                  backgroundColor: feedbackBackground,
                  padding: spacing.md,
                },
              ]}
            >
              <Text
                accessibilityLiveRegion="polite"
                selectable
                style={[typography.body, { color: feedbackInk }]}
              >
                {feedback.text}
              </Text>
            </View>
          ) : null}
        </ScrollView>
      </DetailShell>
    </Modal>
  );
}

const styles = StyleSheet.create({
  content: {
    width: '100%',
    maxWidth: 840,
    alignSelf: 'center',
  },
  group: {
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  radioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
  },
  radioOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  radioCopy: {
    flex: 1,
    minWidth: 0,
  },
  radioTitle: {
    fontWeight: '600',
  },
  section: {
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: {
    width: '100%',
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 44,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
  },
  feedback: {
    borderRadius: 12,
    borderCurve: 'continuous',
  },
});
