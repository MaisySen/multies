/**
 * MPAR4: Guided contract interview on the phone. Collects answers, validates required fields,
 * optionally schedules renewal reminder tasks, and generates a Doc via POST /contracts/generate.
 */
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Banner, Button, Card, Field, Loading } from "@/components/ui";
import { Problem, ScreenHeader } from "@/components/m3-ui";
import { tr } from "@/i18n";
import { colors, font, radius, space } from "@/theme";
import { validateContractAnswers, visibleQuestions } from "@/lib/mpar4";
import { useContractActions, useContractTemplate } from "@/lib/mpar4-queries";

export default function ContractInterviewScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const detail = useContractTemplate(id || "");
  const actions = useContractActions();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [reminders, setReminders] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!detail.data) return;
    setAnswers((prev) => {
      const next = { ...prev };
      for (const q of detail.data.template.questions) {
        if (q.defaultValue && next[q.key] === undefined) next[q.key] = q.defaultValue;
      }
      return next;
    });
  }, [detail.data]);

  const header = <ScreenHeader title={detail.data?.template.name ?? "Contract"} />;
  if (detail.isPending) {
    return (
      <View style={st.screen} testID="contract-detail">
        {header}
        <Loading label="Loading interview" rows={6} variant="task" />
      </View>
    );
  }
  if (detail.isError) {
    return (
      <View style={st.screen} testID="contract-error">
        {header}
        <Problem q={detail} what="Contract template" testID="contract" />
      </View>
    );
  }

  const tpl = detail.data.template;
  const shown = visibleQuestions(tpl.questions, answers);

  const onGenerate = async () => {
    const errs = validateContractAnswers(tpl.questions, answers);
    setErrors(errs);
    if (Object.keys(errs).length) {
      setSubmitError("Check the highlighted answers below.");
      return;
    }
    setSubmitError(null);
    try {
      const res = await actions.generate.mutateAsync({ templateId: tpl.id, answers, reminders });
      router.replace({ pathname: "/doc/[id]", params: { id: res.doc.id } });
    } catch (e) {
      setSubmitError(e instanceof Error ? e.message : "Could not generate contract.");
    }
  };

  return (
    <View style={st.screen} testID="contract-detail">
      {header}
      <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md, paddingBottom: insets.bottom + space.xxl }}>
        <Banner icon="info" text={`${tpl.jurisdiction} template. Review before sending or signing.`} />
        {submitError ? <Banner tone="bad" icon="alert-circle" text={submitError} /> : null}

        {shown.map((q) => {
          const val = answers[q.key] ?? "";
          if (q.type === "choice" || q.type === "yesno") {
            const opts = q.type === "yesno" ? [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }] : q.options ?? [];
            return (
              <Card key={q.key} style={{ padding: space.md, gap: space.sm }}>
                <Text style={font.headline}>{q.label}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
                  {opts.map((o) => {
                    const picked = val === o.value;
                    return (
                      <Pressable
                        key={o.value}
                        onPress={() => setAnswers((p) => ({ ...p, [q.key]: o.value }))}
                        testID={`contract-choice-${q.key}-${o.value}`}
                        style={[st.choice, picked && st.choiceActive]}
                      >
                        <Text style={[font.small, picked && { color: colors.brand, fontWeight: "600" }]}>{o.label}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {errors[q.key] ? <Text style={{ color: colors.bad, fontSize: 13 }}>{errors[q.key]}</Text> : null}
              </Card>
            );
          }

          return (
            <Field
              key={q.key}
              label={q.required ? `${q.label} *` : q.label}
              value={val}
              onChangeText={(v) => setAnswers((p) => ({ ...p, [q.key]: v }))}
              placeholder={q.placeholder}
              multiline={q.type === "textarea"}
              keyboardType={q.type === "email" ? "email-address" : q.type === "number" ? "numeric" : "default"}
              error={errors[q.key]}
              testID={`contract-input-${q.key}`}
            />
          );
        })}

        <Card style={{ padding: space.md, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md }}>
          <View style={{ flex: 1 }}>
            <Text style={font.headline}>{tr("m.mpar4.contracts_reminders")}</Text>
            <Text style={font.small}>Create tasks for notice deadlines and renewals.</Text>
          </View>
          <Switch value={reminders} onValueChange={setReminders} testID="contract-reminders-switch" />
        </Card>

        <Button
          label={tr("m.mpar4.contracts_generate")}
          onPress={() => void onGenerate()}
          loading={actions.generate.isPending}
          testID="contract-generate-btn"
        />
      </ScrollView>
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  choice: { paddingHorizontal: space.md, paddingVertical: 8, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.bg },
  choiceActive: { borderColor: colors.brand, backgroundColor: colors.brandSoft },
});
