/**
 * Reusable Native Phonebook Picker & Batch Sync modal backed by expo-contacts.
 * Supports single-contact quick fill (onPickSingle) and multi-select batch lead import
 * into /crm/leads/intake with created/merged/review summary reporting.
 */
import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar, Button, EmptyState, Icon } from "@/components/ui";
import { SearchBox } from "@/components/m1-work";
import {
  fetchPhonebookContacts,
  filterPhonebookContacts,
  importPhonebookContacts,
  type ExpoContactsModuleLike,
  type LeadIntakeTransportLike,
  type PhonebookContact,
  type PhonebookImportSummary,
} from "@/lib/phonebook-sync";
import { colors, font, radius, space, TOUCH } from "@/theme";

type LoadState = "idle" | "loading" | "granted" | "denied" | "unavailable";

export interface PhonebookPickerModalProps {
  visible: boolean;
  onClose: () => void;
  transport: LeadIntakeTransportLike;
  defaultCountryCode?: string;
  onPickSingle?: (contact: PhonebookContact) => void;
  onImported?: (summary: PhonebookImportSummary) => void;
  contactsModuleOverride?: ExpoContactsModuleLike | null;
}

export function PhonebookPickerModal({
  visible,
  onClose,
  transport,
  defaultCountryCode = "61",
  onPickSingle,
  onImported,
  contactsModuleOverride,
}: PhonebookPickerModalProps) {
  const insets = useSafeAreaInsets();
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [contacts, setContacts] = useState<PhonebookContact[]>([]);
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoadState("loading");
    setQuery("");
    setSelectedIds([]);

    void fetchPhonebookContacts(defaultCountryCode, contactsModuleOverride).then((res) => {
      if (!active) return;
      if (res.status === "granted") {
        setContacts(res.contacts);
        setLoadState("granted");
      } else {
        setContacts([]);
        setLoadState(res.status);
      }
    });

    return () => {
      active = false;
    };
  }, [visible, defaultCountryCode, contactsModuleOverride]);

  const filtered = useMemo(() => filterPhonebookContacts(contacts, query), [contacts, query]);

  const selectedContacts = useMemo(() => {
    const idSet = new Set(selectedIds);
    return contacts.filter((c) => idSet.has(c.id));
  }, [contacts, selectedIds]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  };

  const handleBatchImport = async () => {
    if (selectedContacts.length === 0 || importing) return;
    setImporting(true);
    try {
      const summary = await importPhonebookContacts(transport, selectedContacts, defaultCountryCode);
      onImported?.(summary);
      const parts: string[] = [];
      if (summary.created > 0) parts.push(`${summary.created} created`);
      if (summary.merged > 0) parts.push(`${summary.merged} merged`);
      if (summary.review > 0) parts.push(`${summary.review} sent to review`);
      if (summary.skipped > 0) parts.push(`${summary.skipped} skipped`);
      if (summary.failed > 0) parts.push(`${summary.failed} failed`);
      Alert.alert("Phonebook import complete", parts.join(", ") || "No contacts imported.");
      onClose();
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View
        style={[styles.sheet, { paddingTop: insets.top || space.lg }]}
        testID="phonebook-picker-modal"
      >
        <View style={styles.header}>
          <View>
            <Text style={font.heading}>Import from Phonebook</Text>
            <Text style={font.tiny}>
              {loadState === "granted"
                ? `${contacts.length} contact${contacts.length === 1 ? "" : "s"} with phone or email`
                : "Sync leads from this device"}
            </Text>
          </View>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Close Phonebook Picker"
            style={styles.closeBtn}
            testID="phonebook-close"
          >
            <Icon name="x" size={22} color={colors.fg} />
          </Pressable>
        </View>

        {loadState === "loading" || loadState === "idle" ? (
          <View style={styles.center}>
            <ActivityIndicator size="large" color={colors.brand} />
            <Text style={[font.small, { marginTop: space.md }]}>Reading device contacts...</Text>
          </View>
        ) : loadState === "unavailable" ? (
          <View style={styles.center}>
            <EmptyState
              icon="smartphone"
              title="Phonebook needs a native app build"
              body="Device contact sync works on iOS and Android builds with the Contacts permission enabled."
              action={<Button label="Close" variant="secondary" onPress={onClose} />}
              art={null}
            />
          </View>
        ) : loadState === "denied" ? (
          <View style={styles.center}>
            <EmptyState
              icon="alert-circle"
              title="Contacts access is off"
              body="Allow Contacts permission in phone settings to pick or import leads from your address book."
              action={
                <Button
                  label="Open Settings"
                  icon="external-link"
                  onPress={() => {
                    void Linking.openSettings().catch(() => undefined);
                  }}
                  testID="phonebook-open-settings"
                />
              }
              art={null}
            />
          </View>
        ) : (
          <>
            <View style={styles.searchWrap}>
              <SearchBox
                value={query}
                onChange={setQuery}
                label="Search phonebook"
                placeholder="Search name, phone, email, or company"
                testID="phonebook-search"
              />
            </View>

            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={[
                styles.listContent,
                { paddingBottom: Math.max(insets.bottom, space.lg) + 92 },
              ]}
            >
              {filtered.length === 0 ? (
                <EmptyState
                  icon="users"
                  title="No matching contacts"
                  body="Try a different name, phone number, or email."
                  art={null}
                />
              ) : (
                <View style={styles.groupCard}>
                  {filtered.map((item, idx) => {
                    const checked = selectedIds.includes(item.id);
                    const detail = [item.phoneE164 || item.phone, item.email, item.company]
                      .filter(Boolean)
                      .join(" | ");
                    return (
                      <View key={item.id}>
                        <Pressable
                          onPress={() => toggleSelect(item.id)}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked }}
                          style={({ pressed }) => [
                            styles.row,
                            pressed && { backgroundColor: colors.hover },
                          ]}
                          testID={`phonebook-row-${item.id}`}
                        >
                          <View
                            style={[
                              styles.checkbox,
                              checked
                                ? { backgroundColor: colors.brandFill, borderColor: colors.brandFill }
                                : { borderColor: colors.lineStrong, backgroundColor: colors.surface },
                            ]}
                          >
                            {checked ? <Icon name="check" size={14} color={colors.brandFg} /> : null}
                          </View>
                          <Avatar name={item.name} size={38} />
                          <View style={styles.rowBody}>
                            <Text style={styles.rowName} numberOfLines={1}>
                              {item.name}
                            </Text>
                            <Text style={font.tiny} numberOfLines={1}>
                              {detail || "No phone or email"}
                            </Text>
                          </View>
                          {onPickSingle ? (
                            <Pressable
                              onPress={() => {
                                onPickSingle(item);
                                onClose();
                              }}
                              accessibilityRole="button"
                              accessibilityLabel={`Use ${item.name}`}
                              style={styles.usePill}
                              testID={`phonebook-use-${item.id}`}
                            >
                              <Text style={styles.usePillText}>Use</Text>
                            </Pressable>
                          ) : null}
                        </Pressable>
                        {idx < filtered.length - 1 ? <View style={styles.sep} /> : null}
                      </View>
                    );
                  })}
                </View>
              )}
            </ScrollView>

            <View
              style={[
                styles.footer,
                { paddingBottom: Math.max(insets.bottom, space.md) },
              ]}
            >
              <Button
                label={
                  selectedContacts.length > 0
                    ? `Import ${selectedContacts.length} lead${selectedContacts.length === 1 ? "" : "s"}`
                    : "Select contacts to import"
                }
                icon="download"
                disabled={selectedContacts.length === 0}
                loading={importing}
                onPress={handleBatchImport}
                testID="phonebook-import-btn"
              />
            </View>
          </>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  closeBtn: {
    minWidth: TOUCH,
    minHeight: TOUCH,
    alignItems: "center",
    justifyContent: "center",
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space.xl,
  },
  searchWrap: {
    paddingHorizontal: space.lg,
    paddingTop: space.md,
    paddingBottom: space.sm,
  },
  listContent: {
    paddingHorizontal: space.lg,
    paddingTop: space.xs,
  },
  groupCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.lineStrong,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    minHeight: 62,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  rowBody: {
    flex: 1,
    gap: 2,
  },
  rowName: {
    fontSize: 15,
    fontWeight: "600",
    color: colors.fg,
  },
  usePill: {
    height: 32,
    paddingHorizontal: 12,
    borderRadius: radius.pill,
    backgroundColor: colors.brandSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  usePillText: {
    fontSize: 12.5,
    fontWeight: "600",
    color: colors.brand,
  },
  sep: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
    marginLeft: 56,
  },
  footer: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.lineStrong,
    paddingHorizontal: space.lg,
    paddingTop: space.md,
  },
});
