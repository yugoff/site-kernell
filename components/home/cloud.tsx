"use client";

import { useRef } from "react";
import { gsap, useGSAP, MQ } from "./gsap";
import { CLOUD_DOMAIN, CLOUD_URL } from "@/lib/contact";
import { cloudFeatures, pad } from "@/lib/site-content";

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
        gsap
          .timeline({ scrollTrigger: { trigger: el, start: "top 80%", once: true } })
          .from(el.querySelectorAll(".k3-cloud-copy > *"), {
            autoAlpha: 0,
            y: 24,
            duration: 0.65,
            stagger: 0.08,
            ease: "power3.out",
          })
          .from(
            el.querySelector(".k3-cloud-card"),
            {
              autoAlpha: 0,
              y: 28,
              duration: 0.7,
              ease: "power3.out",
            },
            0.15,
          )
          .from(
            el.querySelectorAll(".k3-cloud-list li"),
            {
              autoAlpha: 0,
              y: 16,
              duration: 0.5,
              stagger: 0.08,
              ease: "power2.out",
            },
            0.3,
          );
      });
    },
    { scope: root },
  );

  return (
    <section className="k3-cloud k3-section" id="cloud" ref={root} aria-labelledby="cloud-title">
      <div className="wrap k3-cloud-grid">
        <div className="k3-cloud-copy">
          <p className="k3-label">облако · {CLOUD_DOMAIN}</p>
          <h2 className="k3-h2" id="cloud-title">
            Домены и VPS. <em>В одном кабинете.</em>
          </h2>
          <p className="k3-cloud-lead">
            Помимо заказной AI-разработки мы развиваем собственную облачную платформу — чтобы запускать сайты, ботов и сервисы без лишних вкладок.
          </p>
          <div className="k3-cloud-actions">
            <a className="k3-btn" href={CLOUD_URL} target="_blank" rel="noopener noreferrer">
              перейти в {CLOUD_DOMAIN}
              <ExternalArrow />
            </a>
          </div>
        </div>

        <div className="k3-cloud-card">
          <div className="k3-cloud-head">
            <span className="k3-cloud-brand">
              kernell<sup>TM</sup>
              <span>cloud</span>
            </span>
            <a className="k3-cloud-host" href={CLOUD_URL} target="_blank" rel="noopener noreferrer">
              <i aria-hidden="true" />
              {CLOUD_DOMAIN}
            </a>
          </div>
          <ol className="k3-cloud-list">
            {cloudFeatures.map((item, i) => (
              <li key={item.title}>
                <span className="n">{pad(i + 1)}</span>
                <div>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

