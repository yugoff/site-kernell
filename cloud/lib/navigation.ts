import { plans } from "./catalog";

const ALLOWED_DASHBOARD_PATH =
  /^\/dashboard(?:\/(?:servers|domains|infra|orders|billing|settings|support))?$/;
const SAFE_DOMAIN_OR_CREATE = /^[\p{L}\p{N}][\p{L}\p{N}.-]{0,120}$/u;
const SAFE_LOCATION = /^[\p{L}\p{N}\s_-]{2,32}$/u;

function cleanLocation(raw: string | string[] | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return SAFE_LOCATION.test(trimmed) ? trimmed : null;
}

export function authDestination(
  query: Record<string, string | string[] | undefined>,
) {
  if (
    typeof query.plan === "string" &&
    plans.some((plan) => plan.id === query.plan)
  ) {
    const loc = cleanLocation(query.location);
    return `/dashboard/servers?create=${encodeURIComponent(query.plan)}${
      loc ? `&location=${encodeURIComponent(loc)}` : ""
    }`;
  }

  if (
    typeof query.next === "string" &&
    query.next.startsWith("/") &&
    !query.next.startsWith("//") &&
    !query.next.includes("\\")
  ) {
    try {
      const parsed = new URL(query.next, "https://cloud.local");
      if (
        parsed.origin === "https://cloud.local" &&
        ALLOWED_DASHBOARD_PATH.test(parsed.pathname)
      ) {
        const params = new URLSearchParams();
        const create = parsed.searchParams.get("create")?.trim();
        if (
          create &&
          (plans.some((plan) => plan.id === create) ||
            /^\d{1,10}$/.test(create) ||
            SAFE_DOMAIN_OR_CREATE.test(create))
        ) {
          params.set("create", create);
        }
        const loc = cleanLocation(
          parsed.searchParams.get("location") ?? undefined,
        );
        if (loc) params.set("location", loc);
        const search = params.toString();
        return `${parsed.pathname}${search ? `?${search}` : ""}`;
      }
    } catch {
      return "/dashboard";
    }
  }
  return "/dashboard";
}
