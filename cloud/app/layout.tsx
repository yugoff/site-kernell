import type { Metadata, Viewport } from "next";
import { DEFAULT_OG_IMAGE, INDEX_ROBOTS, SITE_NAME, SITE_URL } from "@cloud/lib/seo";
import "./fonts.css";
import "./globals.css";
import "./chrome.css";

const defaultTitle = `${SITE_NAME} — домены и VPS-серверы для ваших проектов`;
const defaultDescription =
  "Виртуальные серверы VPS на Linux с NVMe-дисками и регистрация доменов в одном личном кабинете Kernell Cloud.";

const googleVerification = process.env.GOOGLE_SITE_VERIFICATION?.trim();
const yandexVerification = process.env.YANDEX_VERIFICATION?.trim();

export const viewport: Viewport = {
  themeColor: "#f7f3ee",
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  title: {
    default: defaultTitle,
    template: `%s — ${SITE_NAME}`,
  },
  description: defaultDescription,
  robots: INDEX_ROBOTS,
  openGraph: {
    type: "website",
    locale: "ru_RU",
    siteName: SITE_NAME,
    title: defaultTitle,
    description: defaultDescription,
    url: "/",
    images: [DEFAULT_OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: defaultTitle,
    description: defaultDescription,
    images: [DEFAULT_OG_IMAGE.url],
  },
  ...(googleVerification || yandexVerification
    ? {
        verification: {
          ...(googleVerification ? { google: googleVerification } : {}),
          ...(yandexVerification ? { yandex: yandexVerification } : {}),
        },
      }
    : {}),
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru" data-scroll-behavior="smooth">
      <body>
        <a href="#main" className="skip-link">
          К содержимому
        </a>
        {children}
      </body>
    </html>
  );
}
