import type { Metadata } from "next";
import Link from "next/link";
import { HomeShell } from "@/components/home/shell";
import { CLOUD_URL } from "@/lib/contact";
import { NOINDEX_ROBOTS } from "@/lib/seo";

export const metadata: Metadata = {
  title: "Страница не найдена — Kernell",
  description: "Запрошенная страница не найдена на сайте Kernell.",
  robots: NOINDEX_ROBOTS,
};

export default function NotFound() {
  return (
    <HomeShell>
      <main id="main" className="k3-not-found">
        <div className="wrap">
          <p className="k3-eyebrow">
            <i aria-hidden="true" />
            404 · страница не найдена
          </p>
          <h1 className="k3-h2">
            Такой страницы <em>нет.</em>
          </h1>
          <p className="k3-sub">
            Возможно, адрес устарел или в ссылке есть опечатка. Вернитесь на главную или перейдите в облако.
          </p>
          <div className="k3-actions">
            <Link className="k3-btn" href="/">
              на главную
            </Link>
            <a className="k3-btn is-ghost" href={CLOUD_URL} target="_blank" rel="noopener noreferrer">
              cloud.kernell.ru ↗
            </a>
          </div>
        </div>
      </main>
    </HomeShell>
  );
}
