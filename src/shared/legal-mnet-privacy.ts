import { LEGAL_ENTITY as E, MNET_PRIVACY_SLUG, type LegalDoc } from "./legal-meta";

/** The date the Mnet privacy policy took effect and was last changed. */
export const MNET_PRIVACY_DATE = "18 December 2026";

/**
 * The Mnet privacy policy, at multies.si/mnet/privacy: the address the Mnet apps link to from version 0.11.0, and the
 * one given to Apple, Google and Microsoft. Each statement comes from the Mnet sources (the apps' permissions and
 * privacy manifest, the Mnet server's operations guide, the session layer and the device permissions contract) and
 * from docs/mnet-enrollment.md here. Where a fact is not settled there, it says the narrower thing.
 *
 * Device permissions (sharing choices, history, notices) come with a later Multies release. Every sentence about them
 * says "where device permissions are available", and the section "people" says what holds until then, so the page
 * is true before and after that release.
 *
 * Unlike the Multies documents, it names its providers (Render, Cloudflare, Google), as the Mnet apps already do on
 * their own screens. So it stays out of LEGAL_DOCS, whose documents name providers by what they do.
 */
export const MNET_PRIVACY: LegalDoc = {
  slug: MNET_PRIVACY_SLUG,
  title: "Mnet privacy policy",
  summary: "What the Mnet app and service collect, why, who can see it, how long it is kept, and how to see, copy or delete it.",
  dated: { effective: MNET_PRIVACY_DATE, updated: MNET_PRIVACY_DATE },
  sections: [
    { id: "who", title: "Who we are", body: [
      `Mnet is provided by ${E.name}, ABN ${E.abn}, ${E.address} ("Fintex", "we", "us"). Fintex also provides Multies.`,
      "Mnet is an app for Android phones and iPhones. It connects the devices of people in the same Multies workspace on a private network, so that they can see each other's devices and, when allowed, view or control a screen. Mnet for Windows is not offered yet. This policy will cover it before it is.",
      "This policy covers the Mnet apps and the Mnet service, our server that keeps the list of devices and helps them reach each other. Your Multies account, your workspace and the Multies website are covered by the Multies privacy policy at multies.si/privacy.",
      `This policy explains how we handle personal information in Mnet under the Privacy Act 1988 (Cth) and the Australian Privacy Principles. It takes effect on ${MNET_PRIVACY_DATE}. Questions or requests: ${E.privacyEmail}.`,
    ] },
    { id: "short", title: "Mnet in short", body: [
      { list: [
        "Nobody can view or control a device unless someone at it taps Allow, or its owner set it up, at the device itself, to let people in without asking.",
        "Screen pictures, taps and chat messages go only to the device at the other end of a session, encrypted. They are not saved or recorded by the Mnet apps, the Mnet service, Multies or us.",
        "The Mnet service learns only what it needs to connect your devices, such as their names, your name and workspace, their keys and their network addresses. Your other internet traffic does not go through it.",
        "Mnet has no advertising and no analytics. It does not track you across other apps or websites, and we do not sell personal information.",
        "Face, fingerprint and passcode checks happen on your device. Mnet learns only whether the check succeeded.",
        "The history of who used a device is deleted after 90 days, and only the device's owner can read it.",
      ] },
    ] },
    { id: "collect", title: "What Mnet collects and why", body: [
      "Mnet collects only what it needs to connect your devices and to let you decide who can use them.",
      { list: [
        "Your Multies account. When you choose Continue with Multies, you sign in on the Multies website, not in Mnet, and Mnet never receives your Multies password. Multies then tells the Mnet service your name, your account ID, your workspace's name and ID, your role in it, and an ID for the device. The Mnet service uses them to add the device to your workspace's network and to show it under your name. A code from the Devices page in Multies does the same for the person who made it, without signing in on the phone.",
        "Device name and type. The name comes from your phone's settings or its model, and you can change it on the Multies page where you allow the device. The type says whether it is an Android phone, an iPhone or a computer. Both go to Multies and the Mnet service when you add the device, and your team sees them as described in What other people can see.",
        "Device keys. The app makes a pair of keys on the device. The private key never leaves the device. The public key lets other devices recognise yours and encrypt what they send it, so the Mnet service and the devices allowed to connect to yours receive it. Multies receives only a fingerprint of it: a short code worked out from the public key. The Mnet service also gives each device a credential, so that the device can prove who it is.",
        "Network addresses. The Mnet service gives each device a private address on your team's network. To connect two devices it also needs each one's connection points: the internet address and port your device is reached at, and its own addresses on the networks it uses, such as its Wi-Fi address, so that a device nearby can connect to it directly. Mnet uses them only to connect devices, never to work out where you are.",
        "Online status. The Mnet service knows when each device last connected, and Multies shows whether it is online.",
        "Who used which device, and when. Where device permissions are available, each time someone views or controls a device, that device reports to Multies who it was, which of their devices they used, when the session started and ended, whether they only viewed or also controlled, whether it opened without asking, and who ended it.",
        "Sharing choices. Where device permissions are available, Multies keeps who may see, view or control each of your devices, and a copy of who may connect without asking (see Viewing and controlling a screen).",
        "Notices. Where device permissions are available, Multies records when a new device joins your account and when one of your devices opened without asking, so that Mnet and Multies can tell you.",
        "Service records. The Mnet service records events such as a device joining, leaving, being removed or being refused, with the time, the device's name and ID, and the internet address the request came from. We use them to run and secure the service and to look into problems.",
        "Messages to us. What you send when you email us.",
      ] },
      "Finding a direct route. To help two devices connect directly, the app asks public servers run by Google and Cloudflare (called STUN servers) which internet address and port the device is reached at. Google and Cloudflare see that address and port and the request itself. The request carries no names, screen pictures or messages.",
      "Name lookups on Android. A name lookup turns a name, such as a website's, into an address. While Mnet is connected on an Android phone, it answers lookups for your team's device names, which end in .mnet. It passes every other lookup, including other apps' lookups, to your phone's usual lookup service, or to Cloudflare's 1.1.1.1 when there is none, and that service sees the names looked up. Mnet does not store them. On an iPhone, only names ending in .mnet go to Mnet.",
    ] },
    { id: "not-collected", title: "What Mnet does not collect", body: [
      { list: [
        "What is on your screen. Pictures of a shared screen, remote taps and chat messages travel only between the two devices in a session. The apps hold them in memory to show or send them, and do not save or record them. The Mnet service, Multies and Fintex never store them.",
        "When two devices cannot connect directly, the Mnet service passes their traffic between them. This is called relaying. That traffic stays encrypted, and the service cannot read it. No screen, tap or message reaches our servers in any other way.",
        "Your other internet traffic. Only traffic for your team's devices goes through Mnet, apart from the name lookups on Android described above. The rest of your internet use is left alone, and Mnet does not store browsing data.",
        "Your Multies password and sign in. Mnet never receives them.",
        "Your location, contacts, photos, files, camera or microphone. The apps do not ask for any of them.",
        "Biometric data. Face, fingerprint and passcode checks are done by Android or iOS on your device, and Mnet receives only whether the check succeeded.",
        "Advertising, analytics and tracking. The Mnet apps and the Mnet service contain no advertising or analytics and do not track you across other apps or websites. We do not sell or rent personal information.",
      ] },
    ] },
    { id: "people", title: "What other people can see", body: [
      { list: [
        "Your team. Devices in your workspace that may connect to yours receive what they need to reach it: its name, your name, its type, its address on the team network, its public key and its connection points. A device that may only see yours receives its name, your name, its type and whether it is online. Devices in other workspaces never receive any of it.",
        "Multies. Where device permissions are available, the Devices page shows each member their own devices and the devices shared with them. Workspace owners and admins also see every device in the workspace, whose it is and its type, so that they can remove it. They cannot see or change who a device is shared with, cannot give anyone access to it, and cannot read its history.",
        "The person viewing your screen. They see everything on it while they view, and they can take a screenshot or a photo of it. Share only with people you trust, and stop sharing before you open anything private.",
        "Fintex. The people at Fintex who run Mnet can see the Mnet service's list of devices, with device names, owners, workspaces and the addresses devices report. We use it only to run, fix and secure Mnet.",
      ] },
      "Device permissions come with an update to Multies and the Mnet service. If the sharing pages in the Mnet app say Not available yet, that update has not reached your workspace. Until it does, every member of a workspace can see the name, owner, type and online status of every device in it on the Devices page in Multies, and Multies keeps no sharing choices, history or notices.",
    ] },
    { id: "screens", title: "Viewing and controlling a screen", body: [
      "Someone at the device taps Allow for each session, or declines. In a workspace this is the only way in, unless the device's owner turned on Always allow for that person or device, as described below. Invite networks differ a little: see Joining with an invite link.",
      "Where device permissions are available, each device in a workspace has its own list of who may use it, at one of three levels: See (the device appears in their list, online or offline), View (they can watch its screen) and Control (they can also tap, click and type, where the device allows it). Your own devices start with Control for each other, still asking first. Nobody else gets anything until you share, unless a workspace owner or admin chose that new devices start with See for everyone in the workspace.",
      "Always allow, also part of device permissions, lets one person, or one of your own devices, in without anyone at the device. It can only be turned on at the device itself, after the device's fingerprint, face or screen lock check, and never from Multies, from another device or by an admin. For another person it lasts at most 90 days. The phone that connects this way must first confirm its own user with a face, fingerprint or passcode check. The list lives on the shared device. Multies and the Mnet service keep a copy only to show it, and the copy cannot let anyone in. Workspace owners and admins can turn Always allow off for the whole workspace. The device's owner gets a notice each time it opens without asking.",
      "On an Android phone:",
      { list: [
        "To share its screen, someone at the phone chooses Show my screen now and accepts Android's screen capture prompt. For Always allow, sharing then stays on until someone stops it or the phone restarts. From Android 15, Android also stops it when the phone locks. While someone views the phone this way, Mnet keeps its screen on.",
        "While anyone is viewing, the phone shows a notification that names them, with Stop. Stop ends the session at once and also pauses Always allow.",
        "Control is a separate step. When a viewer asks for control, the phone asks View only or Allow control. Control also needs Mnet's accessibility service, which Mnet explains first and which you turn on in Android's settings, or decline. Someone with Always allow at the Control level can control the phone without anyone tapping Allow control.",
        "Mnet's accessibility service only taps and scrolls for the person allowed control, while the screen is shared. It does not read what is on the screen, does not receive accessibility events and does not type text. Mnet is not an accessibility tool for people with disabilities.",
        "The person at the phone can take control back, or stop sharing, at any time.",
      ] },
      "On an iPhone, Mnet shows you other devices' screens and, where allowed, lets you control them. Mnet cannot show an iPhone's own screen to others yet, and nothing can control an iPhone.",
      "Coming back to a session. If the viewer's app goes to the background or loses its connection, the viewer can return to the same session within 10 minutes, and within 8 hours of the session starting, without a new question. This uses a one-time ticket that both devices hold in memory only. It is never saved, shown or sent to us. Meanwhile no picture is sent, and the shared phone shows that the viewer is away, with Stop.",
      "While you view another device, Mnet keeps its picture out of your phone's app switcher.",
    ] },
    { id: "phone", title: "Permissions on your phone", body: [
      "Android asks you to allow:",
      { list: [
        "VPN, once, after Mnet explains what it does. A VPN lets an app carry some of the phone's traffic. Mnet uses it only for traffic to your team's devices and for the name lookups described above.",
        "Screen capture, each time you share your screen.",
        "Accessibility, only if you let someone control the phone. It is optional.",
        "Notifications, to show that Mnet is connected, that someone asks to view or is viewing your screen, and that a device opened without asking. They are made on the phone. Mnet uses no push notification service.",
        "Your fingerprint, face or screen lock, before Always allow is turned on or back on, and before you open a device that opens without asking. Mnet receives only whether the check succeeded.",
      ] },
      "Mnet also notices when an Android phone changes network, and reads the phone's own addresses on its Wi-Fi and mobile networks, so that it reconnects quickly and nearby devices can reach it directly. Android does not ask about this.",
      "An iPhone asks you to allow:",
      { list: [
        "A VPN configuration. This is how Mnet reaches your team's devices. Only traffic for your team's devices, and names ending in .mnet, go through it.",
        "Local network access, so that Mnet can connect directly to your team's devices on the same Wi-Fi.",
        "Face ID, Touch ID or your passcode, before you open a device that opens without asking. Mnet receives only whether the check succeeded.",
      ] },
      "Neither app asks for your location, contacts, photos, camera or microphone. To add a phone with a code from Multies, you scan the code with the phone's own camera app.",
    ] },
    { id: "where", title: "Where it is kept and who handles it", body: [
      { list: [
        "On your phone: in Mnet's private storage on the device.",
        "The Mnet service: run by Fintex on Render, a hosting company, in Singapore. It keeps the list of devices, connects devices, relays traffic when needed, and writes its service records to Render's logs.",
        "Multies: run by Fintex on Cloudflare, with its database placed in Cloudflare's Oceania region. It keeps the records of devices added through Multies, sharing choices, history and notices. It also stores the Mnet service's saved copy of its list of devices, which is encrypted with a key that only the Mnet service holds, so Multies cannot read it.",
        "Google and Cloudflare: their STUN servers see a device's internet address when it looks for a direct route.",
        "Your phone's usual lookup service, or Cloudflare's 1.1.1.1: name lookups on Android, as described above.",
        "Apple and Google: they deliver the apps (through TestFlight, the App Store and Google Play), and their systems run the face, fingerprint and passcode checks on your device. Their own privacy policies cover what they collect.",
      ] },
      "We do not share Mnet's records with anyone else, unless Australian law requires it. Then we will tell you, unless the law forbids it.",
    ] },
    { id: "overseas", title: "Outside Australia", body: [
      "Fintex is in Australia. The Mnet service runs in Singapore, so the list of devices, the service records and relayed traffic are handled there. Multies keeps its records in a database placed in Cloudflare's Oceania region, and requests to Multies first reach the Cloudflare location nearest the device. Google's and Cloudflare's STUN servers, and Cloudflare's 1.1.1.1, answer from locations around the world. Traffic between two devices travels between the places those devices are.",
    ] },
    { id: "keep", title: "How long we keep it", body: [
      { list: [
        "On your phone: until you sign out of Mnet (Settings, then Sign out) or delete the app. Turning Mnet off or disconnecting deletes nothing. Signing out removes the phone from your workspace and deletes its identity and sharing data from the phone. On Android it also deletes the app's settings, except your answers about the VPN explanation, notifications and battery use.",
        "A sign in with Multies that is not finished: on Android, the one-time sign in record is deleted when the sign in ends, and after 15 minutes at the latest.",
        "The Mnet service's list of devices: while the device is in your workspace. A device is removed when it signs out, when it or its owner is removed in Multies, or when its owner loses access to the workspace. A device added through Multies that is no longer used is removed when its access runs out, within 180 days.",
        "Connection points: held in the Mnet service's memory and replaced when they change. They are not part of its saved copy.",
        "The Mnet service's saved copy in Multies: Multies keeps the newest five copies and one from each of the last seven days, so that the service can recover from a fault. Older copies are deleted as new ones are saved.",
        "Service records: written to Render's logs, which Render keeps for a time set by its own service. We do not set that time. The copy on the service's own disk is lost whenever the service restarts.",
        "Multies' record of each device added through Multies (its name, type, key fingerprint, who added it, and when it joined and was removed): for as long as your Multies account and the workspace exist. Deleting either deletes it.",
        "Sharing choices: until you change them. They are deleted when the device is removed, or when the person they name leaves the workspace. When a device signs out, its own choices are kept in case it is added again, until you leave the workspace.",
        "History, and the notifications about it: 90 days, then deleted. When someone deletes their Multies account, their name is removed from other people's history.",
        "Screen pictures, taps and chat messages: only in the memory of the two devices, never saved.",
        "Emails to us: until we delete them. There is no automatic deletion schedule.",
        "Records kept by Render, Google, Cloudflare and your phone's lookup service: under their own policies.",
      ] },
    ] },
    { id: "rights", title: "See, copy, correct or delete your information", body: [
      "You can, at any time and without charge:",
      { list: [
        "See it. The Devices page in Multies lists your devices. Where device permissions are available, it and the Mnet app also show who can use each device and its history.",
        "Get a copy. Email us for a copy of the Mnet records about you. Where device permissions are available, your Multies data export (Settings, Account, Your data) also includes your devices, who can use them, their history, and when you opened other people's devices, without saying whose. A workspace export includes the workspace's Mnet rules and the devices of the person who exports it.",
        "Correct it. Where device permissions are available, you can rename a device in the Mnet app or in Multies. For anything else, ask us.",
        "Sign out in the Mnet app (Settings, then Sign out). This removes the device from your workspace and deletes its identity and sharing data from the phone.",
        "Remove a device on the Devices page in Multies. Anyone can remove their own devices, and workspace owners and admins can remove any device in their workspace. The Mnet service drops it within about a minute.",
        "Delete your Multies account (Settings, Account, Delete account, or multies.si/delete-account). This removes all your devices and deletes your Mnet records in Multies. Deleting a workspace does the same for every device in it. Saved copies of the Mnet service's list made before then are deleted as newer ones are saved.",
        "Delete the app. This deletes Mnet's data from the phone, but the device stays listed until it is removed as above or its access runs out.",
        "Ask us to delete anything else, such as service records, by email. We may need to check that the request is yours before we act on it. A matching device name alone is not enough.",
      ] },
      "We cannot delete copies held by others: what a viewer saw, photographed or copied, or records that Render, Google, Cloudflare or your phone's lookup service keep under their own policies.",
      `If you are unhappy with how we handled your information, contact ${E.privacyEmail} first. You can also complain to the Office of the Australian Information Commissioner (oaic.gov.au, 1300 363 992) or, in Europe, your local data protection authority.`,
    ] },
    { id: "invite", title: "Joining with an invite link", body: [
      "Someone who runs a network can send you an invite link instead of you joining through Multies. A device that joins this way is not linked to a Multies account: the network knows it by its name, key and addresses, not by your name. Device permissions, history, notices and Always allow belong to workspaces and do not apply. Someone at the device taps Allow for each viewer, or on Android the person sharing can let viewers in without asking for one sharing session, to view only.",
      "Before you join, the app shows which network and which server the link is for. If that server is run by someone other than Fintex, your device's details go to them, and their own practices apply, not this policy.",
    ] },
    { id: "security", title: "Security", body: [
      "Traffic between devices is encrypted with WireGuard, a widely used method for private networks, also when it is relayed through the Mnet service. Connections between the apps, the Mnet service and Multies are encrypted (HTTPS). Each device's private key never leaves it. The Mnet service's saved copy in Multies is encrypted with a key that only the service holds. The apps keep their data in their own private storage and ask Android and iOS to leave it out of backups and transfers to a new phone.",
      "Encryption does not hide what you share from the person you share it with, and it cannot protect a device that someone else already controls.",
      `To report a security problem, email ${E.privacyEmail}. If a data breach is likely to cause serious harm, we will tell the people affected and the Office of the Australian Information Commissioner (OAIC) under the Notifiable Data Breaches scheme.`,
    ] },
    { id: "children", title: "Children", body: [
      "Mnet is for people who work together in a Multies workspace and is not directed at children. You must be at least 16 to use Multies. We do not knowingly collect information from anyone under 16. If you think a child is using Mnet, email us and we will remove their devices.",
    ] },
    { id: "changes", title: "Changes and contact", body: [
      "When Mnet's handling of personal information changes, we update this page and the date at the top. Mnet for Windows, and showing an iPhone's screen to others, will be added here before they are offered.",
      `Questions, requests and complaints: ${E.privacyEmail}. Please never email passwords, invite links or keys.`,
      `Mnet is provided by ${E.name} (ABN ${E.abn}), New South Wales, Australia. Contact: ${E.contactEmail}.`,
    ] },
  ],
};
