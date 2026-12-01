import type { Metadata } from "next";
import { Header, Footer } from "@cloud/components/ui";
import { DomainSearch } from "@cloud/components/catalog";
import { Breadcrumbs } from "@cloud/components/breadcrumbs";
import { JsonLd } from "@cloud/components/json-ld";
import { currentUser } from "@cloud/lib/auth";
import { money } from "@cloud/lib/catalog";
import { getDomainZonesCatalog } from "@cloud/lib/catalog-service";
import {
  SITE_URL,
  breadcrumbSchema,
  faqSchema,
  pageMetadata,
} from "@cloud/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Регистрация доменов .ru, .рф, .com и управление DNS",
  description:
    "Проверка доступности и регистрация доменных имён в зонах .ru, .рф, .com, .net и других. Прозрачная стоимость регистрации и продления, редактор DNS-записей.",
  path: "/domains",
});

const domainsFaq = [
  {
    question: "На кого будет зарегистрирован домен?",
    answer:
      "На данные покупателя, указанные при оформлении. Kernell будет предоставлять интерфейс регистрации и управления.",
  },
  {
    question: "Можно ли управлять DNS и NS в кабинете?",
    answer:
      "Да. В разделе «Домены» личного кабинета доступны смена NS-серверов, редактор DNS-записей (A, AAAA, TXT, CNAME, MX, SRV) и управление автопродлением.",
  },
] as const;

export default async function DomainsPage() {
  const [user, catalog] = await Promise.all([
    currentUser(),
    getDomainZonesCatalog(),
  ]);
  const displayedZones = catalog.zones.slice(0, 12);

  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      breadcrumbSchema([
        { name: "Главная", path: "/" },
        { name: "Домены", path: "/domains" },
      ]),
      {
        "@type": "Service",
        "@id": `${SITE_URL}/domains#service`,
        name: "Регистрация доменных имён и управление DNS",
        serviceType: "Регистрация доменов",
        provider: { "@id": "https://kernell.ru/#organization" },
        areaServed: "RU",
        url: `${SITE_URL}/domains`,
        hasOfferCatalog: {
          "@type": "OfferCatalog",
          name: "Доменные зоны",
          itemListElement: displayedZones.map((zone) => ({
            "@type": "Offer",
            name: `Регистрация домена .${zone.zone}`,
            price: zone.registration,
            priceCurrency: "RUB",
            url: `${SITE_URL}/domains`,
          })),
        },
      },
      faqSchema(domainsFaq),
    ],
  };

  return (
    <>
      <JsonLd data={structuredData} />
      <Header signedIn={Boolean(user)} />
      <main id="main" className="wrap catalog-page">
        <Breadcrumbs
          items={[{ label: "Главная", href: "/" }, { label: "Домены" }]}
        />
        <div className="page-intro">
          <p className="eyebrow eyebrow-hero">kernell cloud · домены</p>
          <h1>
            Хорошие идеи
            <br />
            заслуживают <em>имени.</em>
          </h1>
          <p>
            Подберите адрес для своего проекта.
            <br />
            Регистрация, продление и настройки — в одном месте.
          </p>
        </div>
        <DomainSearch featuredZones={catalog.zones.slice(0, 4)} />
        <section className="domain-prices" aria-labelledby="domain-prices-title">
          <div className="section-heading">
            <h2 id="domain-prices-title">
              Цена сегодня.
              <br />
              <em>И через год.</em>
            </h2>
            <p>
              Показываем регистрацию и продление рядом,
              <br />
              чтобы было проще планировать расходы.
            </p>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Доменная зона</th>
                  <th>Регистрация / год</th>
                  <th>Продление / год</th>
                </tr>
              </thead>
              <tbody>
                {displayedZones.map((zone) => (
                  <tr key={zone.zone}>
                    <td>
                      <strong className="zone-name">.{zone.zone}</strong>
                    </td>
                    <td>{money(zone.registration)}</td>
                    <td>{money(zone.renewal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="pricing-note">
            {catalog.source === "fallback"
              ? "Предварительные розничные цены. Чтобы проверить другую зону, введите домен целиком."
              : `Розничные цены с учётом синхронизации каталога (${catalog.allPublishedCount} зон). Чтобы проверить любую зону, введите домен целиком.`}
          </p>
        </section>
        <section className="faq-section" aria-labelledby="domains-faq-title">
          <h2 id="domains-faq-title" className="sr-only">
            Частые вопросы о доменах
          </h2>
          {domainsFaq.map((item) => (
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
