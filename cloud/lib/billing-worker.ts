import "server-only";
import { randomUUID } from "node:crypto";
import { ApiError } from "./auth";
import { getDomainZonesCatalog, getVpsCatalogData } from "./catalog-service";
import {
  db,
  ledgerBalanceQuery,
  ledgerBalanceRub,
  activityStatement,
  auditStatement,
  batch,
  logAudit,
} from "./database";
import { acquireLease } from "./leases";
import {
  sendLowBalanceRenewalEmail,
  sendPriceIncreaseApprovalEmail,
  sendRenewalReminderEmail,
  sendServiceSuspendedEmail,
} from "./mailer";
import { salesEnabled } from "./sales";
import {
  TimewebApiError,
  createDomainRequest,
  deleteBalancer,
  deleteCdnResource,
  deleteDatabaseCluster,
  deleteFloatingIp,
  deleteK8sCluster,
  deleteNetworkDrive,
  deleteRouter,
  deleteStorageBucket,
  deleteTimewebServer,
  fetchAccountFinances,
  fetchAccountStatus,
  fetchDomainInfo,
  patchDomainSettings,
  payDomainRequest,
  runDatabaseAction,
  runTimewebServerAction,
  suspendCdnResource,
  timewebToken,
} from "./timeweb";

const DAY_MS = 86_400_000;
const GRACE_PERIOD_MS = 7 * DAY_MS;
const NOTICE_7D_MS = 7 * DAY_MS;

type SubscriptionJoinRow = {
  id: string;
  user_id: string;
  service_id: string | null;
  order_id: string;
  kind: string;
  title: string;
  period: string;
  cost_kopecks: number;
  retail_kopecks: number;
  approved_retail_kopecks: number | null;
  pending_retail_kopecks: number | null;
  status: string;
  next_charge_at: number;
  grace_until: number | null;
  auto_renew: number;
  notice_7d_sent_for: number | null;
  notice_24h_sent_for: number | null;
  price_notice_for: number | null;
  low_balance_notified_for: number | null;
  suspended_notified_for: number | null;
  email: string;
  user_name: string;
  tw_resource_id: string | null;
  service_metadata_json: string | null;
  order_provider_payload: string | null;
};

type PricingCache = {
  vps?: Awaited<ReturnType<typeof getVpsCatalogData>>;
  domains?: Awaited<ReturnType<typeof getDomainZonesCatalog>>;
};

function parseJsonObject(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function periodDays(period: string): number {
  const years = Number(/^P(\d+)Y$/.exec(period)?.[1]);
  return years > 0 ? 365 * years : 30;
}

function periodYears(period: string): number {
  const years = Number(/^P(\d+)Y$/.exec(period)?.[1]);
  return years > 0 ? years : 1;
}

async function resolveSubscriptionPricing(
  sub: Pick<
    SubscriptionJoinRow,
    | "kind"
    | "period"
    | "cost_kopecks"
    | "retail_kopecks"
    | "tw_resource_id"
    | "service_metadata_json"
    | "order_provider_payload"
  >,
  cache: PricingCache,
) {
  if (!timewebToken()) {
    return {
      costKopecks: sub.cost_kopecks,
      retailKopecks: sub.retail_kopecks,
    };
  }

  const orderMeta = parseJsonObject(sub.order_provider_payload);
  const serviceMeta = parseJsonObject(sub.service_metadata_json);

  if (sub.kind === "vps") {
    try {
      cache.vps ??= await getVpsCatalogData();
      const presetId =
        typeof orderMeta.presetId === "number"
          ? orderMeta.presetId
          : typeof serviceMeta.presetId === "number"
            ? serviceMeta.presetId
            : null;
      const planSlug =
        typeof orderMeta.plan === "string" ? orderMeta.plan : undefined;
      const matched = cache.vps.presets.find(
        (p) =>
          (presetId !== null && p.id === presetId) ||
          (planSlug && p.slug === planSlug),
      );
      if (matched && matched.retailPrice > 0) {
        return {
          costKopecks: Math.max(100, Math.round(matched.costPrice) * 100),
          retailKopecks: Math.max(100, Math.round(matched.retailPrice) * 100),
        };
      }
    } catch {
      // Keep stored price if live catalog refresh temporarily fails.
    }
    return {
      costKopecks: sub.cost_kopecks,
      retailKopecks: sub.retail_kopecks,
    };
  }

  if (sub.kind === "domain") {
    try {
      cache.domains ??= await getDomainZonesCatalog();
      const ascii = (
        sub.tw_resource_id ||
        (typeof orderMeta.ascii === "string" ? orderMeta.ascii : "") ||
        ""
      )
        .trim()
        .toLowerCase();
      if (ascii) {
        const sortedZones = [...cache.domains.zones].sort(
          (a, b) => b.asciiZone.length - a.asciiZone.length,
        );
        const zone = sortedZones.find((z) => ascii.endsWith(`.${z.asciiZone}`));
        if (zone && zone.renewal > 0) {
          const years = periodYears(sub.period);
          const isWhoisPrivacy = Boolean(
            serviceMeta.isWhoisPrivacy ?? orderMeta.isWhoisPrivacy,
          );
          const privacyPerYear =
            isWhoisPrivacy &&
            zone.whoisPrivacyAvailable &&
            zone.asciiZone !== "ru" &&
            zone.asciiZone !== "xn--p1ai"
              ? zone.whoisPrivacyPrice
              : 0;
          return {
            costKopecks: Math.max(100, Math.round(zone.costRenewal * years) * 100),
            retailKopecks: Math.max(
              100,
              Math.round((zone.renewal + privacyPerYear) * years) * 100,
            ),
          };
        }
      }
    } catch {
      // Keep stored price if domain catalog refresh temporarily fails.
    }
  }

  return {
    costKopecks: sub.cost_kopecks,
    retailKopecks: sub.retail_kopecks,
  };
}

async function prolongDomainUpstream(input: {
  fqdn: string;
  period: string;
  serviceMeta: Record<string, unknown>;
  orderMeta: Record<string, unknown>;
}) {
  const isWhoisPrivacy = Boolean(
    input.serviceMeta.isWhoisPrivacy ?? input.orderMeta.isWhoisPrivacy,
  );
  const twPersonId =
    typeof input.serviceMeta.twPersonId === "number"
      ? input.serviceMeta.twPersonId
      : typeof input.orderMeta.twPersonId === "number"
        ? input.orderMeta.twPersonId
        : undefined;
  const req = await createDomainRequest({
    action: "prolong",
    fqdn: input.fqdn,
    period: input.period || "P1Y",
    ...(twPersonId ? { person_id: twPersonId } : {}),
    is_autoprolong_enabled: false,
    is_whois_privacy_enabled: isWhoisPrivacy,
  });
  await payDomainRequest(req.id, {
    money_source: "use",
    ...(twPersonId ? { person_id: twPersonId } : {}),
  });
  const info = await fetchDomainInfo(input.fqdn).catch(() => null);
  return {
    requestId: req.id,
    renewalIso: info?.paid_till || info?.expiration || null,
  };
}

async function attemptAutoRenewalCharge(
  sub: SubscriptionJoinRow,
  pricing: { costKopecks: number; retailKopecks: number },
  now: number,
  options: { allowGrace?: boolean } = {},
): Promise<
  | { outcome: "renewed" }
  | { outcome: "insufficient_balance" }
  | { outcome: "busy" }
  | { outcome: "upstream_failed" }
> {
  const release = await acquireLease(`sub:${sub.id}`, 60_000);
  if (!release) return { outcome: "busy" };

  try {
    const sql = db();
    const days = periodDays(sub.period);
    const baseTime = Math.max(now, sub.next_charge_at);
    const nextChargeAt =
      sub.status === "suspended"
        ? baseTime + days * DAY_MS
        : sub.next_charge_at + days * DAY_MS;
    const nowIso = new Date(now).toISOString();
    const idempotencyKey = `renewal:${sub.id}:${sub.next_charge_at}`;
    const expectedStatuses = options.allowGrace ? ["active", "suspended"] : ["active"];
    const statusListSql = expectedStatuses.map((s) => `'${s}'`).join(",");

    const [debit] = await batch(
      sql
        .prepare(
          `INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at)
           SELECT ?,user_id,'debit',?,'renewal_charge','subscription',id,?,?,?
           FROM subscriptions
           WHERE id=? AND status IN (${statusListSql}) AND next_charge_at=? AND auto_renew=1
             AND (status='active' OR grace_until>?)
             AND (${ledgerBalanceQuery}) >= ?
           ON CONFLICT(user_id,idempotency_key) DO NOTHING`,
        )
        .bind(
          randomUUID(),
          pricing.retailKopecks,
          idempotencyKey,
          `Продление услуги: ${sub.title}`,
          nowIso,
          sub.id,
          sub.next_charge_at,
          now,
          sub.user_id,
          pricing.retailKopecks,
        ),
    );

    if (debit.meta.changes !== 1) {
      return { outcome: "insufficient_balance" };
    }

    const orderMeta = parseJsonObject(sub.order_provider_payload);
    const serviceMeta = parseJsonObject(sub.service_metadata_json);
    let nextServiceRenewalIso: string | null = null;

    if (sub.kind === "domain" && timewebToken() && sub.tw_resource_id) {
      try {
        const res = await prolongDomainUpstream({
          fqdn: sub.tw_resource_id,
          period: sub.period,
          serviceMeta,
          orderMeta,
        });
        nextServiceRenewalIso = res.renewalIso;
      } catch (error) {
        const refundIso = new Date().toISOString();
        await batch(
          sql
            .prepare(
              "INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,idempotency_key) DO NOTHING",
            )
            .bind(
              randomUUID(),
              sub.user_id,
              "credit",
              pricing.retailKopecks,
              "refund",
              "subscription",
              sub.id,
              `renewal-refund:${sub.id}:${sub.next_charge_at}`,
              `Возврат списания за неудавшееся продление: ${sub.title}`,
              refundIso,
            ),
          auditStatement(
            sub.user_id,
            "subscription.domain_prolong_failed",
            "subscription",
            sub.id,
            {
              fqdn: sub.tw_resource_id,
              error: error instanceof Error ? error.message : String(error),
            },
          ),
        );
        return { outcome: "upstream_failed" };
      }
    }

    if (
      sub.status === "suspended" &&
      sub.kind === "vps" &&
      timewebToken() &&
      sub.tw_resource_id
    ) {
      await runTimewebServerAction(sub.tw_resource_id, "start").catch((err) => {
        if (!(err instanceof TimewebApiError && err.statusCode === 409)) {
          // Best-effort start; audit recorded.
        }
      });
    }

    const serviceRenewalDate =
      nextServiceRenewalIso || new Date(nextChargeAt).toISOString();
    await batch(
      sql
        .prepare(
          `UPDATE subscriptions
           SET status='active',grace_until=NULL,next_charge_at=?,
               cost_kopecks=?,retail_kopecks=?,approved_retail_kopecks=?,
               pending_retail_kopecks=NULL,
               notice_7d_sent_for=NULL,notice_24h_sent_for=NULL,
               low_balance_notified_for=NULL,suspended_notified_for=NULL,
               updated_at=?
           WHERE id=?`,
        )
        .bind(
          nextChargeAt,
          pricing.costKopecks,
          pricing.retailKopecks,
          pricing.retailKopecks,
          nowIso,
          sub.id,
        ),
      ...(sub.service_id
        ? [
            sql
              .prepare(
                sub.kind === "domain"
                  ? "UPDATE services SET renewal=?,status='active' WHERE id=? AND user_id=?"
                  : sub.status === "suspended" && sub.kind === "vps"
                    ? "UPDATE services SET renewal=?,status='running' WHERE id=? AND user_id=?"
                    : "UPDATE services SET renewal=? WHERE id=? AND user_id=?",
              )
              .bind(serviceRenewalDate, sub.service_id, sub.user_id),
          ]
        : []),
      activityStatement(
        sub.user_id,
        `Автопродление: ${sub.title} (${Math.round(pricing.retailKopecks / 100)} ₽)`,
      ),
      auditStatement(sub.user_id, "subscription.renewed", "subscription", sub.id, {
        retailKopecks: pricing.retailKopecks,
        restoredFromGrace: sub.status === "suspended",
      }),
    );

    return { outcome: "renewed" };
  } finally {
    await release();
  }
}

async function notifyPriceIncreaseIfNeeded(
  sub: SubscriptionJoinRow,
  pricing: { retailKopecks: number },
  approvedKopecks: number,
  nowIso: string,
) {
  const sql = db();
  if (sub.pending_retail_kopecks !== pricing.retailKopecks) {
    await batch(
      sql
        .prepare(
          "UPDATE subscriptions SET pending_retail_kopecks=?,updated_at=? WHERE id=?",
        )
        .bind(pricing.retailKopecks, nowIso, sub.id),
      activityStatement(
        sub.user_id,
        `Изменилась стоимость продления «${sub.title}»: ${Math.round(pricing.retailKopecks / 100)} ₽ вместо ${Math.round(approvedKopecks / 100)} ₽ (ожидается подтверждение)`,
      ),
      auditStatement(
        sub.user_id,
        "subscription.price_increase_approval_required",
        "subscription",
        sub.id,
        {
          oldRetailKopecks: approvedKopecks,
          newRetailKopecks: pricing.retailKopecks,
        },
      ),
    );
  }
  if (sub.price_notice_for !== sub.next_charge_at) {
    const sent = await sendPriceIncreaseApprovalEmail({
      email: sub.email,
      name: sub.user_name,
      serviceTitle: sub.title,
      oldRub: Math.round(approvedKopecks / 100),
      newRub: Math.round(pricing.retailKopecks / 100),
      dueAtIso: new Date(sub.next_charge_at).toISOString(),
    }).catch(() => false);
    if (sent) {
      await sql
        .prepare("UPDATE subscriptions SET price_notice_for=? WHERE id=?")
        .run(sub.next_charge_at, sub.id);
    }
  }
}

/** Processes renewal notices, auto-renewals, and grace periods atomically. */
export async function runBillingTick(now = Date.now(), limit = 16) {
  const sql = db();
  const candidates = (await sql
    .prepare(
      `SELECT s.id,s.user_id,s.service_id,s.order_id,s.kind,s.title,s.period,
              s.cost_kopecks,s.retail_kopecks,s.approved_retail_kopecks,s.pending_retail_kopecks,
              s.status,s.next_charge_at,s.grace_until,s.auto_renew,
              s.notice_7d_sent_for,s.notice_24h_sent_for,s.price_notice_for,
              s.low_balance_notified_for,s.suspended_notified_for,
              u.email,u.name AS user_name,
              srv.tw_resource_id,srv.metadata_json AS service_metadata_json,
              o.provider_payload AS order_provider_payload
       FROM subscriptions s
       JOIN users u ON u.id=s.user_id
       LEFT JOIN services srv ON srv.id=s.service_id
       LEFT JOIN orders o ON o.id=s.order_id
       WHERE s.status='active' AND s.next_charge_at<=?
       ORDER BY s.next_charge_at ASC
       LIMIT ?`,
    )
    .all(now + NOTICE_7D_MS, limit)) as SubscriptionJoinRow[];

  let renewed = 0;
  let suspended = 0;
  const nowIso = new Date(now).toISOString();
  const cache: PricingCache = {};

  for (const sub of candidates) {
    const pricing = await resolveSubscriptionPricing(sub, cache);
    const approvedKopecks = sub.approved_retail_kopecks ?? sub.retail_kopecks;
    const priceIncreased = pricing.retailKopecks > approvedKopecks;

    if (priceIncreased) {
      await notifyPriceIncreaseIfNeeded(sub, pricing, approvedKopecks, nowIso);
    } else if (sub.pending_retail_kopecks !== null) {
      await sql
        .prepare(
          "UPDATE subscriptions SET pending_retail_kopecks=NULL,retail_kopecks=?,cost_kopecks=?,updated_at=? WHERE id=?",
        )
        .run(pricing.retailKopecks, pricing.costKopecks, nowIso, sub.id);
    }

    const retailRub = Math.round(pricing.retailKopecks / 100);
    const dueAtIso = new Date(sub.next_charge_at).toISOString();

    // Window 1: 7d .. >24h before expiration — send 7-day notice only.
    if (sub.next_charge_at > now + DAY_MS) {
      if (sub.notice_7d_sent_for !== sub.next_charge_at) {
        const sent = await sendRenewalReminderEmail({
          email: sub.email,
          name: sub.user_name,
          serviceTitle: sub.title,
          amountRub: retailRub,
          dueAtIso,
          daysRemaining: Math.max(
            2,
            Math.ceil((sub.next_charge_at - now) / DAY_MS),
          ),
          autoRenew: sub.auto_renew === 1,
        }).catch(() => false);
        if (sent) {
          await sql
            .prepare("UPDATE subscriptions SET notice_7d_sent_for=? WHERE id=?")
            .run(sub.next_charge_at, sub.id);
        }
      }
      continue;
    }

    // Window 2: <=24h before expiration — send 24h notice + try auto-renew.
    if (sub.next_charge_at > now) {
      if (sub.notice_24h_sent_for !== sub.next_charge_at) {
        const sent = await sendRenewalReminderEmail({
          email: sub.email,
          name: sub.user_name,
          serviceTitle: sub.title,
          amountRub: retailRub,
          dueAtIso,
          daysRemaining: 1,
          autoRenew: sub.auto_renew === 1,
        }).catch(() => false);
        if (sent) {
          await sql
            .prepare("UPDATE subscriptions SET notice_24h_sent_for=? WHERE id=?")
            .run(sub.next_charge_at, sub.id);
        }
      }

      if (priceIncreased || sub.auto_renew !== 1) {
        continue;
      }

      const res = await attemptAutoRenewalCharge(sub, pricing, now);
      if (res.outcome === "renewed") {
        renewed++;
      } else if (
        res.outcome === "insufficient_balance" &&
        sub.low_balance_notified_for !== sub.next_charge_at
      ) {
        const balanceRub = await ledgerBalanceRub(sub.user_id).catch(() => 0);
        const sent = await sendLowBalanceRenewalEmail({
          email: sub.email,
          name: sub.user_name,
          serviceTitle: sub.title,
          requiredRub: retailRub,
          balanceRub,
          dueAtIso,
        }).catch(() => false);
        await batch(
          ...(sent
            ? [
                sql
                  .prepare(
                    "UPDATE subscriptions SET low_balance_notified_for=? WHERE id=?",
                  )
                  .bind(sub.next_charge_at, sub.id),
              ]
            : []),
          auditStatement(
            sub.user_id,
            "subscription.low_balance_notice",
            "subscription",
            sub.id,
            { requiredRub: retailRub, balanceRub },
          ),
        );
      }
      continue;
    }

    // Window 3: At or past expiration (next_charge_at <= now).
    if (!priceIncreased && sub.auto_renew === 1) {
      const res = await attemptAutoRenewalCharge(sub, pricing, now);
      if (res.outcome === "renewed") {
        renewed++;
        continue;
      }
      if (res.outcome === "busy") continue;
    }

    const graceUntil = now + GRACE_PERIOD_MS;
    const [suspension] = await batch(
      sql
        .prepare(
          `UPDATE subscriptions SET status='suspended',grace_until=?,updated_at=?
           WHERE id=? AND status='active' AND next_charge_at=?`,
        )
        .bind(graceUntil, nowIso, sub.id, sub.next_charge_at),
      activityStatement(
        sub.user_id,
        priceIncreased
          ? `Услуга приостановлена — требуется подтверждение новой цены: ${sub.title}`
          : `Приостановлена услуга из-за нехватки средств: ${sub.title}`,
        true,
      ),
      auditStatement(
        sub.user_id,
        "subscription.suspended",
        "subscription",
        sub.id,
        { reason: priceIncreased ? "price_approval_pending" : "unpaid" },
        true,
      ),
      sql
        .prepare(
          "UPDATE services SET status='stopped' WHERE id=? AND user_id=? AND changes()>0",
        )
        .bind(sub.service_id, sub.user_id),
    );

    if (suspension.meta.changes === 1) {
      suspended++;
      if (sub.suspended_notified_for !== sub.next_charge_at) {
        const sent = await sendServiceSuspendedEmail({
          email: sub.email,
          name: sub.user_name,
          serviceTitle: sub.title,
          amountRub: retailRub,
          graceUntilIso: new Date(graceUntil).toISOString(),
        }).catch(() => false);
        if (sent) {
          await sql
            .prepare(
              "UPDATE subscriptions SET suspended_notified_for=? WHERE id=?",
            )
            .run(sub.next_charge_at, sub.id);
        }
      }
    }
  }

  const expiredGrace = (await sql
    .prepare(
      "SELECT id,user_id,title FROM subscriptions WHERE status='suspended' AND grace_until<=? ORDER BY grace_until LIMIT ?",
    )
    .all(now, limit)) as Array<{ id: string; user_id: string; title: string }>;

  let terminationQueued = 0;
  for (const sub of expiredGrace) {
    const [updated] = await batch(
      sql
        .prepare(
          "UPDATE subscriptions SET status='termination_pending',updated_at=? WHERE id=? AND status='suspended' AND grace_until<=?",
        )
        .bind(nowIso, sub.id, now),
      auditStatement(
        sub.user_id,
        "subscription.grace_expired",
        "subscription",
        sub.id,
        { title: sub.title },
        true,
      ),
    );
    terminationQueued += updated.meta.changes;
  }

  return { renewed, suspended, terminationQueued };
}

/**
 * Retries due or grace-suspended auto-renewals for a user right after wallet top-up.
 */
export async function retryAutoRenewalsForUser(
  userId: string,
  now = Date.now(),
) {
  if (!salesEnabled()) return { renewed: 0 };
  const sql = db();
  const rows = (await sql
    .prepare(
      `SELECT s.id,s.user_id,s.service_id,s.order_id,s.kind,s.title,s.period,
              s.cost_kopecks,s.retail_kopecks,s.approved_retail_kopecks,s.pending_retail_kopecks,
              s.status,s.next_charge_at,s.grace_until,s.auto_renew,
              s.notice_7d_sent_for,s.notice_24h_sent_for,s.price_notice_for,
              s.low_balance_notified_for,s.suspended_notified_for,
              u.email,u.name AS user_name,
              srv.tw_resource_id,srv.metadata_json AS service_metadata_json,
              o.provider_payload AS order_provider_payload
       FROM subscriptions s
       JOIN users u ON u.id=s.user_id
       LEFT JOIN services srv ON srv.id=s.service_id
       LEFT JOIN orders o ON o.id=s.order_id
       WHERE s.user_id=?
         AND s.auto_renew=1
         AND (
           (s.status='active' AND s.next_charge_at<=?)
           OR (s.status='suspended' AND s.grace_until>?)
         )
       ORDER BY s.next_charge_at ASC
       LIMIT 10`,
    )
    .all(userId, now + DAY_MS, now)) as SubscriptionJoinRow[];

  let renewed = 0;
  const cache: PricingCache = {};
  for (const sub of rows) {
    const pricing = await resolveSubscriptionPricing(sub, cache);
    const approvedKopecks = sub.approved_retail_kopecks ?? sub.retail_kopecks;
    if (pricing.retailKopecks > approvedKopecks) continue;
    const res = await attemptAutoRenewalCharge(sub, pricing, now, {
      allowGrace: true,
    });
    if (res.outcome === "renewed") renewed++;
  }
  return { renewed };
}

/** Approves a pending price increase for a subscription so auto-renew can resume. */
export async function approveSubscriptionRenewalPrice(
  userId: string,
  serviceId: string,
) {
  const sql = db();
  const row = (await sql
    .prepare(
      "SELECT id,title,retail_kopecks,pending_retail_kopecks,status FROM subscriptions WHERE user_id=? AND service_id=? AND status IN ('active','suspended') ORDER BY created_at DESC LIMIT 1",
    )
    .get(userId, serviceId)) as
    | {
        id: string;
        title: string;
        retail_kopecks: number;
        pending_retail_kopecks: number | null;
        status: string;
      }
    | undefined;
  if (!row) {
    throw new ApiError(404, "Активная подписка для услуги не найдена.");
  }

  const nextKopecks = row.pending_retail_kopecks ?? row.retail_kopecks;
  const nowIso = new Date().toISOString();
  await batch(
    sql
      .prepare(
        "UPDATE subscriptions SET retail_kopecks=?,approved_retail_kopecks=?,pending_retail_kopecks=NULL,updated_at=? WHERE id=? AND user_id=?",
      )
      .bind(nextKopecks, nextKopecks, nowIso, row.id, userId),
    activityStatement(
      userId,
      `Подтверждена новая цена продления (${Math.round(nextKopecks / 100)} ₽): ${row.title}`,
    ),
    auditStatement(
      userId,
      "subscription.price_increase_approved",
      "subscription",
      row.id,
      { approvedRetailKopecks: nextKopecks },
    ),
  );

  return {
    ok: true,
    approvedPriceRub: Math.round(nextKopecks / 100),
    message: `Новая цена продления (${Math.round(nextKopecks / 100)} ₽) подтверждена.`,
  };
}

/**
 * Manually renews an active service or restores a grace-period suspended service
 * from the user's wallet balance while locking out concurrent grace termination.
 */
export async function renewServiceSubscription(
  userId: string,
  serviceId: string,
  options: { expectedPriceRub?: number; requestKey?: string } = {},
) {
  const sql = db();
  const sub = (await sql
    .prepare(
      `SELECT s.id,s.user_id,s.service_id,s.order_id,s.kind,s.title,s.period,
              s.cost_kopecks,s.retail_kopecks,s.approved_retail_kopecks,s.pending_retail_kopecks,
              s.status,s.next_charge_at,s.grace_until,s.auto_renew,
              s.notice_7d_sent_for,s.notice_24h_sent_for,s.price_notice_for,
              s.low_balance_notified_for,s.suspended_notified_for,
              u.email,u.name AS user_name,
              srv.tw_resource_id,srv.metadata_json AS service_metadata_json,
              o.provider_payload AS order_provider_payload
       FROM subscriptions s
       JOIN users u ON u.id=s.user_id
       JOIN services srv ON srv.id=s.service_id
       LEFT JOIN orders o ON o.id=s.order_id
       WHERE s.user_id=? AND s.service_id=? AND s.status IN ('active','suspended')
       ORDER BY s.created_at DESC
       LIMIT 1`,
    )
    .get(userId, serviceId)) as SubscriptionJoinRow | undefined;

  if (!sub) {
    throw new ApiError(404, "Подписка для этой услуги не найдена или уже удалена.");
  }

  const now = Date.now();
  if (sub.status === "suspended" && (!sub.grace_until || sub.grace_until <= now)) {
    throw new ApiError(
      409,
      "Льготный период восстановления (7 дней) истёк.",
    );
  }

  const release = await acquireLease(`sub:${sub.id}`, 60_000);
  if (!release) {
    throw new ApiError(
      409,
      "Операция продления уже выполняется. Повторите через несколько секунд.",
    );
  }

  try {
    const freshStatus = (await sql
      .prepare("SELECT status,grace_until FROM subscriptions WHERE id=?")
      .get(sub.id)) as { status: string; grace_until: number | null } | undefined;
    if (
      !freshStatus ||
      (freshStatus.status !== "active" && freshStatus.status !== "suspended") ||
      (freshStatus.status === "suspended" &&
        (!freshStatus.grace_until || freshStatus.grace_until <= now))
    ) {
      throw new ApiError(
        409,
        "Срок восстановления услуги уже истёк.",
      );
    }

    const pricing = await resolveSubscriptionPricing(sub, {});
    const retailRub = Math.round(pricing.retailKopecks / 100);
    if (
      typeof options.expectedPriceRub === "number" &&
      Number.isFinite(options.expectedPriceRub) &&
      options.expectedPriceRub > 0 &&
      Math.round(options.expectedPriceRub) !== retailRub
    ) {
      throw new ApiError(
        409,
        `Цена продления обновилась (${retailRub} ₽ вместо ${Math.round(options.expectedPriceRub)} ₽). Обновите страницу.`,
      );
    }

    const key =
      options.requestKey && /^[\w:-]{8,90}$/.test(options.requestKey)
        ? `manual-renew:${sub.id}:${options.requestKey}`
        : `manual-renew:${sub.id}:${now}:${randomUUID().slice(0, 8)}`;
    const nowIso = new Date(now).toISOString();

    const [debit, , balance] = await batch(
      sql
        .prepare(
          `INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at)
           SELECT ?,user_id,'debit',?,'renewal_charge','subscription',id,?,?,?
           FROM subscriptions
           WHERE id=? AND user_id=? AND status IN ('active','suspended')
             AND (status='active' OR grace_until>?)
             AND (${ledgerBalanceQuery}) >= ?
           ON CONFLICT(user_id,idempotency_key) DO NOTHING`,
        )
        .bind(
          randomUUID(),
          pricing.retailKopecks,
          key,
          `Продление услуги: ${sub.title}`,
          nowIso,
          sub.id,
          userId,
          now,
          userId,
          pricing.retailKopecks,
        ),
      sql.prepare("SELECT status FROM subscriptions WHERE id=?").bind(sub.id),
      sql.prepare(ledgerBalanceQuery).bind(userId),
    );

    const balanceKopecks = (balance.results[0] as { balance_kopecks: number })
      .balance_kopecks;
    const balanceRub = Math.round(balanceKopecks / 100);

    if (debit.meta.changes !== 1) {
      if (balanceKopecks < pricing.retailKopecks) {
        throw new ApiError(
          402,
          `Недостаточно средств на балансе. Требуется ${retailRub} ₽, доступно ${balanceRub} ₽.`,
        );
      }
      throw new ApiError(
        409,
        "Не удалось списать средства для продления. Попробуйте ещё раз.",
      );
    }

    const days = periodDays(sub.period);
    const nextChargeAt = Math.max(now, sub.next_charge_at) + days * DAY_MS;
    const orderMeta = parseJsonObject(sub.order_provider_payload);
    const serviceMeta = parseJsonObject(sub.service_metadata_json);
    let nextServiceRenewalIso: string | null = null;

    if (sub.kind === "domain" && timewebToken() && sub.tw_resource_id) {
      try {
        const res = await prolongDomainUpstream({
          fqdn: sub.tw_resource_id,
          period: sub.period,
          serviceMeta,
          orderMeta,
        });
        nextServiceRenewalIso = res.renewalIso;
      } catch {
        const refundIso = new Date().toISOString();
        await batch(
          sql
            .prepare(
              "INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,idempotency_key) DO NOTHING",
            )
            .bind(
              randomUUID(),
              userId,
              "credit",
              pricing.retailKopecks,
              "refund",
              "subscription",
              sub.id,
              `refund:${key}`,
              `Возврат списания: не удалось продлить домен ${sub.title}`,
              refundIso,
            ),
          activityStatement(
            userId,
            `Продление домена отклонено, ${retailRub} ₽ возвращены на баланс`,
          ),
        );
        throw new ApiError(
          502,
          "Регистратор не подтвердил продление домена. Средства возвращены на ваш баланс.",
        );
      }
    }

    if (
      freshStatus.status === "suspended" &&
      sub.kind === "vps" &&
      timewebToken() &&
      sub.tw_resource_id
    ) {
      try {
        await runTimewebServerAction(sub.tw_resource_id, "start");
      } catch (err) {
        if (!(err instanceof TimewebApiError && err.statusCode === 409)) {
          // Best-effort start if VM already running or booting.
        }
      }
    }

    const renewalDate =
      nextServiceRenewalIso || new Date(nextChargeAt).toISOString();
    await batch(
      sql
        .prepare(
          `UPDATE subscriptions
           SET status='active',grace_until=NULL,next_charge_at=?,
               cost_kopecks=?,retail_kopecks=?,approved_retail_kopecks=?,
               pending_retail_kopecks=NULL,
               notice_7d_sent_for=NULL,notice_24h_sent_for=NULL,
               low_balance_notified_for=NULL,suspended_notified_for=NULL,
               updated_at=?
           WHERE id=? AND user_id=?`,
        )
        .bind(
          nextChargeAt,
          pricing.costKopecks,
          pricing.retailKopecks,
          pricing.retailKopecks,
          nowIso,
          sub.id,
          userId,
        ),
      sql
        .prepare(
          sub.kind === "domain"
            ? "UPDATE services SET renewal=?,status='active' WHERE id=? AND user_id=?"
            : sub.kind === "vps"
              ? "UPDATE services SET renewal=?,status='running' WHERE id=? AND user_id=?"
              : "UPDATE services SET renewal=?,status='active' WHERE id=? AND user_id=?",
        )
        .bind(renewalDate, serviceId, userId),
      activityStatement(
        userId,
        freshStatus.status === "suspended"
          ? `Услуга восстановлена и продлена: ${sub.title} (${retailRub} ₽)`
          : `Продлена услуга: ${sub.title} (${retailRub} ₽)`,
      ),
      auditStatement(userId, "subscription.manual_renewed", "subscription", sub.id, {
        retailKopecks: pricing.retailKopecks,
        restoredFromGrace: freshStatus.status === "suspended",
      }),
    );

    return {
      ok: true,
      restored: freshStatus.status === "suspended",
      balanceRub: await ledgerBalanceRub(userId),
      renewal: renewalDate,
      message:
        freshStatus.status === "suspended"
          ? "Оплата прошла, услуга восстановлена и продлена."
          : "Услуга успешно продлена.",
    };
  } finally {
    await release();
  }
}

/**
 * Reconciles suspended and termination-pending subscriptions with upstream
 * Timeweb resources (shuts down unpaid VPS and deletes expired ones).
 */
export async function reconcileSubscriptionsWithProvider(limit = 50) {
  if (!timewebToken()) {
    return {
      configured: false as const,
      suspendedUpstream: 0,
      terminatedUpstream: 0,
    };
  }
  const sql = db();
  const suspendedRows = (await sql
    .prepare(
      "SELECT s.id AS sub_id,s.user_id,s.title,srv.id AS service_id,srv.kind,srv.tw_resource_id FROM subscriptions s JOIN services srv ON srv.id=s.service_id WHERE s.status='suspended' AND srv.kind IN ('vps','database','cdn') AND srv.tw_resource_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.action='provider.vps_suspended' AND a.target_id=s.id) LIMIT ?",
    )
    .all(limit)) as Array<{
    sub_id: string;
    user_id: string;
    title: string;
    service_id: string;
    kind: string;
    tw_resource_id: string;
  }>;

  let suspendedUpstream = 0;
  for (const row of suspendedRows) {
    const release = await acquireLease(`sub:${row.sub_id}`, 60_000);
    if (!release) continue;
    try {
      const fresh = (await sql
        .prepare("SELECT status FROM subscriptions WHERE id=?")
        .get(row.sub_id)) as { status: string } | undefined;
      if (fresh?.status !== "suspended") continue;

      try {
        if (row.kind === "vps") {
          await runTimewebServerAction(row.tw_resource_id, "shutdown");
        } else if (row.kind === "database") {
          await runDatabaseAction(row.tw_resource_id, "shutdown");
        } else if (row.kind === "cdn") {
          await suspendCdnResource(row.tw_resource_id);
        }
      } catch (error) {
        if (!(error instanceof TimewebApiError && error.statusCode === 409)) {
          continue;
        }
      }
      await logAudit(
        row.user_id,
        "provider.vps_suspended",
        "subscription",
        row.sub_id,
        {
          serviceId: row.service_id,
          kind: row.kind,
          twResourceId: row.tw_resource_id,
        },
      );
      suspendedUpstream++;
    } finally {
      await release();
    }
  }

  const terminatingRows = (await sql
    .prepare(
      "SELECT s.id AS sub_id,s.user_id,s.title,srv.id AS service_id,srv.kind,srv.tw_resource_id FROM subscriptions s LEFT JOIN services srv ON srv.id=s.service_id WHERE s.status='termination_pending' LIMIT ?",
    )
    .all(limit)) as Array<{
    sub_id: string;
    user_id: string;
    title: string;
    service_id: string | null;
    kind: string | null;
    tw_resource_id: string | null;
  }>;

  let terminatedUpstream = 0;
  const nowIso = new Date().toISOString();
  for (const row of terminatingRows) {
    const release = await acquireLease(`sub:${row.sub_id}`, 60_000);
    if (!release) continue;
    try {
      // Re-verify inside lock so concurrent 7-day grace restore always beats deletion.
      const fresh = (await sql
        .prepare("SELECT status FROM subscriptions WHERE id=?")
        .get(row.sub_id)) as { status: string } | undefined;
      if (fresh?.status !== "termination_pending") continue;

      if (row.service_id && row.tw_resource_id) {
        try {
          if (row.kind === "vps") {
            await deleteTimewebServer(row.tw_resource_id);
          } else if (row.kind === "database") {
            await deleteDatabaseCluster(row.tw_resource_id);
          } else if (row.kind === "s3") {
            await deleteStorageBucket(row.tw_resource_id);
          } else if (row.kind === "k8s") {
            await deleteK8sCluster(row.tw_resource_id);
          } else if (row.kind === "balancer") {
            await deleteBalancer(row.tw_resource_id);
          } else if (row.kind === "router") {
            await deleteRouter(row.tw_resource_id);
          } else if (row.kind === "network_drive") {
            await deleteNetworkDrive(row.tw_resource_id);
          } else if (row.kind === "cdn") {
            await deleteCdnResource(row.tw_resource_id);
          } else if (row.kind === "floating_ip") {
            await deleteFloatingIp(row.tw_resource_id);
          } else if (row.kind === "domain") {
            await patchDomainSettings(row.tw_resource_id, {
              is_autoprolong_enabled: false,
            });
          }
        } catch (error) {
          if (!(error instanceof TimewebApiError && error.statusCode === 404)) {
            continue;
          }
        }
      }

      const [finished] = await batch(
        sql
          .prepare(
            "UPDATE subscriptions SET status='terminated',updated_at=? WHERE id=? AND status='termination_pending'",
          )
          .bind(nowIso, row.sub_id),
        activityStatement(
          row.user_id,
          `Срок льготного периода истёк: ${row.title}`,
          true,
        ),
        auditStatement(
          row.user_id,
          "subscription.terminated",
          "subscription",
          row.sub_id,
          { twResourceId: row.tw_resource_id },
          true,
        ),
        ...(row.service_id
          ? [
              sql
                .prepare(
                  row.kind === "domain"
                    ? "UPDATE services SET auto_renew=0 WHERE id=? AND user_id=? AND changes()>0"
                    : "DELETE FROM services WHERE id=? AND user_id=? AND changes()>0",
                )
                .bind(row.service_id, row.user_id),
            ]
          : []),
      );
      terminatedUpstream += finished.meta.changes;
    } finally {
      await release();
    }
  }

  return {
    configured: true as const,
    suspendedUpstream,
    terminatedUpstream,
  };
}

/**
 * Monitors the Timeweb master partner account balance and lock status,
 * storing the latest snapshot and emitting warnings when runway is low.
 */
export async function checkProviderHealth() {
  if (!timewebToken()) {
    return { configured: false as const };
  }

  const [finances, status] = await Promise.all([
    fetchAccountFinances(),
    fetchAccountStatus(),
  ]);

  const alertLevel =
    status.is_blocked || status.is_permanent_blocked
      ? "blocked"
      : finances.hours_left !== null && finances.hours_left < 24
        ? "critical"
        : finances.hours_left !== null && finances.hours_left < 72
          ? "warning"
          : "ok";

  const snapshot = {
    checkedAt: new Date().toISOString(),
    alertLevel,
    balance: finances.balance,
    currency: finances.currency,
    discountPercent: finances.discount_percent,
    hourlyFee: finances.hourly_fee,
    monthlyFee: finances.monthly_fee,
    hoursLeft: finances.hours_left,
    isBlocked: status.is_blocked,
    isPermanentBlocked: status.is_permanent_blocked,
  };

  await db()
    .prepare(
      "INSERT INTO provider_catalog_cache (category,payload_json,fetched_at,expires_at,source) VALUES ('timeweb:health',?,?,?,'timeweb') ON CONFLICT(category) DO UPDATE SET payload_json=excluded.payload_json,fetched_at=excluded.fetched_at,expires_at=excluded.expires_at,source='timeweb'",
    )
    .run(JSON.stringify(snapshot), Date.now(), Date.now() + 300_000);

  if (alertLevel !== "ok") {
    console.warn("Timeweb master balance/status alert:", snapshot);
  }

  return { configured: true as const, ...snapshot };
}
