/**
 * Login fix (MPLAT-23): English for the two-step wall, the note after the provider's authenticator setup and the
 * "sign in again first" step. It ships with those screens (loaded only when someone is blocked or asked to sign in
 * again), not with the app's first load. Add a key here first, then its Nepali and Hindi in w3/ne.ts and w3/hi.ts.
 * The tab title while the wall is up (shell.twostep_title) stays in en-app.ts, because the shell sets it.
 */
import { addEnglish } from "../index";

export const enTwoStep = {
  "twostep.account_lead": "Turn on two-step verification in Account and security, then come back here.",
  "twostep.added_still_blocked": "Your passkey is added, but this account still can't continue. Check again, or sign out and sign in with your passkey.",
  "twostep.authenticator_failed": "Couldn't open the authenticator app setup. Try again.",
  "twostep.authenticator_lead": "Set up an authenticator app. It gives you a short code to confirm it's you.",
  "twostep.check_again": "Check again",
  "twostep.check_failed": "Your passkey is added, but Multies couldn't be reached to check it.",
  "twostep.intro": "Your account needs a second way to confirm it's you before you continue.",
  "twostep.intro_named": "Your account needs a second way to confirm it's you before you open {name}.",
  "twostep.loading": "Loading ways to confirm it's you",
  "twostep.passkey_failed": "That passkey couldn't be added. Try again.",
  "twostep.passkey_lead": "Use Face ID, your fingerprint or your device PIN. There's nothing to type or remember.",
  "twostep.passkey_only_lead": "This workspace accepts only a passkey. Use Face ID, your fingerprint or your device PIN.",
  "twostep.passkey_only_unsupported": "This workspace accepts only a passkey, and this browser can't make one. Open Multies in a browser or on a device that supports passkeys, such as a recent Safari, Chrome, Edge or Firefox.",
  "twostep.return_continue": "Continue where you were",
  "twostep.return_done": "Two-step is set up.",
  "twostep.return_signed_in_as": "You're signed in as {email}.",
  "twostep.return_try_authenticator": "Try the authenticator app again",
  "twostep.return_unfinished": "Two-step with your sign-in provider didn't finish.",
  "twostep.set_up_authenticator": "Set up an authenticator app",
  "twostep.sign_in_again": "Sign in again",
  "twostep.sign_in_again_lead": "To add this safely, sign in again first. This signs this browser out, then brings you straight back here.",
  "twostep.sign_in_failed": "Couldn't start signing in. You're still signed in. Try again.",
  "twostep.use_authenticator": "Use an authenticator app instead",
  "twostep.use_passkey": "Use Face ID, fingerprint or device PIN",
} as const;

addEnglish(enTwoStep);
