/**
 * English for the first run onboarding (name, zone and workspace). It ships with those screens (they import this module), not with the app's first load (perf-r40
 * holds My Work's first load under 300 KB). Add a key here first, then its Nepali and Hindi in w3/ne.ts and w3/hi.ts.
 */
import { addEnglish } from "../index";

export const enOnboarding = {
  "onboarding.a_few_details_so_times_dates_and_your_workspace": "A few details so times, dates and your workspace look right wherever you are. We filled in what your browser told us.",
  "onboarding.add_my_domain": "Add my domain",
  "onboarding.chat_mail_meetings_and_reminders_show_in_this_zo": "Chat, mail, meetings and reminders show in this zone.",
  "onboarding.choose_a_country": "Choose a country",
  "onboarding.company_or_team": "Company or team",
  "onboarding.connect_my_email": "Connect my email",
  "onboarding.connect_your_existing_email": "Connect your existing email",
  "onboarding.country": "Country",
  "onboarding.gmail_outlook_yahoo_icloud_zoho_fastmail_gmx_or": "Gmail, Outlook, Yahoo, iCloud, Zoho, Fastmail, GMX or any IMAP mailbox, with your real address. Mail syncs both ways and replies go out through your own provider.",
  "onboarding.go_to_multies": "Go to Multies",
  "onboarding.how_do_you_want_to_use_email": "How do you want to use email?",
  "onboarding.language": "Language",
  "onboarding.language_hint": "Multies shows in this language when it is English, Nepali or Hindi, and uses it for dates and numbers.",
  "onboarding.open_inbox": "Open inbox",
  "onboarding.optional_you_can_change_it_later_in_settings": "Optional. You can change it later in Settings.",
  "onboarding.pick_one_now_or_later_tasks_chat_and_meetings_wo": "Pick one now or later. Tasks, chat and meetings work straight away either way.",
  "onboarding.time_zone": "Time zone",
  "onboarding.use_your_own_domain": "Use your own domain",
  "onboarding.welcome_to_multies": "Welcome to Multies",
  "onboarding.where_your_data_lives": "Where your data lives",
  "onboarding.your_name": "Your name",
} as const;

addEnglish(enOnboarding);
