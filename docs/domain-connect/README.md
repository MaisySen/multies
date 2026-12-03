# Domain Connect Template Submission (Multies)

This folder contains the Domain Connect service template (`multies.si.mail.json`) used by Multies' zero-cost 1-click DNS setup flow.

## How to enable 1-click approval with GoDaddy, Cloudflare, IONOS, Squarespace, and Porkbun

1. Fork `https://github.com/Domain-Connect/Templates` and copy `multies.si.mail.json` into the repository root with filename `multies.si.mail.json` (`providerId: "multies.si"`, `serviceId: "mail"`).
2. Open a Pull Request against `Domain-Connect/Templates` and follow the repository checklist (usually approved by participating DNS providers in 1 to 3 weeks at no cost).
3. Once approved by a DNS provider, Multies automatically detects `templateSupported: true` via `/v2/domainTemplates/providers/multies.si/services/mail` and enables the **Auto-configure with \<Provider\>** button on `/app/domains/:id`.
