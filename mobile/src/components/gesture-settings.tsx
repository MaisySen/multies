import { useState } from "react";
import { ActionSheet } from "./action-sheet";
import { GroupRow, InsetGroup } from "./grouped";
import { tl, tr } from "@/i18n";
import { MAIL_SWIPE_CHOICES, SWIPE_SLOTS, TASK_SWIPE_CHOICES, setPrefs, usePrefs, type MailSwipe, type SwipeSet, type TaskSwipe } from "@/lib/prefs";
import { tick } from "@/lib/haptics";

type Slot = keyof SwipeSet<string>;
type Picking = { list: "mail" | "tasks"; slot: Slot } | null;

/** R33: Settings rows for Haptics and the four swipe actions on mail and on tasks. */
export function GestureSettings() {
  const prefs = usePrefs();
  const [picking, setPicking] = useState<Picking>(null);
  const L = (en: string) => tl("m.swipe", en);
  const label = (list: "mail" | "tasks", id: string) => L((list === "mail" ? MAIL_SWIPE_CHOICES : TASK_SWIPE_CHOICES).find((c) => c.id === id)?.label ?? "None");
  const choices = picking?.list === "mail" ? MAIL_SWIPE_CHOICES : TASK_SWIPE_CHOICES;
  const current = picking ? (picking.list === "mail" ? prefs.mailSwipes : prefs.taskSwipes)[picking.slot] : null;
  const slotLabel = L(SWIPE_SLOTS.find((s) => s.id === picking?.slot)?.label ?? "");

  const pick = (id: string) => {
    if (!picking) return;
    if (picking.list === "mail") setPrefs({ mailSwipes: { ...prefs.mailSwipes, [picking.slot]: id as MailSwipe } });
    else setPrefs({ taskSwipes: { ...prefs.taskSwipes, [picking.slot]: id as TaskSwipe } });
    setPicking(null);
    tick();
  };

  return (
    <>
      <InsetGroup>
        <GroupRow
          label={tr("m.swipe.haptics")}
          sub={tr("m.swipe.haptics_note")}
          icon="zap"
          tile="purple"
          testID="haptics"
          toggle={{ value: prefs.haptics, onChange: (v) => { setPrefs({ haptics: v }); if (v) tick(); } }}
        />
      </InsetGroup>

      <InsetGroup header={tr("m.swipe.on_mail")}>
        {SWIPE_SLOTS.map((s) => (
          <GroupRow key={`mail-${s.id}`} icon={s.id.startsWith("right") ? "corner-up-right" : "corner-up-left"} tile="blue" label={L(s.label)} value={label("mail", prefs.mailSwipes[s.id])}
            onPress={() => setPicking({ list: "mail", slot: s.id })} testID={`swipe-mail-${s.id}`} />
        ))}
      </InsetGroup>

      <InsetGroup header={tr("m.swipe.on_tasks")} footer={tr("m.swipe.long_note")}>
        {SWIPE_SLOTS.map((s) => (
          <GroupRow key={`tasks-${s.id}`} icon={s.id.startsWith("right") ? "corner-up-right" : "corner-up-left"} tile="orange" label={L(s.label)} value={label("tasks", prefs.taskSwipes[s.id])}
            onPress={() => setPicking({ list: "tasks", slot: s.id })} testID={`swipe-tasks-${s.id}`} />
        ))}
      </InsetGroup>

      <ActionSheet visible={!!picking} title={slotLabel} subtitle={picking?.list === "mail" ? tr("m.swipe.mail") : tr("m.swipe.tasks")} testID="swipe-picker"
        options={choices.map((c) => ({ id: c.id, label: L(c.label), selected: c.id === current }))} onSelect={pick} onClose={() => setPicking(null)} />
    </>
  );
}
