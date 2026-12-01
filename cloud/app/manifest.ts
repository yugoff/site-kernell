import type { MetadataRoute } from "next";
import { SITE_NAME } from "@cloud/lib/seo";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: SITE_NAME,
    short_name: SITE_NAME,
    description: "Домены и виртуальные серверы VPS на Linux с NVMe-дисками в одном кабинете.",
    start_url: "/",
    display: "standalone",
    background_color: "#f7f3ee",
    theme_color: "#f7f3ee",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
      {
        src: "/favicon.ico",
        sizes: "16x16",
        type: "image/x-icon",
      },
    ],
  };
}

