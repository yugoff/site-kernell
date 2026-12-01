import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";

export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
      },
      {
        userAgent: "Yandex",
        allow: "/",
        other: {
          "Clean-param":
            "utm_source&utm_medium&utm_campaign&utm_content&utm_term&yclid&gclid&fbclid&from /",
        },
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
