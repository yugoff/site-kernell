import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { currentUser } from "@cloud/lib/auth";
import { authDestination } from "@cloud/lib/navigation";
import { NOINDEX_ROBOTS } from "@cloud/lib/seo";
import { AuthForm } from "@cloud/components/auth-form";
export const metadata: Metadata = {
  title: "Регистрация",
  description: "Создание аккаунта в личном кабинете Kernell Cloud.",
  robots: NOINDEX_ROBOTS,
};
export default async function Register({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = authDestination(await searchParams);
  if (await currentUser()) redirect(next);
  return <AuthForm register next={next} />;
}
