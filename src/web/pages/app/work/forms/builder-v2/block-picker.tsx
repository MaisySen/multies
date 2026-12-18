/**
 * Tally-style 2-pane Block Picker (Popover & Modal) for Forms Engine v2.
 * Covers all FORM_V2_BLOCK_TYPES grouped into 5 editorial categories, with instant
 * fuzzy search, keyboard navigation, and a live interactive mini-preview pane.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  FORM_V2_BLOCK_TYPES,
  type FormBlockType,
  type FormBlockV2,
} from "@/shared/form-engine-v2";
import { Button } from "@/web/components/ui/button";
import { Input } from "@/web/components/ui/input";
import {
  IconArrowRight,
  IconCalendar,
  IconCalendarClock,
  IconChatText,
  IconCheck,
  IconCheckCircle,
  IconCircleDot,
  IconClock,
  IconClose,
  IconCreditCard,
  IconDocs,
  IconFileUp,
  IconFlag,
  IconFunction,
  IconGauge,
  IconGlobe,
  IconGrid,
  IconHash,
  IconHeading2,
  IconImage,
  IconLayers,
  IconLink,
  IconListOrdered,
  IconMail,
  IconMapPin,
  IconMessageCircle,
  IconMic,
  IconMinus,
  IconPenLine,
  IconPhone,
  IconPlay,
  IconReceipt,
  IconRowsSplit,
  IconSearch,
  IconShieldCheck,
  IconSigma,
  IconSparkle,
  IconSquareCheck,
  IconStar,
  IconTable,
  IconText,
  IconVideo,
  type IconComponent,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";

export type BlockCategory =
  | "Questions"
  | "Choices & Scales"
  | "Screens & Layout"
  | "Payments & Scheduling"
  | "Logic & AI";

export const BLOCK_CATEGORIES: readonly BlockCategory[] = [
  "Questions",
  "Choices & Scales",
  "Screens & Layout",
  "Payments & Scheduling",
  "Logic & AI",
] as const;

export interface BlockCatalogEntry {
  type: FormBlockType;
  label: string;
  hint: string;
  category: BlockCategory;
  keywords: string;
  icon: IconComponent;
}

export const BLOCK_CATALOG_MAP: Record<FormBlockType, Omit<BlockCatalogEntry, "type">> = {
  // Questions
  text: {
    label: "Short text",
    hint: "Single-line text input for names, titles, or quick replies.",
    category: "Questions",
    keywords: "text input short line name string",
    icon: IconText,
  },
  textarea: {
    label: "Long text",
    hint: "Multi-line paragraph box for detailed stories or notes.",
    category: "Questions",
    keywords: "paragraph textarea multiline essay notes",
    icon: IconChatText,
  },
  email: {
    label: "Email address",
    hint: "Validated email input with optional 6-digit OTP verification.",
    category: "Questions",
    keywords: "mail contact otp address",
    icon: IconMail,
  },
  phone: {
    label: "Phone number",
    hint: "Mobile or telephone input with clean dial formatting.",
    category: "Questions",
    keywords: "tel mobile whatsapp sms call",
    icon: IconPhone,
  },
  url: {
    label: "Website link",
    hint: "Validated http or https link for portfolios and profiles.",
    category: "Questions",
    keywords: "website link portfolio linkedin github",
    icon: IconLink,
  },
  number: {
    label: "Number",
    hint: "Numeric input with optional minimum and maximum bounds.",
    category: "Questions",
    keywords: "integer quantity count age numeric",
    icon: IconHash,
  },
  currency: {
    label: "Currency amount",
    hint: "Formatted monetary input paired with a currency code.",
    category: "Questions",
    keywords: "money budget price dollars aud usd",
    icon: IconReceipt,
  },
  date: {
    label: "Date picker",
    hint: "Calendar date selection for deadlines, birthdays, or bookings.",
    category: "Questions",
    keywords: "calendar day deadline birthday",
    icon: IconCalendar,
  },
  time: {
    label: "Time picker",
    hint: "Time-of-day selector for shift windows or appointments.",
    category: "Questions",
    keywords: "clock hour schedule",
    icon: IconClock,
  },
  datetime: {
    label: "Date & time",
    hint: "Combined calendar date and time selector in one field.",
    category: "Questions",
    keywords: "timestamp schedule calendar clock",
    icon: IconCalendarClock,
  },
  address: {
    label: "Address",
    hint: "Structured street, city, state, postal code, and country lines.",
    category: "Questions",
    keywords: "shipping billing location street city zip",
    icon: IconMapPin,
  },
  country: {
    label: "Country",
    hint: "Searchable country dropdown list.",
    category: "Questions",
    keywords: "nation region location geo",
    icon: IconGlobe,
  },
  file: {
    label: "File upload",
    hint: "Drag-and-drop upload for PDFs, resumes, briefs, or photos.",
    category: "Questions",
    keywords: "attachment upload document pdf resume photo",
    icon: IconFileUp,
  },
  signature: {
    label: "Signature",
    hint: "Touch and mouse signature pad captured directly in the form.",
    category: "Questions",
    keywords: "sign esign contract draw autograph",
    icon: IconPenLine,
  },

  // Choices & Scales
  select: {
    label: "Single choice",
    hint: "Pick one option with keyboard shortcuts, optional scoring, and pricing.",
    category: "Choices & Scales",
    keywords: "radio dropdown multiple choice option pick",
    icon: IconCircleDot,
  },
  multiselect: {
    label: "Multiple choice (pick several)",
    hint: "Let respondents pick several options with score and price math.",
    category: "Choices & Scales",
    keywords: "checkboxes multi select tags options",
    icon: IconSquareCheck,
  },
  yes_no: {
    label: "Yes / No",
    hint: "Crisp binary choice with Y and N keyboard shortcuts.",
    category: "Choices & Scales",
    keywords: "boolean toggle true false binary",
    icon: IconCheckCircle,
  },
  checkbox: {
    label: "Consent checkbox",
    hint: "Single opt-in checkbox with optional CRM channel consent logging.",
    category: "Choices & Scales",
    keywords: "consent gdpr terms agree whatsapp email opt-in",
    icon: IconSquareCheck,
  },
  picture_choice: {
    label: "Picture choice",
    hint: "Visual image cards for products, styles, or catalog picks.",
    category: "Choices & Scales",
    keywords: "image cards visual photo gallery options",
    icon: IconGrid,
  },
  ranking: {
    label: "Ranking",
    hint: "Order options from most preferred to least preferred.",
    category: "Choices & Scales",
    keywords: "priority sort rank order list",
    icon: IconListOrdered,
  },
  matrix: {
    label: "Matrix grid",
    hint: "Rate multiple rows across shared columns in a compact table.",
    category: "Choices & Scales",
    keywords: "likert grid table rows columns survey",
    icon: IconTable,
  },
  rating: {
    label: "Rating",
    hint: "Interactive star, heart, or thumb rating scale.",
    category: "Choices & Scales",
    keywords: "stars review score heart thumb feedback",
    icon: IconStar,
  },
  nps: {
    label: "Net Promoter Score",
    hint: "Classic 0 to 10 recommendation strip with automatic NPS tracking.",
    category: "Choices & Scales",
    keywords: "nps 0 10 loyalty promoter feedback",
    icon: IconGauge,
  },
  opinion_scale: {
    label: "Opinion scale",
    hint: "Labeled numeric scale from disagree to agree.",
    category: "Choices & Scales",
    keywords: "likert scale slider opinion rating",
    icon: IconGauge,
  },

  // Screens & Layout
  welcome_screen: {
    label: "Welcome screen",
    hint: "Opening cover with hero headline, time estimate, and Start button.",
    category: "Screens & Layout",
    keywords: "cover intro hero start screen",
    icon: IconPlay,
  },
  statement: {
    label: "Statement",
    hint: "Focused interstitial note or context card between questions.",
    category: "Screens & Layout",
    keywords: "callout message info transition note",
    icon: IconMessageCircle,
  },
  end_screen: {
    label: "Thank you screen",
    hint: "Closing confirmation page with recall piping or redirect URL.",
    category: "Screens & Layout",
    keywords: "end closing thank you done redirect",
    icon: IconFlag,
  },
  page: {
    label: "New page",
    hint: "Split a long document form into calm multi-step pages.",
    category: "Screens & Layout",
    keywords: "page break step section next",
    icon: IconRowsSplit,
  },
  partial_submit_point: {
    label: "Partial checkpoint",
    hint: "Save progress silently mid-form so drop-offs are still captured.",
    category: "Screens & Layout",
    keywords: "checkpoint save partial progress lead capture",
    icon: IconCheck,
  },
  question_group: {
    label: "Question group",
    hint: "Group related fields under one numbered section header.",
    category: "Screens & Layout",
    keywords: "section group cluster container",
    icon: IconLayers,
  },
  heading: {
    label: "Heading",
    hint: "Editorial section title (H1, H2, or H3) to organize your form.",
    category: "Screens & Layout",
    keywords: "title h1 h2 h3 header section",
    icon: IconHeading2,
  },
  paragraph: {
    label: "Text block",
    hint: "Rich informational copy or instructions with @ recall support.",
    category: "Screens & Layout",
    keywords: "copy body text instructions description",
    icon: IconDocs,
  },
  divider: {
    label: "Divider",
    hint: "Subtle horizontal line to separate form sections cleanly.",
    category: "Screens & Layout",
    keywords: "line separator hr rule",
    icon: IconMinus,
  },
  image: {
    label: "Image",
    hint: "Display a photo, product visual, or diagram inside the flow.",
    category: "Screens & Layout",
    keywords: "photo picture banner graphic visual",
    icon: IconImage,
  },
  embed_media: {
    label: "Video or embed",
    hint: "Embed a Loom, YouTube, Vimeo, or external media frame.",
    category: "Screens & Layout",
    keywords: "video youtube loom vimeo iframe media",
    icon: IconVideo,
  },

  // Payments & Scheduling
  payment: {
    label: "Payment checkout",
    hint: "Collect fixed or dynamically calculated Stripe payments on submit.",
    category: "Payments & Scheduling",
    keywords: "stripe checkout pay card order invoice price",
    icon: IconCreditCard,
  },
  scheduler: {
    label: "Meeting scheduler",
    hint: "Embed live Multies booking slots directly inside your form.",
    category: "Payments & Scheduling",
    keywords: "calendar booking slot appointment meeting cal",
    icon: IconCalendarClock,
  },

  // Logic & AI
  hidden: {
    label: "Hidden field",
    hint: "Capture UTM tags or URL parameters silently without showing a field.",
    category: "Logic & AI",
    keywords: "utm query param tracking hidden metadata",
    icon: IconFunction,
  },
  calculated: {
    label: "Calculated field",
    hint: "Compute live quiz scores, quotes, or totals from previous answers.",
    category: "Logic & AI",
    keywords: "formula math score total calculator variable",
    icon: IconSigma,
  },
  ai_clarify: {
    label: "AI follow-up probe",
    hint: "Ask one smart clarifying question when a text answer is too brief.",
    category: "Logic & AI",
    keywords: "ai clarify follow up probe assistant",
    icon: IconSparkle,
  },
  ai_faq: {
    label: "AI FAQ helper",
    hint: "Let respondents ask grounded questions about pricing or policies.",
    category: "Logic & AI",
    keywords: "ai faq assistant help knowledge qa",
    icon: IconSparkle,
  },
  media_response: {
    label: "Video or audio reply",
    hint: "Let respondents record or upload a video or audio answer.",
    category: "Questions",
    keywords: "video audio voice recording mic camera reply media",
    icon: IconMic,
  },
  captcha: {
    label: "Bot protection (CAPTCHA)",
    hint: "Human verification challenge to stop automated spam submissions.",
    category: "Logic & AI",
    keywords: "captcha turnstile spam bot verification shield human",
    icon: IconShieldCheck,
  },
};

export const BLOCK_CATALOG: BlockCatalogEntry[] = FORM_V2_BLOCK_TYPES.map((type) => ({
  type,
  ...BLOCK_CATALOG_MAP[type],
}));

const OPTION_BLOCK_TYPES: ReadonlySet<FormBlockType> = new Set([
  "select",
  "multiselect",
  "picture_choice",
  "ranking",
]);

export function nextUniqueId(base: string, existing: Set<string>): string {
  const clean =
    base
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 44) || "block";
  let candidate = clean;
  let n = 1;
  while (existing.has(candidate)) {
    candidate = `${clean}_${n++}`;
  }
  return candidate;
}

export function createDefaultBlock(type: FormBlockType, existingIds: Set<string>, seedLabel?: string): FormBlockV2 {
  const meta = BLOCK_CATALOG_MAP[type];
  const id = nextUniqueId(type, existingIds);
  const label = seedLabel?.trim() || meta.label;
  const block: FormBlockV2 = {
    id,
    ref: id,
    type,
    label,
  };

  if (OPTION_BLOCK_TYPES.has(type)) {
    block.options = [
      { id: `${id}_opt_1`, label: "Option 1", value: "option_1" },
      { id: `${id}_opt_2`, label: "Option 2", value: "option_2" },
    ];
  } else if (type === "matrix") {
    block.matrixRows = [
      { id: `${id}_row_1`, label: "Quality", value: "quality" },
      { id: `${id}_row_2`, label: "Speed", value: "speed" },
    ];
    block.matrixCols = [
      { id: `${id}_col_1`, label: "Low", value: "low" },
      { id: `${id}_col_2`, label: "Medium", value: "medium" },
      { id: `${id}_col_3`, label: "High", value: "high" },
    ];
  } else if (type === "rating") {
    block.min = 1;
    block.max = 5;
    block.ratingIcon = "star";
  } else if (type === "nps") {
    block.min = 0;
    block.max = 10;
    block.scaleLowLabel = "Not likely";
    block.scaleHighLabel = "Very likely";
  } else if (type === "opinion_scale") {
    block.min = 1;
    block.max = 7;
    block.scaleLowLabel = "Disagree";
    block.scaleHighLabel = "Agree";
  } else if (type === "currency") {
    block.currency = "AUD";
  } else if (type === "heading") {
    block.headingLevel = 2;
  } else if (type === "welcome_screen") {
    block.buttonLabel = "Start";
    block.showTimeEstimate = true;
  } else if (type === "end_screen") {
    block.label = "Thank you";
    block.description = "We have received your response.";
  } else if (type === "hidden") {
    block.hiddenKey = "utm_source";
    block.label = "utm_source";
  } else if (type === "calculated") {
    block.variableName = "score";
    block.formula = "score";
  } else if (type === "payment") {
    block.paymentCurrency = "AUD";
    block.paymentAmountCents = 2500;
    block.paymentLabel = "Order payment";
  } else if (type === "ai_clarify") {
    block.aiMaxProbes = 1;
  } else if (type === "file") {
    block.maxFiles = 3;
    block.maxFileMb = 10;
  } else if (type === "checkbox") {
    block.consentText = "I agree to be contacted regarding this request.";
  } else if (type === "media_response") {
    block.allowVideoAnswer = true;
    block.allowAudioAnswer = true;
  } else if (type === "captcha") {
    block.label = "Verify you are human";
    block.required = true;
  }

  return block;
}

function fuzzyScore(query: string, entry: BlockCatalogEntry): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const label = entry.label.toLowerCase();
  const typeNorm = entry.type.replace(/_/g, " ");
  const hay = `${label} ${entry.category.toLowerCase()} ${entry.hint.toLowerCase()} ${entry.keywords.toLowerCase()} ${entry.type} ${typeNorm}`;
  if (label.startsWith(q)) return 100;
  if (label.includes(q)) return 80;
  if (typeNorm.startsWith(q) || entry.type.startsWith(q)) return 75;
  if (hay.includes(q)) return 55;
  // Subsequence fuzzy match on label + keywords
  let qi = 0;
  for (let i = 0; i < hay.length && qi < q.length; i++) {
    if (hay[i] === q[qi]) qi++;
  }
  return qi === q.length ? 25 : 0;
}

/** Interactive mini-preview for the right pane of the 2-pane block picker. */
function BlockMiniPreview({ entry }: { entry: BlockCatalogEntry }) {
  const [stars, setStars] = useState(4);
  const [npsVal, setNpsVal] = useState(9);
  const [opinionVal, setOpinionVal] = useState(5);
  const [pickedSingle, setPickedSingle] = useState("A");
  const [pickedMulti, setPickedMulti] = useState<string[]>(["A"]);
  const [yesNo, setYesNo] = useState<"yes" | "no">("yes");
  const [checked, setChecked] = useState(true);
  const [slot, setSlot] = useState("10:30 AM");
  const [sampleText, setSampleText] = useState("");

  const toggleMulti = (k: string) =>
    setPickedMulti((prev) => (prev.includes(k) ? prev.filter((x) => x !== k) : [...prev, k]));

  switch (entry.type) {
    case "text":
    case "email":
    case "phone":
    case "url":
    case "number":
    case "currency": {
      const placeholder =
        entry.type === "email"
          ? "alex@studio.co"
          : entry.type === "phone"
            ? "+61 412 555 019"
            : entry.type === "url"
              ? "https://your-site.com"
              : entry.type === "number"
                ? "42"
                : entry.type === "currency"
                  ? "2,500.00"
                  : "Type your answer here...";
      return (
        <div className="space-y-2.5">
          <div className="text-[13px] font-semibold text-fg">
            {entry.type === "email"
              ? "What is your work email?"
              : entry.type === "phone"
                ? "Best phone number to reach you?"
                : entry.type === "url"
                  ? "Link to your website or portfolio"
                  : entry.type === "currency"
                    ? "What is your estimated budget?"
                    : entry.type === "number"
                      ? "How many seats do you need?"
                      : "What is your full name?"}
            <span className="ml-0.5 text-brand">*</span>
          </div>
          <div className="flex items-center gap-2 border-b border-line-strong pb-1.5">
            {entry.type === "currency" && (
              <span className="rounded bg-fill px-1.5 py-0.5 text-[11px] font-medium text-muted">AUD $</span>
            )}
            <input
              type="text"
              value={sampleText}
              onChange={(e) => setSampleText(e.target.value)}
              placeholder={placeholder}
              className="w-full bg-transparent text-xs text-fg placeholder:text-subtle focus:outline-none"
            />
          </div>
        </div>
      );
    }

    case "textarea":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Tell us about your project goals</div>
          <textarea
            rows={3}
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
            placeholder="Share timeline, deliverables, or links..."
            className="w-full resize-none rounded-lg border border-line bg-surface p-2 text-xs text-fg placeholder:text-subtle focus:border-brand focus:outline-none"
          />
        </div>
      );

    case "date":
    case "time":
    case "datetime":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">
            {entry.type === "time" ? "Preferred callback time" : "Target launch date"}
          </div>
          <div className="inline-flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-muted">
            <IconCalendar className="h-3.5 w-3.5 text-brand" />
            <span>
              {entry.type === "time"
                ? "09:30 AM"
                : entry.type === "datetime"
                  ? "24 Oct 2026, 10:00 AM"
                  : "24 Oct 2026"}
            </span>
          </div>
        </div>
      );

    case "address":
      return (
        <div className="space-y-1.5">
          <div className="text-[13px] font-semibold text-fg">Shipping address</div>
          <div className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[11px] text-subtle">
            120 Collins Street
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <div className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[11px] text-subtle">
              Melbourne
            </div>
            <div className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[11px] text-subtle">
              VIC 3000
            </div>
          </div>
        </div>
      );

    case "country":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Where are you based?</div>
          <div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2 text-xs text-fg">
            <span className="inline-flex items-center gap-1.5">
              <IconGlobe className="h-3.5 w-3.5 text-muted" />
              Australia
            </span>
            <span className="text-[10px] text-subtle">Select</span>
          </div>
        </div>
      );

    case "select":
    case "multiselect": {
      const isMulti = entry.type === "multiselect";
      const opts = [
        { key: "A", label: "Option 1" },
        { key: "B", label: "Option 2" },
        { key: "C", label: "Option 3" },
      ];
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">
            {isMulti ? "Which features matter most?" : "Choose your preferred plan"}
          </div>
          <div className="space-y-1.5">
            {opts.map((o) => {
              const active = isMulti ? pickedMulti.includes(o.key) : pickedSingle === o.key;
              return (
                <button
                  key={o.key}
                  type="button"
                  onClick={() => (isMulti ? toggleMulti(o.key) : setPickedSingle(o.key))}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition-colors",
                    active ? "border-brand bg-brand-soft/60 font-medium text-fg" : "border-line bg-surface text-muted hover:bg-hover",
                  )}
                >
                  <span
                    className={cn(
                      "inline-flex h-5 w-5 items-center justify-center rounded text-[10px] font-semibold",
                      active ? "bg-brand text-brand-fg" : "border border-line bg-fill text-muted",
                    )}
                  >
                    {o.key}
                  </span>
                  <span className="flex-1">{o.label}</span>
                  {active && <IconCheck className="h-3.5 w-3.5 text-brand" />}
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    case "yes_no":
      return (
        <div className="space-y-2.5">
          <div className="text-[13px] font-semibold text-fg">Would you like a follow-up call?</div>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { id: "yes", key: "Y", label: "Yes" },
                { id: "no", key: "N", label: "No" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setYesNo(opt.id)}
                className={cn(
                  "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors",
                  yesNo === opt.id
                    ? "border-brand bg-brand-soft/60 text-fg"
                    : "border-line bg-surface text-muted hover:bg-hover",
                )}
              >
                <span
                  className={cn(
                    "inline-flex h-5 w-5 items-center justify-center rounded text-[10px] font-semibold",
                    yesNo === opt.id ? "bg-brand text-brand-fg" : "border border-line bg-fill",
                  )}
                >
                  {opt.key}
                </span>
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        </div>
      );

    case "checkbox":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Communication consent</div>
          <button
            type="button"
            onClick={() => setChecked((v) => !v)}
            className="flex items-start gap-2 text-left text-xs text-muted"
          >
            <span
              className={cn(
                "mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                checked ? "border-brand bg-brand text-brand-fg" : "border-line-strong bg-surface",
              )}
            >
              {checked && <IconCheck className="h-3 w-3" />}
            </span>
            <span>I agree to receive updates about my enquiry.</span>
          </button>
        </div>
      );

    case "picture_choice":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Select a visual direction</div>
          <div className="grid grid-cols-2 gap-2">
            {["Editorial", "Minimal"].map((name, idx) => (
              <button
                key={name}
                type="button"
                onClick={() => setPickedSingle(idx === 0 ? "A" : "B")}
                className={cn(
                  "overflow-hidden rounded-lg border text-left transition-colors",
                  (idx === 0 ? "A" : "B") === pickedSingle ? "border-brand ring-1 ring-brand/40" : "border-line",
                )}
              >
                <div
                  className={cn(
                    "h-12 w-full",
                    idx === 0
                      ? "bg-gradient-to-br from-amber-100 to-orange-200"
                      : "bg-gradient-to-br from-slate-100 to-slate-300",
                  )}
                />
                <div className="bg-surface px-2 py-1 text-[11px] font-medium text-fg">{name}</div>
              </button>
            ))}
          </div>
        </div>
      );

    case "ranking":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Rank by priority</div>
          <div className="space-y-1">
            {["Speed", "Design craft", "Integrations"].map((item, idx) => (
              <div
                key={item}
                className="flex items-center gap-2 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs text-fg"
              >
                <span className="inline-flex h-4 w-4 items-center justify-center rounded bg-fill text-[10px] font-semibold text-muted">
                  {idx + 1}
                </span>
                <span>{item}</span>
              </div>
            ))}
          </div>
        </div>
      );

    case "matrix":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Rate each area</div>
          <div className="grid grid-cols-[1fr_repeat(3,32px)] items-center gap-y-1.5 text-[11px] text-muted">
            <span />
            <span className="text-center">Low</span>
            <span className="text-center">Mid</span>
            <span className="text-center">High</span>
            {["Quality", "Speed"].map((r, ri) => (
              <div key={r} className="contents">
                <span className="font-medium text-fg">{r}</span>
                {[0, 1, 2].map((ci) => (
                  <span key={ci} className="mx-auto flex h-3.5 w-3.5 items-center justify-center rounded-full border border-line-strong">
                    {(ri === 0 && ci === 2) || (ri === 1 && ci === 1) ? (
                      <span className="h-2 w-2 rounded-full bg-brand" />
                    ) : null}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      );

    case "rating":
      return (
        <div className="space-y-2.5">
          <div className="text-[13px] font-semibold text-fg">How would you rate your experience?</div>
          <div className="flex items-center gap-1.5">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setStars(n)}
                className={cn(
                  "inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors",
                  n <= stars
                    ? "border-amber-400/70 bg-amber-50 text-amber-500"
                    : "border-line bg-surface text-subtle hover:text-fg",
                )}
                aria-label={`${n} stars`}
              >
                <IconStar className="h-4 w-4" filled={n <= stars} />
              </button>
            ))}
          </div>
        </div>
      );

    case "nps":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">How likely are you to recommend us?</div>
          <div className="grid grid-cols-11 gap-0.5">
            {Array.from({ length: 11 }, (_, n) => (
              <button
                key={n}
                type="button"
                onClick={() => setNpsVal(n)}
                className={cn(
                  "h-7 rounded text-[10px] font-semibold tabular-nums transition-colors",
                  npsVal === n
                    ? "bg-brand text-brand-fg"
                    : "border border-line bg-surface text-muted hover:bg-hover",
                )}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-subtle">
            <span>Not likely</span>
            <span>Very likely</span>
          </div>
        </div>
      );

    case "opinion_scale":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Onboarding felt smooth and clear</div>
          <div className="grid grid-cols-7 gap-1">
            {[1, 2, 3, 4, 5, 6, 7].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setOpinionVal(n)}
                className={cn(
                  "h-7 rounded text-[11px] font-semibold tabular-nums",
                  opinionVal === n
                    ? "bg-brand text-brand-fg"
                    : "border border-line bg-surface text-muted hover:bg-hover",
                )}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="flex justify-between text-[10px] text-subtle">
            <span>Disagree</span>
            <span>Agree</span>
          </div>
        </div>
      );

    case "welcome_screen":
      return (
        <div className="space-y-2.5 text-center">
          <div className="mx-auto inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-[10px] font-medium text-brand-hover">
            Takes 1 min
          </div>
          <div className="text-sm font-bold text-fg">Let us build something great</div>
          <p className="text-[11px] text-muted">Answer 4 quick questions to get started.</p>
          <span className="inline-flex items-center gap-1 rounded-lg bg-brand px-3.5 py-1.5 text-xs font-semibold text-brand-fg">
            Start <IconArrowRight className="h-3 w-3" />
          </span>
        </div>
      );

    case "statement":
      return (
        <div className="space-y-2">
          <div className="text-sm font-semibold text-fg">Almost there!</div>
          <p className="text-xs leading-relaxed text-muted">
            Next, share your preferred timeline and any links you want our team to review.
          </p>
        </div>
      );

    case "end_screen":
      return (
        <div className="space-y-2 text-center">
          <div className="mx-auto inline-flex h-8 w-8 items-center justify-center rounded-full bg-ok-soft text-ok">
            <IconCheck className="h-4 w-4" />
          </div>
          <div className="text-sm font-bold text-fg">Thanks for submitting</div>
          <p className="text-[11px] text-muted">We sent a receipt to your inbox.</p>
        </div>
      );

    case "page":
      return (
        <div className="flex items-center gap-2 py-3 text-[11px] font-medium text-muted">
          <span className="h-px flex-1 border-t border-dashed border-line-strong" />
          <span className="rounded-full border border-line bg-surface px-2.5 py-0.5">Page 2</span>
          <span className="h-px flex-1 border-t border-dashed border-line-strong" />
        </div>
      );

    case "partial_submit_point":
      return (
        <div className="rounded-lg border border-dashed border-brand/40 bg-brand-soft/30 px-3 py-2.5 text-center text-[11px] text-brand-hover">
          Saves partial progress automatically when respondents pass this step.
        </div>
      );

    case "question_group":
      return (
        <div className="space-y-1.5 rounded-lg border border-line bg-surface p-2.5">
          <div className="text-xs font-semibold text-fg">Section 1: Contact details</div>
          <div className="h-2 w-2/3 rounded bg-fill" />
          <div className="h-2 w-1/2 rounded bg-fill" />
        </div>
      );

    case "heading":
      return (
        <div className="space-y-1">
          <div className="text-base font-bold tracking-tight text-fg">Project Overview</div>
          <div className="text-[11px] text-subtle">Section heading (H1, H2, or H3)</div>
        </div>
      );

    case "paragraph":
      return (
        <p className="text-xs leading-relaxed text-muted">
          Add editorial context, instructions, or personalized <code className="rounded bg-fill px-1 text-[10px]">{"{{name}}"}</code> recall text anywhere in your form.
        </p>
      );

    case "divider":
      return (
        <div className="py-5">
          <div className="h-px w-full bg-line-strong" />
        </div>
      );

    case "image":
    case "embed_media":
      return (
        <div className="flex h-24 flex-col items-center justify-center rounded-lg border border-dashed border-line-strong bg-fill/50 text-xs text-muted">
          {entry.type === "embed_media" ? (
            <IconVideo className="mb-1 h-5 w-5 text-subtle" />
          ) : (
            <IconImage className="mb-1 h-5 w-5 text-subtle" />
          )}
          <span>{entry.type === "embed_media" ? "Embedded video preview" : "Full-width image frame"}</span>
        </div>
      );

    case "file":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Attach project brief</div>
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-line-strong bg-surface py-4 text-[11px] text-muted">
            <IconFileUp className="mb-1 h-4 w-4 text-brand" />
            <span>Drop files here or click to browse</span>
          </div>
        </div>
      );

    case "signature":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Sign to confirm</div>
          <div className="flex h-16 items-end justify-between rounded-lg border border-line bg-surface px-3 py-2">
            <span className="font-serif text-lg italic text-fg/80">Alex Rivera</span>
            <span className="text-[10px] text-subtle">Clear</span>
          </div>
        </div>
      );

    case "payment":
      return (
        <div className="space-y-2 rounded-lg border border-line bg-surface p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-fg">Order summary</span>
            <span className="font-bold tabular-nums text-fg">A$25.00</span>
          </div>
          <div className="flex items-center gap-2 rounded-md border border-line bg-fill/50 px-2.5 py-1.5 text-[11px] text-muted">
            <IconCreditCard className="h-3.5 w-3.5 text-brand" />
            <span>4242 **** **** 4242</span>
          </div>
          <div className="rounded-md bg-brand py-1.5 text-center text-[11px] font-semibold text-brand-fg">
            Pay with Stripe
          </div>
        </div>
      );

    case "scheduler":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Pick a 30-min call slot</div>
          <div className="grid grid-cols-2 gap-1.5">
            {["09:30 AM", "10:30 AM", "01:00 PM", "03:30 PM"].map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setSlot(t)}
                className={cn(
                  "rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors",
                  slot === t
                    ? "border-brand bg-brand-soft/60 text-brand-hover"
                    : "border-line bg-surface text-muted hover:bg-hover",
                )}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
      );

    case "hidden":
      return (
        <div className="space-y-1.5 rounded-lg border border-dashed border-line-strong bg-surface p-3 font-mono text-[11px] text-muted">
          <div className="text-[10px] uppercase tracking-wide text-subtle">URL parameter capture</div>
          <div className="text-fg">?utm_source=newsletter</div>
        </div>
      );

    case "calculated":
      return (
        <div className="space-y-1.5 rounded-lg border border-line bg-surface p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted">Computed variable</span>
            <span className="rounded bg-brand-soft px-2 py-0.5 font-mono text-[11px] font-semibold text-brand-hover">
              score = 85
            </span>
          </div>
          <div className="font-mono text-[11px] text-subtle">Formula: score * 10</div>
        </div>
      );

    case "ai_clarify":
      return (
        <div className="space-y-2 rounded-lg border border-brand/25 bg-brand-soft/25 p-2.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-brand-hover">
            <IconSparkle className="h-3.5 w-3.5" />
            <span>AI Follow-up</span>
          </div>
          <p className="text-[11px] leading-relaxed text-fg">
            "Thanks! Could you share your target launch month so we can check availability?"
          </p>
        </div>
      );

    case "ai_faq":
      return (
        <div className="space-y-2 rounded-lg border border-brand/25 bg-brand-soft/25 p-2.5 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-brand-hover">
            <IconSparkle className="h-3.5 w-3.5" />
            <span>Ask about this form</span>
          </div>
          <div className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-[11px] text-muted">
            "What is included in the Growth tier?"
          </div>
        </div>
      );

    case "media_response":
      return (
        <div className="space-y-2">
          <div className="text-[13px] font-semibold text-fg">Record a quick video or voice note</div>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex items-center justify-center gap-1.5 rounded-lg border border-line bg-surface py-3 text-[11px] font-medium text-fg">
              <IconVideo className="h-3.5 w-3.5 text-brand" />
              <span>Record video</span>
            </div>
            <div className="flex items-center justify-center gap-1.5 rounded-lg border border-line bg-surface py-3 text-[11px] font-medium text-fg">
              <IconMic className="h-3.5 w-3.5 text-brand" />
              <span>Record audio</span>
            </div>
          </div>
        </div>
      );

    case "captcha":
      return (
        <div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <IconShieldCheck className="h-4 w-4 text-ok" />
            <span className="font-medium text-fg">Human check ready</span>
          </div>
          <span className="text-[10px] text-subtle">Turnstile</span>
        </div>
      );
  }
}

export interface BlockPickerProps {
  initialQuery?: string;
  onSelect: (type: FormBlockType) => void;
  onClose: () => void;
  autoFocusSearch?: boolean;
  className?: string;
}

/**
 * 2-pane Tally-style block picker body (used inline as a popover or inside BlockPickerModal).
 */
export function BlockPickerPopover({
  initialQuery = "",
  onSelect,
  onClose,
  autoFocusSearch = true,
  className,
}: BlockPickerProps) {
  const [search, setSearch] = useState(initialQuery);
  const [activeIdx, setActiveIdx] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    setSearch(initialQuery);
  }, [initialQuery]);

  const filtered = useMemo(() => {
    const q = search.trim();
    if (!q) return BLOCK_CATALOG;
    return BLOCK_CATALOG.map((entry) => ({ entry, score: fuzzyScore(q, entry) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.entry);
  }, [search]);

  useEffect(() => {
    setActiveIdx(0);
  }, [search]);

  useEffect(() => {
    const el = itemRefs.current[activeIdx];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [activeIdx]);

  useEffect(() => {
    if (autoFocusSearch) {
      searchInputRef.current?.focus();
    }
  }, [autoFocusSearch]);

  const activeEntry = filtered[activeIdx] ?? filtered[0] ?? BLOCK_CATALOG[0];

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) setActiveIdx((i) => (i + 1) % filtered.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) setActiveIdx((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === "Enter" && filtered[activeIdx]) {
      e.preventDefault();
      onSelect(filtered[activeIdx].type);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  // Preserve category order when query is empty; preserve relevance order when searching.
  const groupedSections = useMemo(() => {
    if (search.trim()) {
      return [{ category: `Matches (${filtered.length})` as string, items: filtered }];
    }
    return BLOCK_CATEGORIES.map((category) => ({
      category,
      items: filtered.filter((c) => c.category === category),
    })).filter((g) => g.items.length > 0);
  }, [filtered, search]);

  return (
    <div
      className={cn(
        "@container overflow-hidden rounded-2xl border border-line-strong bg-surface shadow-xl",
        className,
      )}
      role="dialog"
      aria-label="Block palette"
      data-testid="block-palette"
      onKeyDown={handleKeyDown}
    >
      <div className="grid grid-cols-1 @[520px]:grid-cols-[250px_minmax(0,1fr)]">
        {/* Left Pane: Search + Categorized List */}
        <div className="flex flex-col border-b border-line @[520px]:border-b-0 @[520px]:border-r">
          <div className="border-b border-line p-2.5">
            <div className="relative">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
              <Input
                ref={searchInputRef}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search 41 blocks..."
                aria-label="Search block types"
                className="h-8 border-transparent bg-fill/60 pl-8 text-xs focus:border-brand focus:bg-surface"
              />
            </div>
          </div>

          <div className="max-h-[340px] flex-1 overflow-y-auto p-2">
            {filtered.length === 0 ? (
              <p className="px-3 py-8 text-center text-xs text-muted">No blocks match "{search}".</p>
            ) : (
              <div className="space-y-3">
                {groupedSections.map((section) => (
                  <div key={section.category}>
                    <div className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-subtle">
                      {section.category}
                    </div>
                    <div className="space-y-0.5">
                      {section.items.map((item) => {
                        const flatIndex = filtered.indexOf(item);
                        const active = flatIndex === activeIdx;
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.type}
                            ref={(el) => {
                              itemRefs.current[flatIndex] = el;
                            }}
                            type="button"
                            onClick={() => onSelect(item.type)}
                            onMouseEnter={() => setActiveIdx(flatIndex)}
                            onFocus={() => setActiveIdx(flatIndex)}
                            className={cn(
                              "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors",
                              active
                                ? "bg-brand-soft/70 font-medium text-fg"
                                : "text-fg/85 hover:bg-hover",
                            )}
                            data-testid={`palette-item-${item.type}`}
                          >
                            <span
                              className={cn(
                                "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md",
                                active ? "bg-brand text-brand-fg" : "bg-fill text-muted",
                              )}
                            >
                              <Icon className="h-3.5 w-3.5" />
                            </span>
                            <span className="min-w-0 flex-1 truncate">{item.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Pane: Live Interactive Styled Mini-Preview */}
        <div className="flex flex-col justify-between bg-elevated/45 p-4 sm:p-5">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-brand-hover">
                  {activeEntry.category}
                </div>
                <h3 className="mt-0.5 text-[15px] font-semibold text-fg">{activeEntry.label}</h3>
                <p className="mt-1 text-xs leading-relaxed text-muted">{activeEntry.hint}</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close block picker"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-subtle hover:bg-hover hover:text-fg"
              >
                <IconClose className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Interactive preview stage */}
            <div className="rounded-xl border border-line bg-surface p-4 shadow-xs">
              <BlockMiniPreview key={activeEntry.type} entry={activeEntry} />
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between gap-3 border-t border-line/70 pt-3">
            <span className="text-[11px] text-subtle">
              Up/Down to browse, Enter to insert
            </span>
            <Button
              size="sm"
              variant="primary"
              onClick={() => onSelect(activeEntry.type)}
              data-testid="palette-insert-btn"
            >
              <span>Insert block</span>
              <IconArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function BlockPickerModal({
  open,
  initialQuery = "",
  onSelect,
  onClose,
}: {
  open: boolean;
  initialQuery?: string;
  onSelect: (type: FormBlockType) => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <BlockPickerPopover
        initialQuery={initialQuery}
        onSelect={onSelect}
        onClose={onClose}
        className="w-full max-w-[680px]"
      />
    </div>
  );
}
