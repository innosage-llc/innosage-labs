import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { Host, Icon, ListItem, Text as NativeText, TextInput, useNativeState } from "@expo/ui";
import ChevronIcon from "@expo/material-symbols/chevron_right.xml";
import { settingsCapabilities } from "./SettingsCapabilities";
import { ServiceChoice } from "./ServiceChoice";
import { gatewayAvailable } from "./GatewayConnection";
import { supportsProUpload } from "./NativeUpload";
import { clientForService, selectedService, selectService } from "./ProAccess";
import { openAIAccess } from "./OpenAIAccess";
import { services, type ServiceId } from "./ServiceConfig";
import { DetailShell } from "./ui/DetailShell";
import { ActionButton } from "./ui/ActionButton";
import { useTheme } from "./ui/theme";

function accessFor(id: ServiceId) {
  return id === 'openai' ? openAIAccess : clientForService(id);
}

function capabilitiesFor(id: ServiceId) {
  return settingsCapabilities(id, supportsProUpload, id !== 'openai' && gatewayAvailable(id));
}

function serviceAvailabilityDescription(id: ServiceId, caps: ReturnType<typeof capabilitiesFor>) {
  if (id === 'openai') {
    return 'OpenAI is direct with your OpenAI Platform project key. Recordings go directly to OpenAI and use your project’s API quota.';
  }
  const environment = id === 'production' ? 'Production' : 'Staging';
  if (caps.freeRoute) {
    return caps.canManageKey
      ? `${environment} Free route is configured in this build; guest access is provisioned only on your first explicit submission. You can also add and verify an optional ${environment} Pro key.`
      : `${environment} Free route is configured in this build; guest access is provisioned only on your first explicit submission. Pro uploads are unavailable on this device.`;
  }
  return caps.canManageKey
    ? `${environment} Free is unavailable in this build. A ${environment} Pro key is required.`
    : `${environment} Free is unavailable in this build and Pro is unavailable on this device.`;
}

function keyStatusLabel(configured: boolean | undefined, busy: boolean) {
  if (configured === undefined) return busy ? 'Loading…' : 'Key status unavailable';
  return configured ? 'Key saved' : 'No key saved for this service';
}

export function ProSettings({ onClose }: { onClose: () => void }) {
  const { mode, palette, spacing, typography } = useTheme();
  const android = Platform.OS === 'android';
  const ios = Platform.OS === 'ios';
  const native = android || ios;
  const [managingKeys, setManagingKeys] = useState(false);
  const working = useRef(false);
  const key = useNativeState("");
  const [service, setService] = useState<ServiceId>("staging");
  const access = accessFor(service);
  const isOpenAI = service === "openai";
  const capabilities = capabilitiesFor(service);
  const canConfigureKey = capabilities.canManageKey;
  const [hasKey, setHasKey] = useState(false);
  const [configured, setConfigured] = useState<boolean>();
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const showManageKeys = canConfigureKey || configured === true;
  const keyStatus = keyStatusLabel(configured, busy);
  const availabilityDescription = serviceAvailabilityDescription(service, capabilities);
  useEffect(() => {
    let active = true;
    void selectedService().then(async id => {
      if (!active) return;
      setService(id);
      const profile = await accessFor(id).profile();
      if (active) setConfigured(!!profile);
    }).catch(() => { if (active) setMessage("Could not read the saved transcription settings."); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);
  async function changeService(id: ServiceId) {
    if (busy || working.current || id === service || !capabilitiesFor(id).selectable) return;
    working.current = true;
    setBusy(true);
    setMessage("");
    key.set("");
    setHasKey(false);
    try {
      await selectService(id);
      setService(id);
      setConfigured(undefined);
      try {
        const profile = await accessFor(id).profile();
        setConfigured(!!profile);
        setMessage("Default saved for new transcriptions. Existing jobs keep their service.");
      } catch {
        setMessage("Default saved. Could not read the key status for this service.");
      }
    } catch {
      setMessage("Could not change service. Previous selection retained.");
    } finally { working.current = false; setBusy(false); }
  }
  async function save() {
    if (!canConfigureKey || busy || working.current) return;
    working.current = true;
    setBusy(true);
    setMessage("");
    try {
      await access.configure(key.get());
      key.set("");
      setHasKey(false);
      setConfigured(true);
      setMessage(isOpenAI ? "OpenAI model access verified. Your first transcription checks quota and billing." : "Pro transcription access verified.");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not validate transcription access.",
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  async function remove() {
    if (busy || working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await access.remove();
      setConfigured(false);
      setMessage("Key removed from this device.");
    } catch {
      setMessage("Could not remove the saved key.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  function goBack() {
    if (busy || working.current) return;
    if (!managingKeys) {
      onClose();
      return;
    }
    key.set('');
    setHasKey(false);
    setMessage('');
    setManagingKeys(false);
  }
  return (
    <Modal onRequestClose={goBack}>
      <DetailShell
        title={android
          ? (managingKeys ? 'Transcription service' : 'Settings')
          : managingKeys ? 'Service keys' : 'Transcription service'}
        quietTitle={android}
        onBack={goBack}
        backLabel={managingKeys ? 'Back to transcription service' : 'Back to settings'}
        backDisabled={busy}>
        <KeyboardAvoidingView behavior={ios ? "padding" : "height"} style={{ flex: 1 }}>
        <ScrollView
          contentInsetAdjustmentBehavior={ios ? "automatic" : undefined}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: android ? spacing.xxl : spacing.lg, gap: spacing.md }}
        >
          {!managingKeys ? <>
            {android ? <Text accessibilityRole="header" style={[typography.title, { color: palette.text }]}>Transcription service</Text> : null}
            <Text style={{ color: palette.muted }}>
              {native ? 'Applies to new transcriptions. Existing jobs keep their original service.' : 'Choose the service for new transcriptions.'}
            </Text>
            <ServiceChoice service={service} busy={busy} onChange={id => void changeService(id)} />
            {ios ? <Text style={{ color: palette.muted }}>{availabilityDescription}</Text> : null}
          </> : null}
          {native && !managingKeys ? (
            showManageKeys ? (
              ios ? (
                <View style={[styles.iosGroup, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                  <Host matchContents={{ vertical: true }} style={{ width: '100%' }} colorScheme={mode}>
                    <ListItem
                      colors={{ containerColor: palette.surface, contentColor: palette.text, supportingContentColor: palette.muted }}
                      supportingText={keyStatus}
                      trailing={<Icon name={ChevronIcon} size={20} color={palette.muted} />}
                      onPress={!busy ? () => { setMessage(''); setManagingKeys(true); } : undefined}>
                      <NativeText textStyle={{ fontWeight: '600' }}>Manage service keys</NativeText>
                    </ListItem>
                  </Host>
                </View>
              ) : (
                <Host matchContents={{ vertical: true }} colorScheme={mode}>
                  <ListItem colors={{ containerColor: palette.background, contentColor: palette.text }}
                    onPress={!busy ? () => { setMessage(''); setManagingKeys(true); } : undefined}>
                    <NativeText>Manage service keys</NativeText>
                  </ListItem>
                </Host>
              )
            ) : null
          ) : <>
          {android ? <Text accessibilityRole="header" style={[typography.title, { color: palette.text }]}>Service keys</Text> : null}
          <Text accessibilityRole="header" style={[typography.heading, { color: palette.text }]}>{services[service].label}</Text>
          <Text style={{ color: palette.muted }}>
            {availabilityDescription}
            {' '}Keys are saved separately. Changing service does not transfer your key or restart existing jobs.
          </Text>
          <Text style={{ color: palette.text }}>
            {keyStatus}
          </Text>
          {canConfigureKey ? <>
          <Text style={{ color: palette.text }}>
            {isOpenAI ? "M4A recordings under 25 MB." : "Pro supports recordings up to 4 hours and 512 MiB."}
          </Text>
          <Host matchContents={{ vertical: true }} style={{ width: "100%" }}>
            <TextInput
              accessibilityLabel={isOpenAI ? "OpenAI API key" : `${service} InnoSage Pro API key`}
              placeholder={isOpenAI ? "OpenAI API key" : `${service === "production" ? "Production" : "Staging"} Pro API key`}
              value={key}
              onChangeText={(text) => setHasKey(!!text.trim())}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
              textStyle={{ color: palette.text }}
              style={{
                width: "100%",
                borderColor: palette.border,
                borderWidth: 1,
                padding: spacing.md,
              }}
            />
          </Host>
          <ActionButton title={busy ? "Checking…" : "Verify and save key"} variant="primary"
            disabled={busy || !hasKey} onPress={save} />
          </> : null}
          {configured === true ? (
            <ActionButton title="Remove key" variant="outlined" disabled={busy} onPress={remove} />
          ) : null}
          </>}
          {message ? (
            <Text
              accessibilityLiveRegion="polite"
              style={{ color: palette.text }}
            >
              {message}
            </Text>
          ) : null}

        </ScrollView>
        </KeyboardAvoidingView>
      </DetailShell>
    </Modal>
  );
}

const styles = StyleSheet.create({
  iosGroup: {
    borderRadius: 12,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
});
