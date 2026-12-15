/**
 * Native Content Library (Privyr-style):
 * Compact search + Messages | Files | Pages tabs, calm grouped inset rows with hairline dividers,
 * trailing 1-tap Send action, and Send to Lead modal with live @clientName merge.
 */
import { useMemo, useState } from "react";
import {
  Alert,
  Linking,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { router, Stack } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Avatar, Button, Chip, EmptyState, Icon, Loading } from "@/components/ui";
import { LoadError, NoAccess, SearchBox } from "@/components/m1-work";
import { noAccess } from "@/lib/contacts-queries";
import type { ContactView } from "@/lib/contacts";
import {
  buildSmsUrl,
  buildWhatsAppUrl,
  humanLeadSource,
  renderClientMerge,
} from "@/lib/lead-format";
import { useSession } from "@/lib/session";
import { isApiError } from "@/api/transport";
import { colors, font, radius, space, TOUCH } from "@/theme";

type ContentTab = "messages" | "files" | "pages";
type SendChannel = "whatsapp_link" | "sms" | "email";

interface MessageTemplateRow {
  id: string;
  title: string;
  channel: "whatsapp" | "email" | "sms" | "call";
  subject?: string | null;
  body: string;
}

interface TrackedAssetRow {
  id: string;
  kind: "pdf" | "page" | "link";
  title: string;
  description?: string | null;
  fileName?: string | null;
  pageCount?: number | null;
  externalUrl?: string | null;
}

interface LeadPickRow extends ContactView {
  phoneE164?: string | null;
  whatsappId?: string | null;
  leadSource?: string | null;
}

type SelectedItem =
  | { type: "template"; item: MessageTemplateRow }
  | { type: "asset"; item: TrackedAssetRow };

const CHANNELS: { id: SendChannel; label: string }[] = [
  { id: "whatsapp_link", label: "WhatsApp" },
  { id: "sms", label: "SMS" },
  { id: "email", label: "Email" },
];

function leadName(c: LeadPickRow): string {
  return (c.name || "").trim() || (c.phone || c.phoneE164 || "").trim() || (c.email || "").trim() || "Lead";
}

function channelLabel(ch: string): string {
  if (ch === "whatsapp") return "WhatsApp";
  if (ch === "sms") return "SMS";
  if (ch === "email") return "Email";
  if (ch === "call") return "Call";
  return "Message";
}

async function openHandoff(url: string, label: string) {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert(`Could not open ${label}`, "Check that the app is installed on this phone.");
  }
}

export default function LeadsContentScreen() {
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const { transport, me, status } = useSession();
  const signedIn = status === "signedIn";

  const [tab, setTab] = useState<ContentTab>("messages");
  const [search, setSearch] = useState("");

  // Send to Lead modal state
  const [selected, setSelected] = useState<SelectedItem | null>(null);
  const [leadQuery, setLeadQuery] = useState("");
  const [pickedLead, setPickedLead] = useState<LeadPickRow | null>(null);
  const [sendChannel, setSendChannel] = useState<SendChannel>("whatsapp_link");
  const [customBody, setCustomBody] = useState("");

  const templatesQuery = useQuery({
    queryKey: ["crm-engage-templates"],
    enabled: signedIn,
    retry: false,
    queryFn: () => transport.request<{ templates: MessageTemplateRow[] }>("GET", "/crm/engage/templates"),
  });

  const assetsQuery = useQuery({
    queryKey: ["crm-engage-assets"],
    enabled: signedIn,
    retry: false,
    queryFn: () => transport.request<{ assets: TrackedAssetRow[] }>("GET", "/crm/engage/assets"),
  });

  const leadsPickerQuery = useQuery({
    queryKey: ["crm-content-lead-picker"],
    enabled: signedIn && !!selected,
    retry: false,
    queryFn: async () => {
      try {
        return await transport.request<{ contacts: LeadPickRow[] }>("GET", "/crm/leads/contacts?limit=150");
      } catch (err) {
        if (isApiError(err) && err.status === 404) {
          return await transport.request<{ contacts: LeadPickRow[] }>("GET", "/contacts?limit=100");
        }
        throw err;
      }
    },
  });

  const sendMutation = useMutation({
    mutationFn: async () => {
      if (!selected || !pickedLead) throw new Error("Choose a lead first.");
      const name = leadName(pickedLead);
      const phone = pickedLead.whatsappId || pickedLead.phoneE164 || pickedLead.phone;
      let bodyToSend = customBody.trim();
      let assetId: string | undefined;

      if (selected.type === "asset") {
        assetId = selected.item.id;
        try {
          const link = await transport.request<{ id: string; token: string; path: string; url: string }>(
            "POST",
            "/crm/engage/tracked-links",
            { assetId: selected.item.id, contactId: pickedLead.id },
          );
          if (link.url && !bodyToSend.includes(link.url)) {
            bodyToSend = bodyToSend ? `${bodyToSend}\n${link.url}` : link.url;
          }
        } catch {
          // Proceed and let outreach/send attach assetId if supported
        }
      }

      const subject =
        selected.type === "template"
          ? selected.item.subject || selected.item.title
          : selected.item.title;

      try {
        const res = await transport.request<{
          outboundId: string;
          renderedBody: string;
          handoffUrl: string | null;
        }>("POST", "/crm/engage/outreach/send", {
          requestId: `mob_cnt_${pickedLead.id}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          contactId: pickedLead.id,
          channel: sendChannel,
          body: bodyToSend,
          subject: sendChannel === "email" ? subject : undefined,
          assetId,
          senderName: me?.user?.name || undefined,
          humanInitiated: true,
        });
        return { handoffUrl: res.handoffUrl, channel: sendChannel, lead: pickedLead, merged: res.renderedBody, subject };
      } catch (err) {
        if (isApiError(err) && err.status === 404) {
          const merged = renderClientMerge(bodyToSend, name, pickedLead.email, phone);
          const fallbackUrl =
            sendChannel === "whatsapp_link"
              ? buildWhatsAppUrl(phone, merged)
              : sendChannel === "sms"
                ? buildSmsUrl(pickedLead.phoneE164 || pickedLead.phone, merged)
                : null;
          return { handoffUrl: fallbackUrl, channel: sendChannel, lead: pickedLead, merged, subject };
        }
        throw err;
      }
    },
    onSuccess: (res) => {
      const targetEmail = res.lead.email;
      setSelected(null);
      setPickedLead(null);
      setLeadQuery("");
      qc.invalidateQueries({ queryKey: ["crm-tracked-views", res.lead.id] });
      qc.invalidateQueries({ queryKey: ["crm-lead-timeline", res.lead.id] });

      if (res.handoffUrl) {
        openHandoff(res.handoffUrl, res.channel === "sms" ? "Messages" : "WhatsApp");
      } else if (res.channel === "email" && targetEmail) {
        router.push({ pathname: "/compose", params: { to: targetEmail } });
      } else {
        Alert.alert("Sent to lead", "Logged to the lead timeline.");
      }
    },
    onError: (err) => {
      Alert.alert("Could not send content", err instanceof Error ? err.message : "Please try again.");
    },
  });

  const openSendModal = (entry: SelectedItem) => {
    setSelected(entry);
    setPickedLead(null);
    setLeadQuery("");
    if (entry.type === "template") {
      setCustomBody(entry.item.body);
      setSendChannel(
        entry.item.channel === "email"
          ? "email"
          : entry.item.channel === "sms"
            ? "sms"
            : "whatsapp_link",
      );
    } else {
      setCustomBody(`Hi @clientName, sharing "${entry.item.title}" for your review.`);
      setSendChannel("whatsapp_link");
    }
  };

  const term = search.trim().toLowerCase();
  const templates = useMemo(
    () =>
      (templatesQuery.data?.templates ?? []).filter(
        (t) => !term || t.title.toLowerCase().includes(term) || t.body.toLowerCase().includes(term),
      ),
    [templatesQuery.data?.templates, term],
  );

  const allAssets = useMemo(() => assetsQuery.data?.assets ?? [], [assetsQuery.data?.assets]);
  const files = useMemo(
    () =>
      allAssets.filter(
        (a) =>
          (a.kind === "pdf" || a.kind === "link") &&
          (!term || a.title.toLowerCase().includes(term) || (a.description ?? "").toLowerCase().includes(term)),
      ),
    [allAssets, term],
  );
  const pages = useMemo(
    () =>
      allAssets.filter(
        (a) =>
          a.kind === "page" &&
          (!term || a.title.toLowerCase().includes(term) || (a.description ?? "").toLowerCase().includes(term)),
      ),
    [allAssets, term],
  );

  const pickerLeads = useMemo(() => {
    const all = leadsPickerQuery.data?.contacts ?? [];
    const q = leadQuery.trim().toLowerCase();
    return all
      .filter((c) => !q || [c.name, c.phone, c.phoneE164, c.email].some((v) => (v ?? "").toLowerCase().includes(q)))
      .slice(0, 20);
  }, [leadsPickerQuery.data?.contacts, leadQuery]);

  const livePreview = pickedLead
    ? renderClientMerge(
        customBody,
        leadName(pickedLead),
        pickedLead.email,
        pickedLead.phoneE164 || pickedLead.phone,
      )
    : renderClientMerge(customBody, "Alex", null, null);

  const header = <Stack.Screen options={{ title: "Content Library" }} />;

  if (noAccess(templatesQuery.error) || noAccess(assetsQuery.error)) {
    return <>{header}<NoAccess what="Content Library" /></>;
  }

  const onRefresh = () => {
    templatesQuery.refetch();
    assetsQuery.refetch();
  };

  const loading = tab === "messages" ? templatesQuery.isPending : assetsQuery.isPending;
  const err = tab === "messages" ? templatesQuery.error : assetsQuery.error;

  return (
    <View style={s.screen} testID="leads-content-screen">
      {header}
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={{ paddingTop: space.sm, paddingBottom: insets.bottom + space.xxl, gap: space.sm }}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={templatesQuery.isRefetching || assetsQuery.isRefetching}
            onRefresh={onRefresh}
          />
        }
      >
        <SearchBox
          value={search}
          onChange={setSearch}
          label="Search content library"
          placeholder="Search messages, files, or pages"
          testID="leads-content-search"
        />

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: space.lg, gap: 6 }}
          testID="leads-content-tabs"
        >
          <Chip
            label="Messages"
            selected={tab === "messages"}
            count={templates.length}
            onPress={() => setTab("messages")}
          />
          <Chip
            label="Files"
            selected={tab === "files"}
            count={files.length}
            onPress={() => setTab("files")}
          />
          <Chip
            label="Pages"
            selected={tab === "pages"}
            count={pages.length}
            onPress={() => setTab("pages")}
          />
        </ScrollView>

        {loading ? (
          <Loading label="Loading content library" rows={5} />
        ) : err ? (
          <LoadError title="Could not load content" error={err} onRetry={onRefresh} />
        ) : tab === "messages" ? (
          templates.length === 0 ? (
            <EmptyState
              icon="message-square"
              title="No message templates yet"
              body="Save quick replies with @clientName on the web and send them in one tap here."
              art={null}
            />
          ) : (
            <View style={s.groupCard} testID="content-messages-list">
              {templates.map((tpl, idx) => (
                <View key={tpl.id}>
                  <Pressable
                    onPress={() => openSendModal({ type: "template", item: tpl })}
                    accessibilityRole="button"
                    accessibilityLabel={`Send ${tpl.title}`}
                    testID={`send-template-${tpl.id}`}
                    style={({ pressed }) => [s.itemRow, pressed && { backgroundColor: colors.hover }]}
                  >
                    <View style={[s.itemIcon, { backgroundColor: colors.brandSoft }]}>
                      <Icon name="message-square" size={16} color={colors.brand} />
                    </View>
                    <View style={s.itemMain}>
                      <View style={s.itemHeader}>
                        <Text style={[font.body, { fontSize: 15.5, fontWeight: "600", flex: 1 }]} numberOfLines={1}>
                          {tpl.title}
                        </Text>
                        <Text style={[font.tiny, { color: colors.brand, fontWeight: "600" }]}>
                          {channelLabel(tpl.channel)}
                        </Text>
                      </View>
                      <Text style={font.small} numberOfLines={2}>
                        {tpl.body}
                      </Text>
                    </View>
                    <View style={s.sendIconCircle}>
                      <Icon name="send" size={15} color={colors.brand} />
                    </View>
                  </Pressable>
                  {idx < templates.length - 1 ? <View style={s.sepInset} /> : null}
                </View>
              ))}
            </View>
          )
        ) : tab === "files" ? (
          files.length === 0 ? (
            <EmptyState
              icon="file-text"
              title="No tracked files yet"
              body="Upload PDFs or brochures on the web to track page views and dwell time."
              art={null}
            />
          ) : (
            <View style={s.groupCard} testID="content-files-list">
              {files.map((file, idx) => {
                const meta = [
                  file.kind === "pdf" ? "PDF" : "Link",
                  file.pageCount ? `${file.pageCount} ${file.pageCount === 1 ? "page" : "pages"}` : null,
                  file.fileName,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <View key={file.id}>
                    <Pressable
                      onPress={() => openSendModal({ type: "asset", item: file })}
                      accessibilityRole="button"
                      accessibilityLabel={`Send ${file.title}`}
                      testID={`send-asset-${file.id}`}
                      style={({ pressed }) => [s.itemRow, pressed && { backgroundColor: colors.hover }]}
                    >
                      <View style={[s.itemIcon, { backgroundColor: colors.okSoft }]}>
                        <Icon name="file-text" size={16} color={colors.ok} />
                      </View>
                      <View style={s.itemMain}>
                        <Text style={[font.body, { fontSize: 15.5, fontWeight: "600" }]} numberOfLines={1}>
                          {file.title}
                        </Text>
                        <Text style={[font.tiny, s.tabular]} numberOfLines={1}>
                          {meta || "Tracked file"}
                        </Text>
                        {file.description ? (
                          <Text style={font.small} numberOfLines={1}>
                            {file.description}
                          </Text>
                        ) : null}
                      </View>
                      <View style={s.sendIconCircle}>
                        <Icon name="send" size={15} color={colors.brand} />
                      </View>
                    </Pressable>
                    {idx < files.length - 1 ? <View style={s.sepInset} /> : null}
                  </View>
                );
              })}
            </View>
          )
        ) : pages.length === 0 ? (
          <EmptyState
            icon="globe"
            title="No tracked pages yet"
            body="Create personalized landing pages on the web and share tracked links here."
            art={null}
          />
        ) : (
          <View style={s.groupCard} testID="content-pages-list">
            {pages.map((page, idx) => (
              <View key={page.id}>
                <Pressable
                  onPress={() => openSendModal({ type: "asset", item: page })}
                  accessibilityRole="button"
                  accessibilityLabel={`Send ${page.title}`}
                  testID={`send-asset-${page.id}`}
                  style={({ pressed }) => [s.itemRow, pressed && { backgroundColor: colors.hover }]}
                >
                  <View style={[s.itemIcon, { backgroundColor: colors.brandSoft }]}>
                    <Icon name="globe" size={16} color={colors.brand} />
                  </View>
                  <View style={s.itemMain}>
                    <Text style={[font.body, { fontSize: 15.5, fontWeight: "600" }]} numberOfLines={1}>
                      {page.title}
                    </Text>
                    <Text style={font.tiny} numberOfLines={1}>
                      {page.description || "Tracked page"}
                    </Text>
                  </View>
                  <View style={s.sendIconCircle}>
                    <Icon name="send" size={15} color={colors.brand} />
                  </View>
                </Pressable>
                {idx < pages.length - 1 ? <View style={s.sepInset} /> : null}
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      {/* Send to Lead Modal */}
      <Modal
        visible={!!selected}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setSelected(null)}
      >
        <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top || space.lg }} testID="send-to-lead-modal">
          <View style={s.modalHeader}>
            <View style={{ flex: 1 }}>
              <Text style={font.heading}>Send to Lead</Text>
              {selected ? (
                <Text style={font.tiny} numberOfLines={1}>
                  {selected.item.title}
                </Text>
              ) : null}
            </View>
            <Pressable
              onPress={() => setSelected(null)}
              accessibilityRole="button"
              accessibilityLabel="Close Send to Lead"
              style={s.modalClose}
              testID="send-to-lead-close"
            >
              <Icon name="x" size={22} color={colors.fg} />
            </Pressable>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}
          >
            <View style={{ gap: 6 }}>
              <Text style={s.stepLabel}>1. Choose lead</Text>
              <TextInput
                value={leadQuery}
                onChangeText={setLeadQuery}
                placeholder="Search lead by name, phone, or email"
                placeholderTextColor={colors.subtle}
                style={s.input}
                testID="send-lead-search"
              />
              {leadsPickerQuery.isPending ? (
                <Loading label="Loading leads" rows={2} />
              ) : (
                <View style={s.pickerGroup}>
                  {pickerLeads.map((lead, idx) => {
                    const isPicked = pickedLead?.id === lead.id;
                    const name = leadName(lead);
                    return (
                      <View key={lead.id}>
                        <Pressable
                          onPress={() => setPickedLead(lead)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: isPicked }}
                          testID={`pick-lead-${lead.id}`}
                          style={({ pressed }) => [
                            s.pickRow,
                            isPicked && { backgroundColor: colors.brandSoft },
                            pressed && !isPicked && { backgroundColor: colors.hover },
                          ]}
                        >
                          <Avatar name={name} size={32} />
                          <View style={{ flex: 1 }}>
                            <Text style={[font.body, { fontSize: 15, fontWeight: "600" }]} numberOfLines={1}>
                              {name}
                            </Text>
                            <Text style={font.tiny} numberOfLines={1}>
                              {[lead.phone || lead.phoneE164 || lead.email, humanLeadSource(lead.leadSource ?? lead.source)]
                                .filter(Boolean)
                                .join(" · ")}
                            </Text>
                          </View>
                          {isPicked ? <Icon name="check-circle" size={18} color={colors.brand} /> : null}
                        </Pressable>
                        {idx < pickerLeads.length - 1 ? <View style={s.pickerSep} /> : null}
                      </View>
                    );
                  })}
                </View>
              )}
            </View>

            <View style={{ gap: 6 }}>
              <Text style={s.stepLabel}>2. Channel</Text>
              <View style={{ flexDirection: "row", gap: space.xs }}>
                {CHANNELS.map((ch) => (
                  <Chip
                    key={ch.id}
                    label={ch.label}
                    selected={sendChannel === ch.id}
                    onPress={() => setSendChannel(ch.id)}
                  />
                ))}
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={s.stepLabel}>3. Message</Text>
              <TextInput
                value={customBody}
                onChangeText={setCustomBody}
                multiline
                placeholder="Write a message with @clientName..."
                placeholderTextColor={colors.subtle}
                style={s.multilineInput}
                testID="send-lead-body"
              />
              <View style={s.previewBox}>
                <Text style={[font.tiny, { fontWeight: "600" }]}>
                  {pickedLead ? `Preview for ${leadName(pickedLead)}` : "Sample @clientName preview"}
                </Text>
                <Text style={font.small}>{livePreview}</Text>
                {selected?.type === "asset" ? (
                  <Text style={[font.tiny, { color: colors.brand, marginTop: 2 }]}>
                    Includes a personalized tracked link (/t/...) with view notifications.
                  </Text>
                ) : null}
              </View>
            </View>

            <Button
              label={
                sendChannel === "whatsapp_link"
                  ? "Send via WhatsApp"
                  : sendChannel === "sms"
                    ? "Send via SMS"
                    : "Send via Email"
              }
              icon="send"
              disabled={!pickedLead}
              loading={sendMutation.isPending}
              onPress={() => sendMutation.mutate()}
              testID="send-to-lead-confirm"
            />
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  groupCard: {
    marginHorizontal: space.lg,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: "hidden",
  },
  itemRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: 12,
    minHeight: 64,
  },
  itemIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  itemMain: {
    flex: 1,
    gap: 2,
    minWidth: 0,
  },
  itemHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  sendIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.brandSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  sepInset: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
    marginLeft: space.md + 34 + space.md,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  modalClose: {
    minWidth: TOUCH,
    minHeight: TOUCH,
    alignItems: "center",
    justifyContent: "center",
  },
  stepLabel: { color: colors.muted, fontSize: 13.5, fontWeight: "600" },
  input: {
    minHeight: TOUCH,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
    color: colors.fg,
    paddingHorizontal: space.md,
    fontSize: 15,
  },
  multilineInput: {
    minHeight: 84,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
    color: colors.fg,
    padding: space.sm,
    fontSize: 15,
    textAlignVertical: "top",
  },
  pickerGroup: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    overflow: "hidden",
  },
  pickRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 10,
    minHeight: 52,
  },
  pickerSep: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.line,
    marginLeft: space.md + 32 + space.sm,
  },
  previewBox: {
    backgroundColor: colors.elevated,
    borderRadius: radius.md,
    padding: space.sm,
    gap: 2,
  },
  tabular: { fontVariant: ["tabular-nums"] },
});
