import "server-only";
import { ApiError } from "./auth";
import { db } from "./database";
import { cloudSetting } from "./settings";

export function salesEnabled() {
  return cloudSetting("CLOUD_SALES_ENABLED") === "true";
}

export function newPurchasesEnabled() {
  return (
    salesEnabled() && cloudSetting("CLOUD_NEW_PURCHASES_ENABLED") !== "false"
  );
}

export function firstReleaseOnly() {
  return cloudSetting("CLOUD_FIRST_RELEASE_ONLY") === "true";
}

export function isOrderKindEnabledForRelease(kind: string) {
  if (!firstReleaseOnly()) return true;
  return kind === "vps" || kind === "domain";
}

export function pilotAllowedEmails() {
  const raw = cloudSetting("CLOUD_PILOT_ALLOWED_EMAILS")?.trim();
  if (!raw) return new Set<string>();
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isPilotRestricted() {
  return pilotAllowedEmails().size > 0;
}

export function isPilotAllowedUser(email: string | null | undefined) {
  const allowlist = pilotAllowedEmails();
  if (!allowlist.size) return true;
  return Boolean(email && allowlist.has(email.trim().toLowerCase()));
}

export function assertPilotUserAccess(email: string | null | undefined) {
  if (!isPilotAllowedUser(email)) {
    throw new ApiError(
      403,
      "Сейчас проходит закрытый пилот. Этот аккаунт пока не включён в список доступа.",
    );
  }
}

export function pilotSpendCapKopecks(): number | null {
  const raw = Number(cloudSetting("CLOUD_PILOT_SPEND_CAP_RUB")?.trim());
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.round(raw * 100);
}

export async function assertPilotSpendAvailable(additionalCostRub: number) {
  const capKopecks = pilotSpendCapKopecks();
  if (capKopecks === null) return;
  const additionalCostKopecks = Math.max(
    0,
    Math.round((additionalCostRub || 0) * 100),
  );
  const row = await db()
    .prepare(
      `SELECT COALESCE(SUM(COALESCE(cost_amount, amount) * 100), 0) AS total_kopecks
       FROM orders
       WHERE status IN ('paid', 'provisioning', 'active', 'needs_review')`,
    )
    .get();
  const committedKopecks = Number(row?.total_kopecks ?? 0);
  if (committedKopecks + additionalCostKopecks > capKopecks) {
    throw new ApiError(
      503,
      "Достигнут лимит расходов пилота. Новые покупки временно приостановлены.",
    );
  }
}
