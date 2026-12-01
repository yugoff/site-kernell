import type { Metadata } from "next";
import { Cases } from "@/components/home/cases";
import { Chrome } from "@/components/home/chrome";
import { Cloud } from "@/components/home/cloud";
import { DocCheck } from "@/components/home/doc-check";
import { Hero } from "@/components/home/hero";
import { Outro } from "@/components/home/outro";
import { Proof } from "@/components/home/proof";
import { RagChat } from "@/components/home/rag-chat";
import { Route } from "@/components/home/route";
import { JsonLd } from "@/components/json-ld";
import { homeJsonLd } from "@/lib/seo";

export const metadata: Metadata = {
  alternates: {
    canonical: "/",
  },
};

export default function HomePage() {
  return (
    <>
      <JsonLd data={homeJsonLd()} />
      <a className="skip-link" href="#main">
        к содержимому
      </a>
      <Chrome />
      <main id="main">
        <Hero />
        <Proof />
        <Route />
        <Cases />
        <DocCheck />
        <RagChat />
        <Cloud />
        <Outro />
      </main>
    </>
  );
}
