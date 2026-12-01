"use client";

import { useRef } from "react";
import { gsap, useGSAP, MQ } from "./gsap";
import { CLOUD_DOMAIN, CLOUD_URL } from "@/lib/contact";
import { cloudPreview, cloudSummary } from "@/lib/site-content";

function ExternalArrow() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 17 17 7M9 7h8v8" />
    </svg>
  );
}

/** Компактный блок о платформе Kernell Cloud (домены, VPS, личный кабинет). */
export function Cloud() {
  const root = useRef<HTMLElement>(null);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();

      mm.add(MQ.motion, () => {
        const el = root.current!;
        gsap.from(el.querySelectorAll(".k3-cloud-copy > *"), {
          autoAlpha: 0,
          y: 24,
          duration: 0.65,
          stagger: 0.08,
          ease: "power3.out",
          scrollTrigger: { trigger: el, start: "top 80%", once: true },
        });
      });

      mm.add(MQ.desktop, () => {
        const el = root.current!;
        gsap
          .timeline({ scrollTrigger: { trigger: el, start: "top 80%", once: true } })
          .from(el.querySelector(".k3-cloud-card"), { autoAlpha: 0, y: 28, duration: 0.7, ease: "power3.out" }, 0.12)
          .from(
            el.querySelectorAll(".k3-cloud-tile, .k3-cloud-row"),
            { autoAlpha: 0, y: 14, duration: 0.45, stagger: 0.07, ease: "power2.out" },
            0.28,
          );
      });
    },
    { scope: root },
  );

  return (
    <section className="k3-cloud k3-section" id="cloud" ref={root} aria-labelledby="cloud-title">
      <div className="wrap k3-cloud-grid">
        <div className="k3-cloud-copy">
          <p className="k3-label">облако</p>
          <h2 className="k3-h2" id="cloud-title">
            Домены и VPS. <em>В одном кабинете.</em>
          </h2>
          <p className="k3-cloud-lead">
            Помимо AI-решений под ключ мы развиваем облачную платформу — для быстрого запуска сайтов, ботов и сервисов без лишних вкладок.
          </p>
          <p className="k3-cloud-tags">
            <span className="k3-cloud-tags-label">внутри:</span>
            {cloudSummary.map((name) => (
              <span key={name} className="k3-cloud-tag">
                {name}
              </span>
            ))}
          </p>
          <div className="k3-cloud-actions">
            <a className="k3-btn" href={CLOUD_URL} target="_blank" rel="noopener noreferrer">
              открыть {CLOUD_DOMAIN}
              <ExternalArrow />
            </a>
          </div>
        </div>

        <div className="k3-cloud-card" aria-hidden="true">
          <div className="k3-cloud-head">
            <span className="k3-cloud-brand">
              kernell<sup>TM</sup>
              <span>cloud</span>
            </span>
            <span className="k3-cloud-status">
              <i />
              кабинет
            </span>
          </div>

          <div className="k3-cloud-modules">
            {cloudPreview.modules.map((mod) => (
              <div className="k3-cloud-tile" key={mod.title}>
                <span className="k3-cloud-tile-label">{mod.label}</span>
                <strong>{mod.title}</strong>
                <span>{mod.meta}</span>
              </div>
            ))}
          </div>

          <div className="k3-cloud-rows">
            {cloudPreview.items.map((item) => (
              <div className="k3-cloud-row" key={item.name}>
                <i />
                <b>{item.name}</b>
                <span>{item.meta}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
