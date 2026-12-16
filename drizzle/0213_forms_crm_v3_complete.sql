-- Forms & CRM v3 Complete Parity (Privyr + Tally + Typeform MPRS):
-- 1. First-class contacts.display_name (Preferred Greeting Name), crm_tracked_assets.subteam_id,
--    and form_submissions 6-dimension analytics, human flag, and favorites.
-- 2. Privyr: crm_inbound_keyword_rules, crm_whatsapp_campaigns, crm_whatsapp_campaign_recipients,
--    crm_ai_qualifier_sessions, crm_ai_qualifier_messages.
-- 3. Tally + Typeform: workspace_brand_kits, form_block_comments, form_integrations, form_partial_reminders.

ALTER TABLE `contacts` ADD COLUMN `display_name` text;
ALTER TABLE `crm_tracked_assets` ADD COLUMN `subteam_id` text;
ALTER TABLE `form_submissions` ADD COLUMN `analytics_meta_json` text;
ALTER TABLE `form_submissions` ADD COLUMN `is_human` integer NOT NULL DEFAULT 1;
ALTER TABLE `form_submissions` ADD COLUMN `favorited_at` integer;

CREATE INDEX IF NOT EXISTS `crm_tracked_assets_subteam_idx` ON `crm_tracked_assets` (`org_id`, `subteam_id`);
CREATE INDEX IF NOT EXISTS `form_submissions_fav_idx` ON `form_submissions` (`org_id`, `form_id`, `favorited_at`);

CREATE TABLE IF NOT EXISTS `crm_inbound_keyword_rules` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `name` text NOT NULL,
  `keywords_json` text NOT NULL DEFAULT '[]',
  `match_mode` text NOT NULL DEFAULT 'contains',
  `template_id` text,
  `asset_id` text,
  `sequence_id` text,
  `assign_subteam_id` text,
  `enabled` integer NOT NULL DEFAULT 1,
  `hit_count` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_inbound_keyword_rules_org_idx` ON `crm_inbound_keyword_rules` (`org_id`, `enabled`);

CREATE TABLE IF NOT EXISTS `crm_whatsapp_campaigns` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `name` text NOT NULL,
  `channel` text NOT NULL DEFAULT 'whatsapp_cloud',
  `template_id` text,
  `meta_template_name` text,
  `body_template` text NOT NULL DEFAULT '',
  `asset_id` text,
  `status` text NOT NULL DEFAULT 'draft',
  `scheduled_at` integer,
  `started_at` integer,
  `completed_at` integer,
  `total_recipients` integer NOT NULL DEFAULT 0,
  `sent_count` integer NOT NULL DEFAULT 0,
  `delivered_count` integer NOT NULL DEFAULT 0,
  `read_count` integer NOT NULL DEFAULT 0,
  `replied_count` integer NOT NULL DEFAULT 0,
  `failed_count` integer NOT NULL DEFAULT 0,
  `created_by` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_whatsapp_campaigns_org_idx` ON `crm_whatsapp_campaigns` (`org_id`, `status`, `created_at`);

CREATE TABLE IF NOT EXISTS `crm_whatsapp_campaign_recipients` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `campaign_id` text NOT NULL REFERENCES `crm_whatsapp_campaigns`(`id`) ON DELETE cascade,
  `contact_id` text,
  `phone_e164` text NOT NULL,
  `display_name` text NOT NULL DEFAULT '',
  `status` text NOT NULL DEFAULT 'queued',
  `outbound_request_id` text,
  `error` text,
  `sent_at` integer,
  `delivered_at` integer,
  `read_at` integer,
  `replied_at` integer
);
CREATE INDEX IF NOT EXISTS `crm_wa_campaign_recip_idx` ON `crm_whatsapp_campaign_recipients` (`campaign_id`, `status`);
CREATE INDEX IF NOT EXISTS `crm_wa_campaign_recip_org_idx` ON `crm_whatsapp_campaign_recipients` (`org_id`, `contact_id`);

CREATE TABLE IF NOT EXISTS `crm_ai_qualifier_sessions` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `contact_id` text NOT NULL,
  `channel` text NOT NULL DEFAULT 'whatsapp',
  `status` text NOT NULL DEFAULT 'active',
  `intent_score` integer NOT NULL DEFAULT 0,
  `intent_label` text NOT NULL DEFAULT 'unknown',
  `turns_used` integer NOT NULL DEFAULT 0,
  `max_turns` integer NOT NULL DEFAULT 6,
  `answers_json` text NOT NULL DEFAULT '{}',
  `handover_reason` text,
  `handed_over_at` integer,
  `assigned_to_user_id` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_ai_qual_sessions_org_idx` ON `crm_ai_qualifier_sessions` (`org_id`, `contact_id`, `status`);

CREATE TABLE IF NOT EXISTS `crm_ai_qualifier_messages` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `session_id` text NOT NULL REFERENCES `crm_ai_qualifier_sessions`(`id`) ON DELETE cascade,
  `role` text NOT NULL,
  `content` text NOT NULL,
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `crm_ai_qual_messages_sess_idx` ON `crm_ai_qualifier_messages` (`session_id`, `created_at`);

CREATE TABLE IF NOT EXISTS `workspace_brand_kits` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `name` text NOT NULL,
  `source_url` text,
  `logo_url` text,
  `primary_color` text NOT NULL DEFAULT '#2563eb',
  `bg_color` text NOT NULL DEFAULT '#f8fafc',
  `card_color` text NOT NULL DEFAULT '#ffffff',
  `text_color` text NOT NULL DEFAULT '#0f172a',
  `font_family` text NOT NULL DEFAULT 'Inter, system-ui, sans-serif',
  `button_style` text NOT NULL DEFAULT 'rounded',
  `is_default` integer NOT NULL DEFAULT 0,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `workspace_brand_kits_org_idx` ON `workspace_brand_kits` (`org_id`, `is_default`);

CREATE TABLE IF NOT EXISTS `form_block_comments` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `form_id` text NOT NULL REFERENCES `forms`(`id`) ON DELETE cascade,
  `block_id` text NOT NULL,
  `author_user_id` text,
  `author_name` text NOT NULL DEFAULT '',
  `body` text NOT NULL,
  `resolved_at` integer,
  `resolved_by` text,
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `form_block_comments_form_idx` ON `form_block_comments` (`org_id`, `form_id`, `block_id`);

CREATE TABLE IF NOT EXISTS `form_integrations` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `form_id` text NOT NULL REFERENCES `forms`(`id`) ON DELETE cascade,
  `provider` text NOT NULL,
  `connected_account_id` text,
  `config_json` text NOT NULL DEFAULT '{}',
  `enabled` integer NOT NULL DEFAULT 1,
  `last_synced_at` integer,
  `last_error` text,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `form_integrations_form_idx` ON `form_integrations` (`org_id`, `form_id`, `enabled`);

CREATE TABLE IF NOT EXISTS `form_partial_reminders` (
  `id` text PRIMARY KEY NOT NULL,
  `org_id` text NOT NULL REFERENCES `organizations`(`id`) ON DELETE cascade,
  `form_id` text NOT NULL REFERENCES `forms`(`id`) ON DELETE cascade,
  `partial_id` text NOT NULL,
  `email` text NOT NULL,
  `resume_url` text NOT NULL,
  `status` text NOT NULL DEFAULT 'scheduled',
  `scheduled_at` integer NOT NULL,
  `sent_at` integer,
  `created_at` integer NOT NULL
);
CREATE INDEX IF NOT EXISTS `form_partial_reminders_due_idx` ON `form_partial_reminders` (`status`, `scheduled_at`);
