import type { Metadata } from "next";
import { Cpu, HardDrive, Terminal } from "lucide-react";
import { Header, Footer } from "@cloud/components/ui";
import { VpsCatalog, type PublicVpsPlan } from "@cloud/components/catalog";
import { Breadcrumbs } from "@cloud/components/breadcrumbs";
import { JsonLd } from "@cloud/components/json-ld";
import { currentUser } from "@cloud/lib/auth";
import { plans as fallbackPlans } from "@cloud/lib/catalog";
import {
  TIMEWEB_LOCATION_LABELS,
  getVpsCatalogData,
} from "@cloud/lib/catalog-service";
import {
  SITE_URL,
  breadcrumbSchema,
  faqSchema,
  pageMetadata,
} from "@cloud/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "VPS-серверы на Linux с NVMe",
  description:
    "Аренда виртуальных серверов VPS на Ubuntu, Debian и AlmaLinux с NVMe-дисками в Москве и Санкт-Петербурге. Фиксированные конфигурации и доступ по SSH.",
  path: "/vps",
});

const vpsFaq = [
  {
    question: "Как быстро создаётся сервер после оплаты?",
    answer:
      "После пополнения баланса и оплаты заказа в личном кабинете сервер автоматически ставится на установку ОС и обычно готов через 1–2 минуты. Доступ по SSH и root-пароль сразу появляются в карточке сервера.",
  },
  {
    question: "Что входит в стоимость?",
    answer:
      "Выделенные vCPU, RAM, NVMe-диск, публичный IPv4-адрес, базовая пропускная способность и круглосуточное управление питанием, бэкапами и переустановкой ОС.",
  },
] as const;

export default async function VpsPage() {
  const [user, catalog] = await Promise.all([
    currentUser(),
    getVpsCatalogData(),
  ]);
  const live = catalog.source !== "fallback";
  const featuredPlans: PublicVpsPlan[] | undefined = live
    ? catalog.presets.slice(0, 4).map((p, index) => ({
        id: String(p.id),
        name: p.description_short || `VPS ${p.cpu} vCPU`,
        description:
          p.description || "NVMe-диск, публичный IPv4 и управление из кабинета",
        price: p.retailPrice,
        cpu: p.cpu,
        ram: Math.max(1, Math.round(p.ram / 1024)),
        disk: Math.max(1, Math.round(p.disk / 1024)),
        ...(index === 1 ? { popular: true } : {}),
      }))
    : undefined;
  const availableLocations = live
    ? catalog.locations.map((l) => ({
        id: l.location,
        label: TIMEWEB_LOCATION_LABELS[l.location] || l.location,
      }))
    : undefined;
  const displayedPlans: PublicVpsPlan[] = featuredPlans?.length
    ? featuredPlans
    : fallbackPlans.map((item) => ({ ...item }));

  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      breadcrumbSchema([
        { name: "Главная", path: "/" },
        { name: "VPS-серверы", path: "/vps" },
      ]),
      {
        "@type": "Service",
        "@id": `${SITE_URL}/vps#service`,
        name: "Виртуальные серверы VPS на Linux",
        serviceType: "Виртуальный хостинг (VPS)",
        provider: { "@id": "https://kernell.ru/#organization" },
        areaServed: "RU",
        url: `${SITE_URL}/vps`,
        hasOfferCatalog: {
          "@type": "OfferCatalog",
          name: "Конфигурации VPS-серверов",
          itemListElement: displayedPlans.map((plan) => ({
            "@type": "Offer",
            name: `${plan.name} (${plan.cpu} vCPU, ${plan.ram} ГБ RAM, ${plan.disk} ГБ NVMe)`,
            description: plan.description,
            price: plan.price,
            priceCurrency: "RUB",
            url: `${SITE_URL}/vps`,
          })),
        },
      },
      faqSchema(vpsFaq),
    ],
  };

  return (
    <>
      <JsonLd data={structuredData} />
      <Header signedIn={Boolean(user)} />
      <main id="main" className="wrap catalog-page">
        <Breadcrumbs
          items={[{ label: "Главная", href: "/" }, { label: "VPS-серверы" }]}
        />
        <div className="page-intro">
          <p className="eyebrow eyebrow-hero">kernell cloud · VPS-серверы</p>
          <h1>
            Сервер под
            <br />
            <em>вашу задачу.</em>
          </h1>
          <p>
            Для сайтов, ботов и приложений.
            <br />
            Выберите ресурсы — остальное соберём в одном кабинете.
          </p>
        </div>
        <section aria-labelledby="vps-plans-title">
          <h2 id="vps-plans-title" className="sr-only">
            Конфигурации и тарифы VPS-серверов
          </h2>
          <VpsCatalog
            availableLocations={availableLocations}
            featuredPlans={featuredPlans}
            liveCatalog={live}
          />
        </section>
        <section aria-labelledby="vps-features-title">
          <h2 id="vps-features-title" className="sr-only">
            Возможности виртуальных серверов
          </h2>
          <div className="product-details">
            <article>
              <Cpu />
              <h3>Понятные конфигурации</h3>
              <p>
                Процессор, память и диск указаны отдельно. Выбирайте то, что
                нужно вашему приложению.
              </p>
            </article>
            <article>
              <HardDrive />
              <h3>Быстрые NVMe-диски</h3>
              <p>
                Конфигурации для баз данных, рабочих проектов и ваших
                экспериментов.
              </p>
            </article>
            <article>
              <Terminal />
              <h3>Привычный Linux</h3>
              <p>
                Ubuntu, Debian или AlmaLinux. Доступ по SSH и управление
                сервером из кабинета.
              </p>
            </article>
          </div>
        </section>
        <section className="faq-section" aria-labelledby="vps-faq-title">
          <h2 id="vps-faq-title" className="sr-only">
            Частые вопросы о VPS-серверах
          </h2>
          {vpsFaq.map((item) => (
            <details className="faq-item" key={item.question}>
              <summary>{item.question}</summary>
              <p>{item.answer}</p>
            </details>
          ))}
        </section>
      </main>
      <Footer />
    </>
  );
}
