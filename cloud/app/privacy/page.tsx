import type { Metadata } from "next";
import { Header, Footer } from "@cloud/components/ui";
import { Breadcrumbs } from "@cloud/components/breadcrumbs";
import { JsonLd } from "@cloud/components/json-ld";
import { SITE_URL, breadcrumbSchema, pageMetadata } from "@cloud/lib/seo";

export const metadata: Metadata = pageMetadata({
  title: "Политика конфиденциальности",
  description:
    "Условия обработки данных, использования файлов cookie и работы с личным кабинетом Kernell Cloud.",
  path: "/privacy",
});

export default function Privacy() {
  const structuredData = {
    "@context": "https://schema.org",
    "@graph": [
      breadcrumbSchema([
        { name: "Главная", path: "/" },
        { name: "Конфиденциальность", path: "/privacy" },
      ]),
      {
        "@type": "WebPage",
        "@id": `${SITE_URL}/privacy#webpage`,
        url: `${SITE_URL}/privacy`,
        name: "Политика конфиденциальности — Kernell Cloud",
        inLanguage: "ru-RU",
      },
    ],
  };

  return (
    <>
      <JsonLd data={structuredData} />
      <Header />
      <main id="main" className="wrap legal-page">
        <Breadcrumbs
          items={[
            { label: "Главная", href: "/" },
            { label: "Конфиденциальность" },
          ]}
        />
        <p className="eyebrow">kernell cloud · предварительный просмотр</p>
        <h1>Ваши данные.</h1>
        <p>
          Эта версия предназначена для знакомства с будущим сервисом. Не
          передавайте паспортные, платёжные или другие чувствительные данные.
        </p>
        <h2>Что сохраняется</h2>
        <p>
          При регистрации сохраняются имя, email, защищённый хеш пароля и дата
          создания аккаунта. В кабинете сохраняются черновики заказов, настройки
          профиля и история действий.
        </p>
        <h2>Для чего это нужно</h2>
        <p>
          Данные используются для входа в личный кабинет, сохранения ваших
          настроек и демонстрации работы сервиса. В этой версии данные заказов
          не передаются регистраторам, провайдерам или платёжным системам.
        </p>
        <h2>Файлы cookie</h2>
        <p>
          Кабинет использует необходимый cookie сессии. Он недоступен JavaScript
          и позволяет сохранять вход на срок до 7 дней. В демокабинете срок — до
          суток. Аналитические и рекламные cookie не используются.
        </p>
        <h2>Демокабинет</h2>
        <p>
          Примеры серверов, доменов и платежей являются демонстрационными.
          Демоаккаунты автоматически очищаются при последующих открытиях демо
          после истечения суток.
        </p>
        <h2>Удаление и вопросы</h2>
        <p>
          Для удаления зарегистрированного аккаунта или вопросов об обработке
          данных напишите на{" "}
          <a href="mailto:info@kernell.ru">info@kernell.ru</a> с email,
          указанного при регистрации. Перед открытием публичных продаж здесь
          появится полная политика с условиями хранения и обработки данных.
        </p>
      </main>
      <Footer />
    </>
  );
}
