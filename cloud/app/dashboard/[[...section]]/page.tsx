import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireUser } from "@cloud/lib/auth";
import { accountFor } from "@cloud/lib/database";
import { sections, type Section } from "@cloud/lib/catalog";
import { NOINDEX_ROBOTS } from "@cloud/lib/seo";
import { Dashboard } from "@cloud/components/dashboard";

export const metadata: Metadata = {
  title: "Личный кабинет",
  robots: NOINDEX_ROBOTS,
};

export default async function DashboardPage({
  params,
  searchParams,
}: {
  params: Promise<{ section?: string[] }>;
  searchParams: Promise<{ create?: string; location?: string; payment?: string }>;
}) {
  const user = await requireUser();
  const segments = (await params).section || [];
  const section = segments[0] || "overview";
  if (segments.length > 1 || !sections.includes(section as Section)) notFound();
  const query = await searchParams;
  return (
    <Dashboard
      key={section}
      initial={await accountFor(user)}
      section={section as Section}
      initialCreate={query.create}
      initialLocation={query.location}
      initialPaymentId={query.payment}
    />
  );
}
