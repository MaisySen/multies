/**
 * Visual Template Gallery for Forms Engine v2.
 * Launches when creating a new form and opens the created form directly in Forms Studio (/app/forms/:id/edit).
 */
import { useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  DEFAULT_SETTINGS_V2,
  DEFAULT_THEME_V2,
  type FormDefinitionV2,
} from "@/shared/form-engine-v2";
import { api } from "@/web/lib/api";
import { showError } from "@/web/lib/show-error";
import { Button } from "@/web/components/ui/button";
import { Dialog } from "@/web/components/ui/dialog";
import { VisualFormThumbnail } from "@/web/components/ui/studio-primitives";
import {
  IconArrowRight,
  IconDocs,
  IconEye,
  IconSparkle,
  IconUpload,
} from "@/web/components/ui/icon";
import { cn } from "@/web/lib/cn";
import { ImportFormV2Modal } from "./builder-v2/import-modal";
import { UnifiedFormRenderer } from "./unified-renderer";

type TemplateCategory = "All" | "Lead Gen" | "Business" | "Feedback" | "Quizzes" | "Payments";

const TEMPLATE_CATEGORIES: readonly TemplateCategory[] = [
  "All",
  "Lead Gen",
  "Business",
  "Feedback",
  "Quizzes",
  "Payments",
] as const;

interface FormTemplatePreset {
  id: string;
  name: string;
  category: Exclude<TemplateCategory, "All">;
  tagline: string;
  layoutLabel: string;
  target: "task" | "contact";
  swatchBg: string;
  swatchAccent: string;
  swatchText: string;
  publishImmediately: boolean;
  definition: FormDefinitionV2;
}

const TEMPLATE_PRESETS: FormTemplatePreset[] = [
  {
    id: "lead_capture",
    name: "Lead Capture",
    category: "Lead Gen",
    tagline: "One question at a time with instant CRM lead intake and WhatsApp opt-in.",
    layoutLabel: "One at a time",
    target: "contact",
    swatchBg: "#faf7f2",
    swatchAccent: "#9a3412",
    swatchText: "#1c1917",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Start a conversation",
      description: "Tell us a little about what you are looking for.",
      blocks: [
        {
          id: "welcome_1",
          ref: "welcome_1",
          type: "welcome_screen",
          label: "Let us help you get started",
          description: "Takes less than 60 seconds. A specialist replies within one business hour.",
          buttonLabel: "Start",
          showTimeEstimate: true,
        },
        {
          id: "name",
          ref: "name",
          type: "text",
          label: "What is your full name?",
          placeholder: "Jane Smith",
          required: true,
        },
        {
          id: "email",
          ref: "email",
          type: "email",
          label: "Nice to meet you, {{name|there}}. What is your work email?",
          placeholder: "jane@company.com",
          required: true,
        },
        {
          id: "phone",
          ref: "phone",
          type: "phone",
          label: "What is the best mobile or WhatsApp number to reach you?",
          placeholder: "+61 412 555 019",
          required: false,
        },
        {
          id: "goal",
          ref: "goal",
          type: "select",
          label: "What brings you here today?",
          required: true,
          options: [
            { id: "opt_demo", label: "Book a live walkthrough", value: "demo", score: 20 },
            { id: "opt_pricing", label: "Get a tailored quote", value: "quote", score: 25 },
            { id: "opt_migrate", label: "Migrate from another tool", value: "migrate", score: 15 },
            { id: "opt_question", label: "Ask a general question", value: "question", score: 5 },
          ],
        },
        {
          id: "consent",
          ref: "consent",
          type: "checkbox",
          label: "Follow up permission",
          consentChannel: "whatsapp",
          consentText: "You may follow up with me via WhatsApp or email about this enquiry.",
          required: false,
        },
        {
          id: "end_1",
          ref: "end_1",
          type: "end_screen",
          label: "Thanks, {{name|friend}}. We have your details.",
          description: "Our team has been notified and will reach out shortly.",
        },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "editorial_serif",
        surface: "minimal_doc",
        motion: "kinetic",
        backgroundColor: "#faf7f2",
        cardColor: "#ffffff",
        textColor: "#1c1917",
        accentColor: "#9a3412",
        accentTextColor: "#ffffff",
        borderRadiusPx: 8,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "one_at_a_time",
        autoAdvance: true,
        showProgressBar: true,
        enableWebMcp: true,
      },
      actions: [
        {
          id: "act_lead",
          type: "lead_upsert",
          enabled: true,
          config: { nameField: "name", emailField: "email", phoneField: "phone" },
        },
      ],
    },
  },
  {
    id: "client_intake",
    name: "Client Intake Brief",
    category: "Business",
    tagline: "Editorial document sheet for project scope, target date, budget, and brief upload.",
    layoutLabel: "Document page",
    target: "task",
    swatchBg: "#f8fafc",
    swatchAccent: "#2563eb",
    swatchText: "#111827",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Client Project Brief",
      description: "Share your goals, timeline, and reference files so we can prepare a focused kickoff.",
      blocks: [
        { id: "heading_1", ref: "heading_1", type: "heading", label: "Contact details", headingLevel: 2 },
        { id: "client_name", ref: "client_name", type: "text", label: "Your name", placeholder: "Alex Rivera", required: true },
        { id: "client_email", ref: "client_email", type: "email", label: "Email address", placeholder: "alex@studio.co", required: true },
        { id: "heading_2", ref: "heading_2", type: "heading", label: "Project scope", headingLevel: 2 },
        {
          id: "services",
          ref: "services",
          type: "multiselect",
          label: "Which deliverables do you need?",
          required: true,
          options: [
            { id: "srv_brand", label: "Brand identity", value: "brand" },
            { id: "srv_web", label: "Website design and build", value: "web" },
            { id: "srv_crm", label: "Lead funnel and CRM setup", value: "crm" },
            { id: "srv_retainer", label: "Ongoing monthly support", value: "retainer" },
          ],
        },
        { id: "launch_date", ref: "launch_date", type: "date", label: "Target launch date", required: false },
        { id: "budget", ref: "budget", type: "currency", label: "Estimated budget", currency: "AUD", required: false },
        { id: "brief_notes", ref: "brief_notes", type: "textarea", label: "Project notes and goals", placeholder: "Share key milestones, links, or constraints..." },
        { id: "brief_files", ref: "brief_files", type: "file", label: "Attach brief or brand assets", maxFiles: 5, maxFileMb: 15 },
        { id: "end_1", ref: "end_1", type: "end_screen", label: "Brief received", description: "We will review your files and send a project plan within 24 hours." },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "swiss_sans",
        surface: "minimal_doc",
        motion: "subtle",
        backgroundColor: "#ffffff",
        cardColor: "#ffffff",
        textColor: "#111827",
        accentColor: "#2563eb",
        accentTextColor: "#ffffff",
        borderRadiusPx: 8,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "page",
        autoAdvance: false,
        showProgressBar: true,
        enableWebMcp: true,
      },
      actions: [],
    },
  },
  {
    id: "quote_calculator",
    name: "Instant Quote Calculator",
    category: "Payments",
    tagline: "Interactive pricing estimator with option price math and live total display.",
    layoutLabel: "One at a time",
    target: "contact",
    swatchBg: "#f2f7f4",
    swatchAccent: "#166534",
    swatchText: "#14261c",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Instant Project Estimate",
      description: "Pick your package and add-ons for an immediate price guide.",
      blocks: [
        {
          id: "welcome_1",
          ref: "welcome_1",
          type: "welcome_screen",
          label: "Build your custom estimate",
          description: "Answer 4 quick questions to see your tailored quote right away.",
          buttonLabel: "Calculate quote",
          showTimeEstimate: true,
        },
        {
          id: "package",
          ref: "package",
          type: "select",
          label: "Choose your base package",
          required: true,
          options: [
            { id: "pkg_starter", label: "Starter Setup (A$1,500)", value: "starter", priceCents: 150000, score: 10 },
            { id: "pkg_growth", label: "Growth System (A$3,500)", value: "growth", priceCents: 350000, score: 20 },
            { id: "pkg_scale", label: "Full Scale Migration (A$6,000)", value: "scale", priceCents: 600000, score: 30 },
          ],
        },
        {
          id: "addons",
          ref: "addons",
          type: "multiselect",
          label: "Select optional add-ons",
          options: [
            { id: "add_forms", label: "Custom Lead Forms (+A$600)", value: "forms", priceCents: 60000 },
            { id: "add_crm", label: "CRM Sequences and Training (+A$900)", value: "crm", priceCents: 90000 },
            { id: "add_portal", label: "Client Portal Setup (+A$750)", value: "portal", priceCents: 75000 },
          ],
        },
        {
          id: "calc_total",
          ref: "calc_total",
          type: "calculated",
          label: "Estimated total (cents)",
          description: "Calculated automatically from your selections above.",
          variableName: "price_cents",
          formula: "{{var.price_cents}}",
        },
        { id: "email", ref: "email", type: "email", label: "Where should we send your written quote?", placeholder: "you@company.com", required: true },
        { id: "end_1", ref: "end_1", type: "end_screen", label: "Your quote is on the way", description: "Check {{email}} for your itemized summary." },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "swiss_sans",
        surface: "minimal_doc",
        motion: "kinetic",
        backgroundColor: "#f2f7f4",
        cardColor: "#ffffff",
        textColor: "#14261c",
        accentColor: "#166534",
        accentTextColor: "#ffffff",
        borderRadiusPx: 8,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "one_at_a_time",
        autoAdvance: true,
        showProgressBar: true,
        defaultCurrency: "AUD",
      },
      actions: [],
    },
  },
  {
    id: "nps_feedback",
    name: "Customer NPS Survey",
    category: "Feedback",
    tagline: "Clean 0 to 10 recommendation score with follow-up prompt and recall piping.",
    layoutLabel: "One at a time",
    target: "task",
    swatchBg: "#f5f3ff",
    swatchAccent: "#6d28d9",
    swatchText: "#1e1b4b",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Quick Customer Pulse",
      description: "Help us make your experience even better.",
      blocks: [
        {
          id: "nps_score",
          ref: "nps_score",
          type: "nps",
          label: "How likely are you to recommend us to a friend or colleague?",
          required: true,
          min: 0,
          max: 10,
          scaleLowLabel: "Not likely at all",
          scaleHighLabel: "Extremely likely",
        },
        {
          id: "reason",
          ref: "reason",
          type: "textarea",
          label: "What is the main reason for your score of {{nps_score}}?",
          placeholder: "Tell us what stood out or what we can improve...",
        },
        {
          id: "contact_ok",
          ref: "contact_ok",
          type: "yes_no",
          label: "May our team follow up with you about this feedback?",
        },
        { id: "end_1", ref: "end_1", type: "end_screen", label: "Thank you for your feedback", description: "Every response is read by our product team." },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "optical_display",
        surface: "minimal_doc",
        motion: "kinetic",
        backgroundColor: "#f5f3ff",
        cardColor: "#ffffff",
        textColor: "#1e1b4b",
        accentColor: "#6d28d9",
        accentTextColor: "#ffffff",
        borderRadiusPx: 10,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "one_at_a_time",
        autoAdvance: true,
        showProgressBar: true,
      },
      actions: [],
    },
  },
  {
    id: "event_rsvp",
    name: "Event & Workshop RSVP",
    category: "Lead Gen",
    tagline: "Crisp single-page registration with attendance choice, guests, and dietary notes.",
    layoutLabel: "Document page",
    target: "contact",
    swatchBg: "#fdf6f3",
    swatchAccent: "#c2410c",
    swatchText: "#291811",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Workshop RSVP",
      description: "Reserve your seat and let us know any dietary preferences.",
      blocks: [
        { id: "full_name", ref: "full_name", type: "text", label: "Full name", placeholder: "Jordan Lee", required: true },
        { id: "email", ref: "email", type: "email", label: "Email for calendar invite", placeholder: "jordan@example.com", required: true },
        {
          id: "attendance",
          ref: "attendance",
          type: "select",
          label: "How will you attend?",
          required: true,
          options: [
            { id: "att_in_person", label: "In person", value: "in_person" },
            { id: "att_live", label: "Live stream online", value: "online" },
            { id: "att_recording", label: "Send me the recording", value: "recording" },
          ],
        },
        { id: "guests", ref: "guests", type: "number", label: "Number of seats needed", min: 1, max: 10 },
        { id: "dietary", ref: "dietary", type: "text", label: "Dietary notes (optional)", placeholder: "Vegetarian, gluten-free, none..." },
        { id: "end_1", ref: "end_1", type: "end_screen", label: "You are on the list, {{full_name|friend}}", description: "We sent confirmation details to {{email}}." },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "editorial_serif",
        surface: "minimal_doc",
        motion: "subtle",
        backgroundColor: "#fdf6f3",
        cardColor: "#ffffff",
        textColor: "#291811",
        accentColor: "#c2410c",
        accentTextColor: "#ffffff",
        borderRadiusPx: 8,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "page",
        showProgressBar: false,
      },
      actions: [],
    },
  },
  {
    id: "job_application",
    name: "Job Application",
    category: "Business",
    tagline: "Structured hiring sheet with portfolio link, role choice, experience rating, and CV upload.",
    layoutLabel: "Document page",
    target: "task",
    swatchBg: "#f9fafb",
    swatchAccent: "#18181b",
    swatchText: "#18181b",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Role Application",
      description: "Tell us about your work and share your resume or portfolio.",
      blocks: [
        { id: "candidate_name", ref: "candidate_name", type: "text", label: "Full name", required: true },
        { id: "candidate_email", ref: "candidate_email", type: "email", label: "Email address", required: true },
        { id: "portfolio", ref: "portfolio", type: "url", label: "LinkedIn, GitHub, or portfolio URL", placeholder: "https://" },
        { id: "experience", ref: "experience", type: "rating", label: "Years of relevant experience (1 to 5+)", min: 1, max: 5, ratingIcon: "star" },
        { id: "resume", ref: "resume", type: "file", label: "Upload resume or CV (PDF)", maxFiles: 2, maxFileMb: 10 },
        { id: "why", ref: "why", type: "textarea", label: "What excites you about this role?" },
        { id: "end_1", ref: "end_1", type: "end_screen", label: "Application received", description: "Thanks for applying, {{candidate_name}}. We review every submission carefully." },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "swiss_sans",
        surface: "minimal_doc",
        motion: "subtle",
        backgroundColor: "#ffffff",
        cardColor: "#ffffff",
        textColor: "#18181b",
        accentColor: "#18181b",
        accentTextColor: "#ffffff",
        borderRadiusPx: 6,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "page",
        showProgressBar: false,
      },
      actions: [],
    },
  },
  {
    id: "order_payment",
    name: "Order & Payment Form",
    category: "Payments",
    tagline: "Sell products or deposits with live option pricing, shipping address, and Stripe checkout.",
    layoutLabel: "Document page",
    target: "contact",
    swatchBg: "#09090b",
    swatchAccent: "#f59e0b",
    swatchText: "#fafafa",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Product Order & Checkout",
      description: "Pick your bundle and complete checkout securely in one step.",
      blocks: [
        { id: "buyer_name", ref: "buyer_name", type: "text", label: "Full name", placeholder: "Sam Taylor", required: true },
        { id: "buyer_email", ref: "buyer_email", type: "email", label: "Receipt email", placeholder: "sam@studio.co", required: true },
        {
          id: "bundle",
          ref: "bundle",
          type: "select",
          label: "Choose your bundle",
          required: true,
          options: [
            { id: "bnd_core", label: "Core Edition (A$49)", value: "core", priceCents: 4900 },
            { id: "bnd_pro", label: "Pro Studio Kit (A$129)", value: "pro", priceCents: 12900 },
            { id: "bnd_team", label: "Team Pack x5 (A$499)", value: "team", priceCents: 49900 },
          ],
        },
        {
          id: "extras",
          ref: "extras",
          type: "multiselect",
          label: "Add-ons (optional)",
          options: [
            { id: "ext_express", label: "Express priority dispatch (+A$15)", value: "express", priceCents: 1500 },
            { id: "ext_gift", label: "Gift wrapping and card (+A$8)", value: "gift", priceCents: 800 },
          ],
        },
        { id: "shipping", ref: "shipping", type: "address", label: "Delivery address", required: true },
        {
          id: "checkout",
          ref: "checkout",
          type: "payment",
          label: "Complete payment",
          paymentCurrency: "AUD",
          paymentAmountVariable: "price_cents",
          paymentAmountCents: 4900,
          paymentLabel: "Order total",
        },
        {
          id: "end_order",
          ref: "end_order",
          type: "end_screen",
          label: "Order confirmed, {{buyer_name|friend}}",
          description: "Your payment receipt has been sent to {{buyer_email}}.",
        },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "swiss_sans",
        surface: "floating_card",
        motion: "subtle",
        backgroundColor: "#09090b",
        cardColor: "#18181b",
        textColor: "#fafafa",
        accentColor: "#f59e0b",
        accentTextColor: "#111827",
        borderRadiusPx: 10,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "page",
        showProgressBar: true,
        defaultCurrency: "AUD",
      },
      actions: [],
    },
  },
  {
    id: "assessment_quiz",
    name: "Personality / Assessment Quiz",
    category: "Quizzes",
    tagline: "Scored readiness quiz with live points, logic rules, and two tailored outcome screens.",
    layoutLabel: "One at a time",
    target: "contact",
    swatchBg: "#0b1020",
    swatchAccent: "#818cf8",
    swatchText: "#f1f5f9",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Growth Readiness Assessment",
      description: "Answer 3 quick questions to discover your operating stage and recommended playbook.",
      blocks: [
        {
          id: "welcome_quiz",
          ref: "welcome_quiz",
          type: "welcome_screen",
          label: "What is your team's workflow score?",
          description: "Takes 45 seconds. Get an instant score and tailored roadmap.",
          buttonLabel: "Start quiz",
          showTimeEstimate: true,
        },
        {
          id: "q_team",
          ref: "team_size",
          type: "select",
          label: "How large is your active team?",
          required: true,
          options: [
            { id: "team_solo", label: "Solo founder or consultant", value: "solo", score: 10 },
            { id: "team_small", label: "2 to 10 people", value: "small", score: 20 },
            { id: "team_scale", label: "11+ people across departments", value: "scale", score: 35 },
          ],
        },
        {
          id: "q_auto",
          ref: "automation",
          type: "select",
          label: "How automated is your client onboarding today?",
          required: true,
          options: [
            { id: "auto_manual", label: "Mostly manual emails and spreadsheets", value: "manual", score: 5 },
            { id: "auto_partial", label: "Forms connected to a few tools", value: "partial", score: 20 },
            { id: "auto_full", label: "End-to-end automated pipeline", value: "full", score: 35 },
          ],
        },
        {
          id: "q_email",
          ref: "email",
          type: "email",
          label: "Where should we send your full scorecard?",
          placeholder: "you@company.com",
          required: true,
        },
        {
          id: "end_starter",
          ref: "end_starter",
          type: "end_screen",
          label: "Stage 1: Foundation Builder (Score {{var.score}})",
          description: "Start by automating your intake form and CRM follow-ups to save 5+ hours per week.",
        },
        {
          id: "end_scaler",
          ref: "end_scaler",
          type: "end_screen",
          label: "Stage 2: High-Velocity Operator (Score {{var.score}})",
          description: "You are ready for multi-step logic, instant quotes, and automated client portals.",
        },
      ],
      logic: [
        {
          id: "rule_bonus_scale",
          match: "all",
          conditions: [{ source: "q_team", op: "equals", value: "scale" }],
          actions: [{ type: "calculate", variable: "score", op: "add", value: 10 }],
        },
        {
          id: "rule_outcome_high",
          match: "all",
          conditions: [{ source: "var:score", op: "gte", value: 45 }],
          actions: [{ type: "set_outcome", outcomeId: "out_scaler" }],
        },
      ],
      outcomes: [
        {
          id: "out_foundation",
          title: "Foundation Builder",
          description: "Focus on centralizing lead intake and automated email follow-ups.",
          endScreenBlockId: "end_starter",
          minScore: 0,
          maxScore: 44,
        },
        {
          id: "out_scaler",
          title: "High-Velocity Operator",
          description: "Ready for conditional workflows, instant quotes, and client portal automation.",
          endScreenBlockId: "end_scaler",
          minScore: 45,
          maxScore: 120,
        },
      ],
      variables: { score: 0 },
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "optical_display",
        surface: "minimal_doc",
        motion: "kinetic",
        backgroundColor: "#0b1020",
        cardColor: "#161d33",
        textColor: "#f1f5f9",
        accentColor: "#818cf8",
        accentTextColor: "#0f172a",
        borderRadiusPx: 14,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "one_at_a_time",
        autoAdvance: true,
        showProgressBar: true,
      },
      actions: [],
    },
  },
  {
    id: "bug_report",
    name: "Incident / Bug Report",
    category: "Business",
    tagline: "Structured issue triage form with severity level, environment link, steps, and screenshot upload.",
    layoutLabel: "Document page",
    target: "task",
    swatchBg: "#0f172a",
    swatchAccent: "#38bdf8",
    swatchText: "#f8fafc",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Incident & Bug Report",
      description: "Help engineering reproduce and fix issues quickly with clear context.",
      blocks: [
        { id: "summary", ref: "summary", type: "text", label: "Short issue summary", placeholder: "Checkout button disabled on Safari mobile", required: true },
        {
          id: "severity",
          ref: "severity",
          type: "select",
          label: "Severity level",
          required: true,
          options: [
            { id: "sev_p0", label: "P0 - Service down or data loss", value: "p0", score: 100 },
            { id: "sev_p1", label: "P1 - Core workflow blocked", value: "p1", score: 60 },
            { id: "sev_p2", label: "P2 - Minor bug with workaround", value: "p2", score: 25 },
          ],
        },
        { id: "page_url", ref: "page_url", type: "url", label: "Affected page URL", placeholder: "https://app.example.com/..." },
        { id: "steps", ref: "steps", type: "textarea", label: "Steps to reproduce", placeholder: "1. Open...\n2. Click...\n3. Observed vs expected result...", required: true },
        { id: "attachments", ref: "attachments", type: "file", label: "Screenshots, HAR logs, or screen recording", maxFiles: 5, maxFileMb: 20 },
        { id: "reporter_email", ref: "reporter_email", type: "email", label: "Your email for status updates", required: true },
        { id: "end_bug", ref: "end_bug", type: "end_screen", label: "Report logged", description: "Engineering has been alerted and will follow up at {{reporter_email}}." },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "technical_mono",
        surface: "minimal_doc",
        motion: "subtle",
        backgroundColor: "#0f172a",
        cardColor: "#1e293b",
        textColor: "#f8fafc",
        accentColor: "#38bdf8",
        accentTextColor: "#111827",
        borderRadiusPx: 6,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "page",
        showProgressBar: false,
      },
      actions: [],
    },
  },
  {
    id: "candidate_intake",
    name: "Candidate Screening",
    category: "Business",
    tagline: "Collect candidate profiles, portfolio URLs, availability, and PDF resumes cleanly.",
    layoutLabel: "Document sheet",
    target: "task",
    swatchBg: "#f8fafc",
    swatchAccent: "#0f766e",
    swatchText: "#0f172a",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Apply to join our team",
      description: "Share your background and resume. We respond to every application within 3 business days.",
      blocks: [
        { id: "full_name", ref: "full_name", type: "text", label: "Full name", placeholder: "Alex Morgan", required: true, minLength: 2 },
        { id: "email", ref: "email", type: "email", label: "Email address", required: true },
        { id: "phone", ref: "phone", type: "phone", label: "Phone number" },
        {
          id: "role",
          ref: "role",
          type: "select",
          label: "Which role are you applying for?",
          required: true,
          options: [
            { id: "eng", label: "Product Engineer" },
            { id: "design", label: "Product Designer" },
            { id: "sales", label: "Account Executive" },
            { id: "ops", label: "Operations & Support" },
          ],
        },
        { id: "portfolio", ref: "portfolio", type: "url", label: "LinkedIn, GitHub, or portfolio URL" },
        { id: "resume", ref: "resume", type: "file", label: "Upload your resume (PDF)", required: true, maxFiles: 1, maxFileMb: 10, acceptedFileTypes: ".pdf,.doc,.docx" },
        { id: "note", ref: "note", type: "textarea", label: "What excites you about this role?", maxLength: 1500 },
        { id: "end_job", ref: "end_job", type: "end_screen", label: "Application received", description: "Thanks {{full_name}}! Our hiring team will reach out to {{email}} shortly." },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "swiss_sans",
        surface: "minimal_doc",
        motion: "subtle",
        backgroundColor: "#f8fafc",
        cardColor: "#ffffff",
        textColor: "#0f172a",
        accentColor: "#0f766e",
        accentTextColor: "#ffffff",
        borderRadiusPx: 8,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "page",
        submitButtonText: "Submit application",
      },
      actions: [],
    },
  },
  {
    id: "instant_quote_calculator",
    name: "Seat Pricing Calculator",
    category: "Payments",
    tagline: "Live formula-calculated project estimate with automatic CRM lead capture.",
    layoutLabel: "One at a time",
    target: "contact",
    swatchBg: "#fdfcfb",
    swatchAccent: "#4338ca",
    swatchText: "#18181b",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Get an instant project quote",
      description: "Pick your scope and see an estimated budget immediately.",
      blocks: [
        { id: "welcome_quote", ref: "welcome_quote", type: "welcome_screen", label: "Instant project estimate", description: "Takes 45 seconds. Transparent pricing calculated live.", buttonLabel: "Calculate quote", showTimeEstimate: true },
        {
          id: "package",
          ref: "package",
          type: "select",
          label: "Select your starting package",
          required: true,
          options: [
            { id: "starter", label: "Starter Launch ($1,500)", priceCents: 150000 },
            { id: "growth", label: "Growth Suite ($3,500)", priceCents: 350000 },
            { id: "scale", label: "Full Custom Build ($7,500)", priceCents: 750000 },
          ],
        },
        { id: "seats", ref: "seats", type: "number", label: "How many team seats need onboarding?", min: 1, max: 200, required: true },
        { id: "estimate", ref: "estimate", type: "calculated", label: "Estimated investment", variableName: "price_cents", formula: "price_cents + (seats * 15000)" },
        { id: "name", ref: "name", type: "text", label: "Your name", required: true },
        { id: "phone", ref: "phone", type: "phone", label: "WhatsApp or phone for your quote PDF", required: true },
        { id: "email", ref: "email", type: "email", label: "Work email", required: true },
        { id: "end_quote", ref: "end_quote", type: "end_screen", label: "Quote sent!", description: "Thanks {{name}}. We sent your tailored breakdown to {{email}}." },
      ],
      logic: [],
      outcomes: [],
      variables: { price_cents: 0 },
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "optical_display",
        surface: "minimal_doc",
        motion: "kinetic",
        backgroundColor: "#fdfcfb",
        cardColor: "#ffffff",
        textColor: "#18181b",
        accentColor: "#4338ca",
        accentTextColor: "#ffffff",
        borderRadiusPx: 10,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "one_at_a_time",
        autoAdvance: true,
        showProgressBar: true,
        submitButtonText: "Send my quote",
      },
      actions: [{ id: "act_quote_lead", type: "lead_upsert", enabled: true, config: {} }],
    },
  },
  {
    id: "pmf_survey",
    name: "Product-Market Fit Survey",
    category: "Feedback",
    tagline: "Sean Ellis disappointment benchmark plus NPS and open-ended product insights.",
    layoutLabel: "One at a time",
    target: "task",
    swatchBg: "#f5f3ff",
    swatchAccent: "#6d28d9",
    swatchText: "#1e1b4b",
    publishImmediately: true,
    definition: {
      schemaVersion: 2,
      title: "Product-Market Fit check-in",
      description: "Help shape our roadmap in 60 seconds.",
      blocks: [
        {
          id: "ellis",
          ref: "ellis",
          type: "select",
          label: "How would you feel if you could no longer use our product?",
          required: true,
          options: [
            { id: "very", label: "Very disappointed" },
            { id: "somewhat", label: "Somewhat disappointed" },
            { id: "not", label: "Not disappointed" },
          ],
        },
        { id: "nps_score", ref: "nps_score", type: "nps", label: "How likely are you to recommend us to a colleague?", required: true },
        { id: "benefit", ref: "benefit", type: "textarea", label: "What is the main benefit you get from using our product?", required: true, minLength: 10 },
        { id: "improve", ref: "improve", type: "textarea", label: "What is the one thing we should improve next?" },
        { id: "end_pmf", ref: "end_pmf", type: "end_screen", label: "Thank you for your candor!", description: "Every response goes straight to our product founders." },
      ],
      logic: [],
      outcomes: [],
      variables: {},
      theme: {
        ...DEFAULT_THEME_V2,
        preset: "swiss_sans",
        surface: "minimal_doc",
        motion: "kinetic",
        backgroundColor: "#f5f3ff",
        cardColor: "#ffffff",
        textColor: "#1e1b4b",
        accentColor: "#6d28d9",
        accentTextColor: "#ffffff",
        borderRadiusPx: 10,
      },
      settings: {
        ...DEFAULT_SETTINGS_V2,
        layout: "one_at_a_time",
        autoAdvance: true,
        showProgressBar: true,
        submitButtonText: "Share feedback",
      },
      actions: [],
    },
  },
];

function makeBlankDefinition(layout: "page" | "one_at_a_time"): FormDefinitionV2 {
  return {
    schemaVersion: 2,
    title: "Untitled form",
    description: "",
    blocks: [
      {
        id: "q_1",
        ref: "q_1",
        type: "text",
        label: "What is your name?",
        placeholder: "Type your answer...",
        required: true,
      },
    ],
    logic: [],
    outcomes: [],
    variables: {},
    theme: {
      ...DEFAULT_THEME_V2,
      surface: "minimal_doc",
      motion: layout === "one_at_a_time" ? "kinetic" : "subtle",
      backgroundColor: layout === "one_at_a_time" ? "#fafaf9" : "#ffffff",
      cardColor: "#ffffff",
      textColor: "#1c1917",
      accentColor: "#2563eb",
      accentTextColor: "#ffffff",
      borderRadiusPx: 8,
    },
    settings: {
      ...DEFAULT_SETTINGS_V2,
      layout,
      autoAdvance: layout === "one_at_a_time",
      showProgressBar: true,
    },
    actions: [],
  };
}

export function FormTemplateGalleryModal({
  open,
  onClose,
  onOpenClassic,
}: {
  open: boolean;
  onClose: () => void;
  onOpenClassic?: () => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [creatingId, setCreatingId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<TemplateCategory>("All");
  const [previewTemplate, setPreviewTemplate] = useState<FormTemplatePreset | null>(null);

  const visibleTemplates =
    selectedCategory === "All"
      ? TEMPLATE_PRESETS
      : TEMPLATE_PRESETS.filter((t) => t.category === selectedCategory);

  const createAndOpen = async (
    idKey: string,
    title: string,
    target: "task" | "contact",
    def: FormDefinitionV2,
    publishNow: boolean,
  ) => {
    if (creatingId) return;
    setCreatingId(idKey);
    try {
      const created = await api.post<{ form: { id: string }; draftVersion: number; publishedVersion: number }>(
        "/forms/v2",
        {
          name: title,
          description: def.description ?? "",
          target,
          definition: def,
          publish: publishNow,
        },
      );
      const formId = created.form.id;
      await qc.invalidateQueries({ queryKey: ["forms"] });
      onClose();
      navigate(`/app/forms/${encodeURIComponent(formId)}/edit`);
    } catch (err) {
      showError(err as Error);
    } finally {
      setCreatingId(null);
    }
  };

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        size="5xl"
        title="Create a new form"
        description="Start from a blank canvas, pick a ready template, or import an existing form."
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            {onOpenClassic ? (
              <Button variant="ghost" size="sm" onClick={onOpenClassic} data-testid="open-classic-form-dialog">
                Classic form
              </Button>
            ) : <span />}
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
          </div>
        }
      >
        <div className="max-h-[65vh] space-y-6 overflow-y-auto pr-1" data-testid="form-template-gallery">
          {/* Quick Start Row */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <button
              type="button"
              disabled={creatingId !== null}
              onClick={() => void createAndOpen("blank_page", "Untitled form", "task", makeBlankDefinition("page"), false)}
              className="group flex flex-col items-start rounded-[14px] border border-line bg-surface p-4 text-left transition-all hover:border-line-strong hover:bg-hover/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
              data-testid="starter-blank-page"
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-fill text-fg transition-colors group-hover:bg-elevated">
                <IconDocs className="h-4 w-4" />
              </span>
              <span className="mt-3 w-full truncate text-[14.5px] font-semibold tracking-tight text-fg">
                Blank Document
              </span>
              <span className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted">
                Write like a doc with slash commands and live preview.
              </span>
            </button>

            <button
              type="button"
              disabled={creatingId !== null}
              onClick={() => void createAndOpen("blank_one", "Untitled form", "contact", makeBlankDefinition("one_at_a_time"), false)}
              className="group flex flex-col items-start rounded-[14px] border border-line bg-surface p-4 text-left transition-all hover:border-line-strong hover:bg-hover/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
              data-testid="starter-blank-one-at-a-time"
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-hover">
                <IconSparkle className="h-4 w-4" />
              </span>
              <span className="mt-3 w-full truncate text-[14.5px] font-semibold tracking-tight text-fg">
                One Question at a Time
              </span>
              <span className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted">
                Focused step-by-step flow with keyboard navigation and recall.
              </span>
            </button>

            <button
              type="button"
              disabled={creatingId !== null}
              onClick={() => setImportOpen(true)}
              className="group flex flex-col items-start rounded-[14px] border border-line bg-surface p-4 text-left transition-all hover:border-line-strong hover:bg-hover/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
              data-testid="starter-import-form"
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-fill text-fg transition-colors group-hover:bg-elevated">
                <IconUpload className="h-4 w-4" />
              </span>
              <span className="mt-3 w-full truncate text-[14.5px] font-semibold tracking-tight text-fg">
                Import Existing Form
              </span>
              <span className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-muted">
                Paste a Tally, Typeform, or Google Forms URL, or import JSON, Markdown, CSV, or OCR.
              </span>
            </button>
          </div>

          {/* Templates Section */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="flex items-baseline gap-2 text-[15px] font-semibold tracking-tight text-fg">
                <span>Templates</span>
                <span className="text-[13px] font-normal tabular-nums text-muted">
                  {visibleTemplates.length}
                </span>
              </h3>
              <div
                className="inline-flex flex-wrap items-center gap-0.5 rounded-lg bg-fill/75 p-1"
                role="tablist"
                aria-label="Template categories"
              >
                {TEMPLATE_CATEGORIES.map((cat) => {
                  const active = selectedCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSelectedCategory(cat)}
                      className={cn(
                        "whitespace-nowrap rounded-md px-2.5 py-1 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand",
                        active
                          ? "bg-surface text-fg shadow-xs"
                          : "text-muted hover:text-fg",
                      )}
                      data-testid={`template-cat-${cat.toLowerCase().replace(/\s+/g, "-")}`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {visibleTemplates.map((tpl) => {
                const busy = creatingId === tpl.id;
                const ctaLabel =
                  tpl.definition.settings.submitButtonText ||
                  (tpl.definition.settings.layout === "one_at_a_time" ? "Start" : "Submit");
                return (
                  <article
                    key={tpl.id}
                    className="group flex flex-col overflow-hidden rounded-[14px] border border-line bg-surface text-left transition-colors hover:border-line-strong"
                    data-testid={`template-card-${tpl.id}`}
                  >
                    <button
                      type="button"
                      disabled={creatingId !== null}
                      aria-label={`Use ${tpl.name} template`}
                      onClick={() =>
                        void createAndOpen(
                          tpl.id,
                          tpl.definition.title,
                          tpl.target,
                          tpl.definition,
                          tpl.publishImmediately,
                        )
                      }
                      className="block w-full border-b border-line/70 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand disabled:opacity-60"
                    >
                      <VisualFormThumbnail
                        title={tpl.definition.title}
                        accentColor={tpl.definition.theme.accentColor}
                        backgroundColor={tpl.definition.theme.backgroundColor}
                        cardColor={tpl.definition.theme.cardColor}
                        textColor={tpl.definition.theme.textColor}
                        layout={tpl.definition.settings.layout}
                        ctaLabel={ctaLabel}
                      />
                    </button>

                    <div className="flex flex-1 flex-col p-4">
                      <h4 className="truncate text-[14.5px] font-semibold tracking-tight text-fg">
                        {tpl.name}
                      </h4>
                      <p className="mt-1 text-[12px] tabular-nums text-muted">
                        {tpl.definition.blocks.length} blocks · {tpl.category}
                      </p>
                      <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-muted">
                        {tpl.tagline}
                      </p>

                      <div className="mt-auto pt-4">
                        <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
                          <button
                            type="button"
                            onClick={() => setPreviewTemplate(tpl)}
                            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-1 -ml-2 text-[12.5px] font-medium text-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                            data-testid={`template-preview-btn-${tpl.id}`}
                          >
                            <IconEye className="h-3.5 w-3.5" />
                            <span>Preview</span>
                          </button>
                          <button
                            type="button"
                            disabled={creatingId !== null}
                            onClick={() =>
                              void createAndOpen(
                                tpl.id,
                                tpl.definition.title,
                                tpl.target,
                                tpl.definition,
                                tpl.publishImmediately,
                              )
                            }
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 -mr-1.5 text-[12.5px] font-semibold text-brand-hover transition-colors hover:bg-brand-soft/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60"
                            data-testid={`template-use-btn-${tpl.id}`}
                          >
                            {busy ? (
                              <span>Creating...</span>
                            ) : (
                              <>
                                <span>Use template</span>
                                <IconArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={previewTemplate !== null}
        onClose={() => setPreviewTemplate(null)}
        size="4xl"
        title={previewTemplate ? `${previewTemplate.name} Preview` : "Template Preview"}
        description="Try answering questions in this interactive preview before creating your form."
        footer={
          previewTemplate ? (
            <>
              <Button variant="ghost" onClick={() => setPreviewTemplate(null)}>
                Back to gallery
              </Button>
              <Button
                variant="primary"
                loading={creatingId === previewTemplate.id}
                onClick={() => {
                  const tpl = previewTemplate;
                  setPreviewTemplate(null);
                  void createAndOpen(
                    tpl.id,
                    tpl.definition.title,
                    tpl.target,
                    tpl.definition,
                    tpl.publishImmediately,
                  );
                }}
              >
                Use this template
                <IconArrowRight className="h-4 w-4" />
              </Button>
            </>
          ) : undefined
        }
      >
        {previewTemplate && (
          <div
            className="max-h-[70vh] overflow-y-auto rounded-[14px] border border-line bg-bg"
            data-testid="template-live-preview"
          >
            <UnifiedFormRenderer
              slug={`preview-${previewTemplate.id}`}
              definition={previewTemplate.definition}
              previewMode
              shieldEnabled={false}
            />
          </div>
        )}
      </Dialog>

      <ImportFormV2Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(def) => {
          setImportOpen(false);
          toast.info("Imported draft loaded into Forms Studio. Review before publishing.");
          void createAndOpen("imported", def.title || "Imported form", "task", def, false);
        }}
      />
    </>
  );
}
