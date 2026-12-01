import type { Metadata } from "next";
import { NOINDEX_ROBOTS } from "@cloud/lib/seo";
import { VerifyEmailCard } from "@cloud/components/verify-email-card";

export const metadata: Metadata = {
  title: "Подтверждение email",
  robots: NOINDEX_ROBOTS,
};

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : undefined;
  return <VerifyEmailCard token={token} />;
}

