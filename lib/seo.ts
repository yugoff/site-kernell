import type { Metadata } from "next";
import { CLOUD_URL, EMAIL, LEGAL, TELEGRAM_URL } from "./contact";
import { cases } from "./site-content";

export const SITE_URL = "https://kernell.ru";
export const SITE_NAME = "Kernell";
export const SITE_TITLE = "Kernell — ИИ, который окупается";
export const SITE_DESCRIPTION =
  "Находим, где ИИ действительно полезен бизнесу, и превращаем идею в работающий продукт. Внедрение LLM, RAG-систем и компьютерного зрения с фокусом на измеримый эффект.";

export const DEFAULT_OG_IMAGE = {
  url: "/og-image.png",
  width: 1200,
  height: 630,
  alt: "Kernell — ИИ и ML-решения для задач бизнеса",
};

export const INDEX_ROBOTS: NonNullable<Metadata["robots"]> = {
  index: true,
  follow: true,
  googleBot: {
    index: true,
    follow: true,
    "max-image-preview": "large",
    "max-snippet": -1,
    "max-video-preview": -1,
  },
};

export const NOINDEX_ROBOTS: NonNullable<Metadata["robots"]> = {
  index: false,
  follow: false,
};

export function homeJsonLd() {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${SITE_URL}/#organization`,
        name: SITE_NAME,
        legalName: LEGAL.name,
        taxID: LEGAL.inn,
        url: `${SITE_URL}/`,
        email: EMAIL,
        sameAs: [TELEGRAM_URL, CLOUD_URL],
        areaServed: "RU",
        contactPoint: {
          "@type": "ContactPoint",
          email: EMAIL,
          contactType: "sales",
          availableLanguage: "Russian",
        },
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        name: SITE_NAME,
        url: `${SITE_URL}/`,
        inLanguage: "ru-RU",
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
      {
        "@type": "WebPage",
        "@id": `${SITE_URL}/#webpage`,
        url: `${SITE_URL}/`,
        name: SITE_TITLE,
        description: SITE_DESCRIPTION,
        inLanguage: "ru-RU",
        isPartOf: { "@id": `${SITE_URL}/#website` },
        about: { "@id": `${SITE_URL}/#service` },
      },
      {
        "@type": "Service",
        "@id": `${SITE_URL}/#service`,
        name: "Разработка и внедрение AI и ML-решений для бизнеса",
        serviceType: "AI-аудит, PoC, RAG-системы, локальные LLM, компьютерное зрение",
        provider: { "@id": `${SITE_URL}/#organization` },
        areaServed: "RU",
        url: `${SITE_URL}/`,
      },
      {
        "@type": "ItemList",
        "@id": `${SITE_URL}/#cases`,
        name: "Кейсы внедрения AI и ML",
        itemListElement: cases.map((item, index) => ({
          "@type": "ListItem",
          position: index + 1,
          name: item.title,
          description: item.text,
        })),
      },
    ],
  };
}
