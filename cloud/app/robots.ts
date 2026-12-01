import type { MetadataRoute } from "next";
import { SITE_URL } from "@cloud/lib/seo";

export default function robots(): MetadataRoute.Robots {
  const disallow = ["/api/", "/dashboard"];
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow,
      },
      {
        userAgent: "Yandex",
        allow: "/",
        disallow,
        other: {
          "Clean-param":
            "utm_source&utm_medium&utm_campaign&utm_content&utm_term&yclid&gclid&fbclid&from /",
        },
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}

