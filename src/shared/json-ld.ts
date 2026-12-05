/**
 * Server-rendered Schema.org JSON-LD for public marketing pages (SEO & AI Agent Discoverability / GEO).
 * Safe against HTML/script breakouts (escapes "<") and works without changing appCsp() because
 * <script type="application/ld+json"> is non-executable metadata.
 */
import { GET_THE_APP } from "./get-the-app";
import { LEGAL_ENTITY } from "./legal-entity";
import { AREAS } from "./marketing-areas";
import { SWITCH_SOURCES } from "./switch-sources";
import { LANDING_FAQ, PRICING_FAQ, type PublicFaqItem } from "./public-faq";

const SITE_URL = "https://multies.si";
const APP_STORE_URL = GET_THE_APP.appStoreUrl ?? "https://apps.apple.com/us/app/multies/id6826562106";

function faqSchema(items: readonly PublicFaqItem[]) {
  return {
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };
}

function breadcrumbs(items: { name: string; url: string }[]) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, idx) => ({
      "@type": "ListItem",
      position: idx + 1,
      name: item.name,
      item: item.url,
    })),
  };
}

export function jsonLdForPath(rawPath: string): string | null {
  const clean = rawPath === "/" ? "/" : rawPath.replace(/\/+$/, "");

  const organization = {
    "@type": "Organization",
    "@id": `${SITE_URL}/#organization`,
    name: LEGAL_ENTITY.name,
    url: SITE_URL,
    email: LEGAL_ENTITY.contactEmail,
    logo: `${SITE_URL}/icon-512.png`,
    sameAs: [LEGAL_ENTITY.website, APP_STORE_URL],
  };

  const website = {
    "@type": "WebSite",
    "@id": `${SITE_URL}/#website`,
    url: SITE_URL,
    name: "Multies",
    publisher: { "@id": `${SITE_URL}/#organization` },
  };

  const software = {
    "@type": "SoftwareApplication",
    "@id": `${SITE_URL}/#software`,
    name: "Multies",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web, iOS",
    url: SITE_URL,
    downloadUrl: APP_STORE_URL,
    publisher: { "@id": `${SITE_URL}/#organization` },
    offers: [
      {
        "@type": "Offer",
        name: "Multies Free",
        price: "0",
        priceCurrency: "AUD",
        description: "1 custom domain, 3 mailboxes, 3 people, 3 agent inboxes, every feature included.",
      },
      {
        "@type": "Offer",
        name: "Enterprise",
        price: "149",
        priceCurrency: "AUD",
        description: "Up to 250 domains and 1,000 seats with SSO, SCIM provisioning, and legal holds.",
      },
    ],
  };

  const graph: Record<string, unknown>[] = [organization, website, software];

  if (clean === "/") {
    graph.push(faqSchema(LANDING_FAQ));
  } else if (clean === "/pricing") {
    graph.push(faqSchema(PRICING_FAQ));
    graph.push(breadcrumbs([
      { name: "Multies", url: `${SITE_URL}/` },
      { name: "Pricing", url: `${SITE_URL}/pricing` },
    ]));
  } else if (clean === "/download") {
    graph.push({
      "@type": "MobileApplication",
      name: "Multies",
      operatingSystem: "iOS 16.4 or later",
      applicationCategory: "BusinessApplication",
      installUrl: APP_STORE_URL,
      downloadUrl: APP_STORE_URL,
      offers: {
        "@type": "Offer",
        price: "0",
        priceCurrency: "AUD",
      },
    });
    graph.push(breadcrumbs([
      { name: "Multies", url: `${SITE_URL}/` },
      { name: "Download", url: `${SITE_URL}/download` },
    ]));
  } else if (clean.startsWith("/features/")) {
    const slug = clean.slice("/features/".length);
    const area = AREAS.find((a) => a.slug === slug);
    if (area) {
      graph.push(breadcrumbs([
        { name: "Multies", url: `${SITE_URL}/` },
        { name: "Features", url: `${SITE_URL}/features` },
        { name: area.name, url: `${SITE_URL}/features/${area.slug}` },
      ]));
    }
  } else if (clean.startsWith("/switch/")) {
    const slug = clean.slice("/switch/".length);
    const src = SWITCH_SOURCES.find((s) => s.slug === slug);
    if (src) {
      graph.push(breadcrumbs([
        { name: "Multies", url: `${SITE_URL}/` },
        { name: "Switch", url: `${SITE_URL}/switch` },
        { name: src.label, url: `${SITE_URL}/switch/${src.slug}` },
      ]));
    }
  }

  return JSON.stringify({
    "@context": "https://schema.org",
    "@graph": graph,
  }).replace(/</g, "\\u003c");
}
