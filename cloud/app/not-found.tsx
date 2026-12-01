import type { Metadata } from "next";
import Link from "next/link";
import { Header, Footer } from "@cloud/components/ui";
import { NOINDEX_ROBOTS } from "@cloud/lib/seo";

export const metadata: Metadata = {
  title: "Страница не найдена",
  description: "Запрошенная страница не найдена на сайте Kernell Cloud.",
  robots: NOINDEX_ROBOTS,
};

export default function NotFound() {
  return (
    <>
      <Header />
      <main id="main" className="wrap not-found">
        <p className="eyebrow">404 · страница не найдена</p>
        <h1>
          Кажется, здесь
          <br />
          ещё <em>нет проекта.</em>
        </h1>
        <p>Вернёмся туда, где всё начинается.</p>
        <div className="hero-actions">
          <Link href="/" className="button button-accent">
            На главную
          </Link>
          <Link href="/vps" className="button button-outline">
            VPS-серверы
          </Link>
          <Link href="/domains" className="button button-outline">
            Домены
          </Link>
        </div>
      </main>
      <Footer />
    </>
  );
}
