import "server-only";
import { cloudSetting } from "./settings";
import { randomUUID } from "node:crypto";
import { ApiError } from "./auth";
import type { User } from "./catalog";
import {
  db,
  ledgerBalanceQuery,
  ledgerBalanceRub,
  logAudit,
  activityStatement,
  auditStatement,
  batch,
} from "./database";
import {
  YooKassaApiError,
  createYooKassaPayment,
  getYooKassaPayment,
  getYooKassaRefund,
  yookassaConfigured,
} from "./yookassa";
import { timewebToken } from "./timeweb";
import {
  assertPilotSpendAvailable,
  assertPilotUserAccess,
  isOrderKindEnabledForRelease,
  newPurchasesEnabled,
  salesEnabled,
} from "./sales";

const MIN_TOPUP_RUB = 100;
const MAX_TOPUP_RUB = 500_000;
const MIN_CARD_PAYMENT_KOPECKS = 100;
const DAY_MS = 86_400_000;

type LocalPaymentRow = {
  id: string;
  user_id: string;
  provider: string;
  external_id: string | null;
  amount_kopecks: number;
  purpose: string;
  order_id: string | null;
  wallet_reserved_kopecks: number;
  refunded_kopecks: number;
  refund_status: string | null;
  status: string;
  payload_json: string | null;
  request_key: string | null;
};

type LocalOrderRow = {
  id: string;
  user_id: string;
  title: string;
  amount: number;
  status: string;
  kind: string | null;
  cost_amount: number | null;
  retail_amount: number | null;
  provider_payload: string | null;
};

function publicOrigin(): string {
  return (cloudSetting("CLOUD_ORIGIN") || "https://cloud.kernell.ru").replace(
    /\/$/,
    "",
  );
}

/**
 * Creates or retrieves an idempotent YooKassa wallet top-up payment.
 */
export async function createWalletTopup(
  user: User,
  amountRub: number,
  requestKey: string,
) {
  if (user.demo) {
    throw new ApiError(400, "В демокабинете пополнение баланса недоступно.");
  }
  if (!user.emailVerified) {
    throw new ApiError(
      403,
      "Сначала подтвердите email в разделе «Настройки», чтобы пополнять баланс.",
    );
  }
  if (!salesEnabled()) throw new ApiError(503, "Приём платежей пока отключён.");
  assertPilotUserAccess(user.email);
  if (!yookassaConfigured()) {
    throw new ApiError(503, "Приём платежей через ЮKassa пока не настроен.");
  }
  if (
    !Number.isInteger(amountRub) ||
    amountRub < MIN_TOPUP_RUB ||
    amountRub > MAX_TOPUP_RUB
  ) {
    throw new ApiError(
      400,
      `Сумма пополнения должна быть от ${MIN_TOPUP_RUB} до ${MAX_TOPUP_RUB} ₽.`,
    );
  }
  if (!/^[\w-]{10,80}$/.test(requestKey)) {
    throw new ApiError(400, "Обновите страницу и повторите попытку.");
  }

  const proposedId = randomUUID();
  const nowIso = new Date().toISOString();
  const [, , paymentRows] = await batch(
    db().prepare(`INSERT INTO payments (id,user_id,provider,external_id,amount_kopecks,status,receipt_url,payload_json,created_at,updated_at,request_key,provider_request_key)
      VALUES (?,?,'yookassa',NULL,?,'pending',NULL,NULL,?,?,?,?)
      ON CONFLICT(user_id,request_key) WHERE request_key IS NOT NULL DO NOTHING`)
      .bind(proposedId, user.id, amountRub * 100, nowIso, nowIso, requestKey, proposedId),
    auditStatement(user.id, "billing.topup_initiated", "payment", proposedId, { amountRub }, true),
    db().prepare("SELECT id,external_id,amount_kopecks,status,payload_json,provider_request_key FROM payments WHERE user_id=? AND request_key=?")
      .bind(user.id, requestKey),
  );
  const payment = paymentRows.results[0] as Pick<LocalPaymentRow,
    "id" | "external_id" | "amount_kopecks" | "status" | "payload_json"> & {
      provider_request_key: string | null;
    };
  const paymentId = payment.id;
  const amountKopecks = payment.amount_kopecks;
  const chargedRub = Math.round(amountKopecks / 100);
  if (payment.external_id) {
    let confirmationUrl: string | null = null;
    try {
      const parsed = JSON.parse(payment.payload_json || "{}") as {
        confirmation?: { confirmation_url?: string };
      };
      confirmationUrl = parsed.confirmation?.confirmation_url ?? null;
    } catch {
      // Always return the authoritative local payment even if a cached link is invalid.
    }
    return {
      paymentId,
      externalId: payment.external_id,
      status: payment.status,
      amountRub: chargedRub,
      confirmationUrl,
    };
  }

  try {
    const ykPayment = await createYooKassaPayment({
      paymentId,
      amountKopecks,
      customerEmail: user.email,
      returnUrl: `${publicOrigin()}/dashboard/billing?payment=${encodeURIComponent(paymentId)}`,
      description: `Пополнение баланса Kernell Cloud (${chargedRub} ₽)`,
      idempotenceKey: payment.provider_request_key ?? requestKey,
    });

    await db()
      .prepare(
        "UPDATE payments SET external_id=?,status=?,payload_json=?,updated_at=? WHERE id=? AND external_id IS NULL",
      )
      .run(
        ykPayment.id,
        ykPayment.status === "succeeded" ? "pending" : ykPayment.status,
        JSON.stringify(ykPayment),
        new Date().toISOString(),
        paymentId,
      );

    if (ykPayment.status === "succeeded" && ykPayment.paid === true) {
      await syncYooKassaPayment(ykPayment.id);
    }

    return {
      paymentId,
      externalId: ykPayment.id,
      status: ykPayment.status,
      amountRub: chargedRub,
      confirmationUrl: ykPayment.confirmation?.confirmation_url ?? null,
    };
  } catch (error) {
    await db()
      .prepare("UPDATE payments SET status='failed',updated_at=? WHERE id=? AND external_id IS NULL")
      .run(new Date().toISOString(), paymentId);
    if (error instanceof YooKassaApiError) {
      throw new ApiError(
        error.statusCode === 503 ? 503 : 502,
        "Не удалось создать платёж в ЮKassa. Попробуйте ещё раз.",
      );
    }
    throw error;
  }
}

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

async function resolveOrderClaimPlan(
  userId: string,
  order: LocalOrderRow,
  parsedPayload: Record<string, unknown>,
) {
  const kind = order.kind || (order.title.startsWith("Домен") ? "domain" : "vps");
  const action =
    parsedPayload.action === "prolong" || parsedPayload.action === "transfer"
      ? parsedPayload.action
      : "register";
  const retailRub = order.retail_amount ?? order.amount;
  const retailKopecks = retailRub * 100;
  const costKopecks = (order.cost_amount ?? retailRub) * 100;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const years = Number(parsedPayload.years || 1);
  const period =
    kind === "domain" ? String(parsedPayload.period || "P1Y") : "P1M";
  const nextChargeAt =
    now + (kind === "domain" ? Math.max(1, years) * 365 : 30) * DAY_MS;

  let skipSubscriptionCreate = false;
  if (
    kind === "domain" &&
    action === "prolong" &&
    typeof parsedPayload.ascii === "string"
  ) {
    const existingSub = await db()
      .prepare(
        `SELECT sub.id
         FROM subscriptions sub
         JOIN services s ON s.id = sub.service_id
         WHERE sub.user_id=? AND s.kind='domain' AND s.tw_resource_id=?
           AND sub.status IN ('active','past_due','suspended')
         LIMIT 1`,
      )
      .get(userId, parsedPayload.ascii);
    skipSubscriptionCreate = Boolean(existingSub);
  }

  return {
    kind,
    action,
    retailRub,
    retailKopecks,
    costKopecks,
    now,
    nowIso,
    period,
    nextChargeAt,
    skipSubscriptionCreate,
    payloadJson:
      Object.keys(parsedPayload).length > 0
        ? JSON.stringify(parsedPayload)
        : order.provider_payload || JSON.stringify({ title: order.title }),
  };
}

/**
 * Verifies authoritative payment state directly with YooKassa API and
 * credits the user's ledger (and settles direct/split order payments) at most once.
 */
export async function syncYooKassaPayment(externalPaymentId: string) {
  if (!salesEnabled()) throw new ApiError(503, "Обработка платежей пока отключена.");
  const sql = db();
  const local = await sql
    .prepare(
      "SELECT id,user_id,provider,external_id,amount_kopecks,purpose,order_id,wallet_reserved_kopecks,refunded_kopecks,refund_status,status,payload_json,request_key FROM payments WHERE provider='yookassa' AND external_id=?",
    )
    .get(externalPaymentId) as LocalPaymentRow | undefined;

  if (!local) return { matched: false as const };
  if (local.status === "succeeded" || local.status === "canceled") {
    return {
      matched: true as const,
      paymentId: local.id,
      userId: local.user_id,
      purpose: local.purpose,
      orderId: local.order_id,
      status: local.status,
      credited: false,
      jobId: null as string | null,
    };
  }

  const authoritative = await getYooKassaPayment(externalPaymentId);
  if (authoritative.id !== externalPaymentId) {
    throw new ApiError(400, "Несоответствие идентификатора платежа.");
  }

  const expectedRubMatch =
    authoritative.amount?.currency === "RUB" &&
    Math.round(Number(authoritative.amount.value) * 100) === local.amount_kopecks;
  const metaMatch =
    !authoritative.metadata?.payment_id ||
    authoritative.metadata.payment_id === local.id;

  if (!expectedRubMatch || !metaMatch) {
    await logAudit(local.user_id, "billing.topup_mismatch", "payment", local.id, {
      externalPaymentId,
      value: authoritative.amount?.value,
    });
    throw new ApiError(400, "Параметры платежа не прошли сверку.");
  }

  const nowIso = new Date().toISOString();
  if (authoritative.status === "succeeded" && authoritative.paid === true) {
    const amountRub = Math.round(local.amount_kopecks / 100);
    const isOrderPayment = local.purpose === "order" && Boolean(local.order_id);
    const [updatePayment, entry] = await batch(
      sql
        .prepare(
          "UPDATE payments SET status='succeeded',payload_json=?,updated_at=? WHERE id=? AND status NOT IN ('succeeded','canceled')",
        )
        .bind(JSON.stringify(authoritative), nowIso, local.id),
      sql
        .prepare(
          "INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()=1 ON CONFLICT(user_id,idempotency_key) DO NOTHING",
        )
        .bind(
          randomUUID(),
          local.user_id,
          "credit",
          local.amount_kopecks,
          "topup",
          "payment",
          local.id,
          `yookassa:${authoritative.id}`,
          isOrderPayment
            ? `Оплата заказа через ЮKassa (${amountRub} ₽)`
            : `Пополнение через ЮKassa (${amountRub} ₽)`,
          nowIso,
        ),
      ...(isOrderPayment
        ? []
        : [
            activityStatement(local.user_id, `Баланс пополнен на ${amountRub} ₽`, true),
            auditStatement(
              local.user_id,
              "billing.topup_succeeded",
              "payment",
              local.id,
              {
                externalId: authoritative.id,
                amountKopecks: local.amount_kopecks,
              },
              true,
            ),
          ]),
    );

    let claimedJobId: string | null = null;
    if (isOrderPayment && local.order_id && updatePayment.meta.changes === 1) {
      const order = await sql
        .prepare(
          "SELECT id,user_id,title,amount,status,kind,cost_amount,retail_amount,provider_payload FROM orders WHERE id=? AND user_id=?",
        )
        .get(local.order_id, local.user_id) as LocalOrderRow | undefined;

      if (order && order.status === "draft") {
        const parsedPayload = parseJsonObject(order.provider_payload);
        const plan = await resolveOrderClaimPlan(local.user_id, order, parsedPayload);
        const subscriptionId = randomUUID();
        const jobId = randomUUID();

        const [claimOrder] = await batch(
          sql
            .prepare(
              "UPDATE orders SET status='paid',provider_payload=?,updated_at=? WHERE id=? AND user_id=? AND status='draft'",
            )
            .bind(plan.payloadJson, plan.nowIso, order.id, local.user_id),
          sql
            .prepare(
              "INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()=1 ON CONFLICT(user_id,idempotency_key) DO NOTHING",
            )
            .bind(
              randomUUID(),
              local.user_id,
              "debit",
              local.amount_kopecks,
              "order_charge",
              "order",
              order.id,
              `order:${order.id}:${local.id}`,
              `Оплата заказа картой: ${order.title}`,
              plan.nowIso,
            ),
          ...(plan.skipSubscriptionCreate
            ? []
            : [
                sql
                  .prepare(
                    "INSERT INTO subscriptions (id,user_id,service_id,order_id,kind,title,period,cost_kopecks,retail_kopecks,approved_retail_kopecks,status,next_charge_at,grace_until,auto_renew,created_at,updated_at) SELECT ?,?,NULL,?,?,?,?,?,?,?,'active',?,NULL,1,?,? WHERE changes()=1",
                  )
                  .bind(
                    subscriptionId,
                    local.user_id,
                    order.id,
                    plan.kind,
                    order.title,
                    plan.period,
                    plan.costKopecks,
                    plan.retailKopecks,
                    plan.retailKopecks,
                    plan.nextChargeAt,
                    plan.nowIso,
                    plan.nowIso,
                  ),
              ]),
          sql
            .prepare(
              "INSERT INTO provisioning_jobs (id,order_id,user_id,kind,payload_json,status,attempts,last_error,next_run_at,created_at,updated_at) SELECT ?,?,?,?,?,'queued',0,NULL,?,?,? WHERE changes()=1",
            )
            .bind(
              jobId,
              order.id,
              local.user_id,
              plan.kind,
              plan.payloadJson,
              plan.now,
              plan.nowIso,
              plan.nowIso,
            ),
          activityStatement(
            local.user_id,
            `Оплачен заказ: ${order.title} (${plan.retailRub} ₽)`,
            true,
          ),
          auditStatement(
            local.user_id,
            "order.paid",
            "order",
            order.id,
            {
              retailKopecks: plan.retailKopecks,
              cardKopecks: local.amount_kopecks,
              walletReservedKopecks: local.wallet_reserved_kopecks,
              subscriptionId: plan.skipSubscriptionCreate ? null : subscriptionId,
              jobId,
              kind: plan.kind,
            },
            true,
          ),
        );

        if (claimOrder.meta.changes === 1) {
          claimedJobId = jobId;
        }
      }

      if (!claimedJobId) {
        await batch(
          ...(local.wallet_reserved_kopecks > 0
            ? [
                sql
                  .prepare(
                    "INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,idempotency_key) DO NOTHING",
                  )
                  .bind(
                    randomUUID(),
                    local.user_id,
                    "credit",
                    local.wallet_reserved_kopecks,
                    "order_reserve_release",
                    "payment",
                    local.id,
                    `release:${local.id}`,
                    "Возврат резерва баланса: заказ уже не в статусе черновика",
                    nowIso,
                  ),
              ]
            : []),
          activityStatement(
            local.user_id,
            `Средства зачислены на баланс: заказ уже недоступен для оплаты (${amountRub} ₽)`,
          ),
          auditStatement(
            local.user_id,
            "billing.order_payment_kept_in_wallet",
            "payment",
            local.id,
            {
              orderId: local.order_id,
              amountKopecks: local.amount_kopecks,
              walletReleasedKopecks: local.wallet_reserved_kopecks,
            },
          ),
        );
      }
    }

    return {
      matched: true as const,
      paymentId: local.id,
      userId: local.user_id,
      purpose: local.purpose,
      orderId: local.order_id,
      status: "succeeded",
      credited: entry.meta.changes === 1,
      jobId: claimedJobId,
    };
  }

  if (authoritative.status === "canceled") {
    await batch(
      sql
        .prepare(
          "UPDATE payments SET status='canceled',payload_json=?,updated_at=? WHERE id=? AND status NOT IN ('succeeded','canceled')",
        )
        .bind(JSON.stringify(authoritative), nowIso, local.id),
      ...(local.purpose === "order" && local.wallet_reserved_kopecks > 0
        ? [
            sql
              .prepare(
                "INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()=1 ON CONFLICT(user_id,idempotency_key) DO NOTHING",
              )
              .bind(
                randomUUID(),
                local.user_id,
                "credit",
                local.wallet_reserved_kopecks,
                "order_reserve_release",
                "payment",
                local.id,
                `release:${local.id}`,
                "Возврат резерва баланса после отмены оплаты заказа",
                nowIso,
              ),
          ]
        : []),
      auditStatement(
        local.user_id,
        local.purpose === "order"
          ? "billing.order_payment_canceled"
          : "billing.topup_canceled",
        "payment",
        local.id,
        {
          externalId: authoritative.id,
          reason: authoritative.cancellation_details?.reason ?? null,
          walletReleasedKopecks:
            local.purpose === "order" ? local.wallet_reserved_kopecks : 0,
        },
        true,
      ),
    );
  } else {
    await sql
      .prepare(
        "UPDATE payments SET status=?,payload_json=?,updated_at=? WHERE id=? AND status='pending'",
      )
      .run(
        authoritative.status,
        JSON.stringify(authoritative),
        nowIso,
        local.id,
      );
  }

  return {
    matched: true as const,
    paymentId: local.id,
    userId: local.user_id,
    purpose: local.purpose,
    orderId: local.order_id,
    status: authoritative.status,
    credited: false,
    jobId: null as string | null,
  };
}

/**
 * Verifies a YooKassa refund webhook or status update and adjusts the ledger at most once.
 */
export async function syncYooKassaRefund(externalRefundId: string) {
  if (!salesEnabled()) {
    throw new ApiError(503, "Обработка возвратов пока отключена.");
  }
  const authoritative = await getYooKassaRefund(externalRefundId);
  if (authoritative.id !== externalRefundId) {
    throw new ApiError(400, "Несоответствие идентификатора возврата.");
  }

  const sql = db();
  const local = await sql
    .prepare(
      "SELECT id,user_id,provider,external_id,amount_kopecks,purpose,order_id,wallet_reserved_kopecks,refunded_kopecks,refund_status,status FROM payments WHERE provider='yookassa' AND external_id=?",
    )
    .get(authoritative.payment_id) as LocalPaymentRow | undefined;
  if (!local) return { matched: false as const };

  const nowIso = new Date().toISOString();
  if (authoritative.status === "canceled") {
    await batch(
      sql
        .prepare("UPDATE payments SET refund_status='canceled',updated_at=? WHERE id=?")
        .bind(nowIso, local.id),
      auditStatement(
        local.user_id,
        "billing.refund_canceled",
        "yookassa_refund",
        authoritative.id,
        {
          paymentId: local.id,
          reason: authoritative.cancellation_details?.reason ?? null,
        },
      ),
    );
    return {
      matched: true as const,
      paymentId: local.id,
      refundId: authoritative.id,
      status: "canceled",
      applied: false,
    };
  }

  if (authoritative.status !== "succeeded") {
    return {
      matched: true as const,
      paymentId: local.id,
      refundId: authoritative.id,
      status: authoritative.status,
      applied: false,
    };
  }

  const alreadyProcessed = await sql
    .prepare(
      "SELECT id FROM audit_logs WHERE action='billing.refund_succeeded' AND target_type='yookassa_refund' AND target_id=? LIMIT 1",
    )
    .get(authoritative.id);
  if (alreadyProcessed) {
    return {
      matched: true as const,
      paymentId: local.id,
      refundId: authoritative.id,
      status: "succeeded",
      applied: false,
    };
  }

  const refundKopecks = Math.round(Number(authoritative.amount?.value) * 100);
  if (
    authoritative.amount?.currency !== "RUB" ||
    !Number.isFinite(refundKopecks) ||
    refundKopecks <= 0 ||
    refundKopecks > local.amount_kopecks
  ) {
    await logAudit(
      local.user_id,
      "billing.refund_mismatch",
      "yookassa_refund",
      authoritative.id,
      { paymentId: local.id, value: authoritative.amount?.value },
    );
    throw new ApiError(400, "Параметры возврата не прошли сверку.");
  }

  const refundRub = Math.round((refundKopecks / 100) * 100) / 100;
  const [, paymentUpdate, walletDebit] = await batch(
    sql
      .prepare(
        `INSERT INTO yookassa_refunds (external_id,payment_id,amount_kopecks,status,created_at,updated_at)
         SELECT ?,?,?,'succeeded',?,?
         WHERE ? <= (SELECT amount_kopecks-refunded_kopecks FROM payments WHERE id=?)
         ON CONFLICT(external_id) DO NOTHING`,
      )
      .bind(
        authoritative.id,
        local.id,
        refundKopecks,
        nowIso,
        nowIso,
        refundKopecks,
        local.id,
      ),
    sql
      .prepare(
        `UPDATE payments
         SET refunded_kopecks=refunded_kopecks+?,refund_status='succeeded',updated_at=?
         WHERE id=? AND changes()=1 AND refunded_kopecks+?<=amount_kopecks`,
      )
      .bind(refundKopecks, nowIso, local.id, refundKopecks),
    sql
      .prepare(
        `INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at)
         SELECT ?,p.user_id,'debit',?,'refund_debit','payment',p.id,?,?,?
         FROM payments p
         WHERE p.id=? AND changes()=1
           AND (p.purpose!='order' OR NOT EXISTS (
             SELECT 1 FROM ledger_entries e
             WHERE e.user_id=p.user_id AND e.direction='debit' AND e.kind='order_charge'
               AND e.idempotency_key='order:'||p.order_id||':'||p.id
           ))
         ON CONFLICT(user_id,idempotency_key) DO NOTHING`,
      )
      .bind(
        randomUUID(),
        refundKopecks,
        `yookassa-refund:${authoritative.id}`,
        `Возврат платежа через ЮKassa (${refundRub} ₽)`,
        nowIso,
        local.id,
      ),
  );

  if (paymentUpdate.meta.changes !== 1) {
    const existingRefund = await sql
      .prepare("SELECT status FROM yookassa_refunds WHERE external_id=?")
      .get(authoritative.id) as { status: string } | undefined;
    if (existingRefund?.status === "succeeded") {
      return {
        matched: true as const,
        paymentId: local.id,
        refundId: authoritative.id,
        status: "succeeded",
        applied: false,
      };
    }
    await logAudit(
      local.user_id,
      "billing.refund_mismatch",
      "yookassa_refund",
      authoritative.id,
      { paymentId: local.id, refundKopecks, cumulativeLimitKopecks: local.amount_kopecks },
    );
    throw new ApiError(400, "Сумма возвратов превышает исходный платёж.");
  }

  const shouldDebitWallet = walletDebit.meta.changes === 1;
  await batch(
    activityStatement(
      local.user_id,
      shouldDebitWallet
        ? `Выполнен возврат ${refundRub} ₽ через ЮKassa (списано с баланса)`
        : `Выполнен возврат ${refundRub} ₽ на карту через ЮKassa`,
    ),
    auditStatement(
      local.user_id,
      "billing.refund_succeeded",
      "yookassa_refund",
      authoritative.id,
      {
        paymentId: local.id,
        orderId: local.order_id,
        refundKopecks,
        debitedWallet: shouldDebitWallet,
      },
    ),
  );

  return {
    matched: true as const,
    paymentId: local.id,
    refundId: authoritative.id,
    status: "succeeded",
    applied: true,
    debitedWallet: shouldDebitWallet,
  };
}

export async function syncUserPaymentById(userId: string, paymentId: string) {
  const row = await db()
    .prepare(
      "SELECT id,external_id,purpose,order_id,status FROM payments WHERE id=? AND user_id=?",
    )
    .get(paymentId, userId) as
    | {
        id: string;
        external_id: string | null;
        purpose: string;
        order_id: string | null;
        status: string;
      }
    | undefined;
  if (!row) throw new ApiError(404, "Платёж не найден.");
  if (!row.external_id) {
    return {
      matched: true as const,
      paymentId: row.id,
      userId,
      purpose: row.purpose,
      orderId: row.order_id,
      status: row.status,
      credited: false,
      jobId: null as string | null,
    };
  }
  return syncYooKassaPayment(row.external_id);
}

async function validateOrderPaymentEligibility(
  user: User,
  orderId: string,
  options: { personId?: string } = {},
) {
  if (user.demo) {
    throw new ApiError(
      400,
      "В демокабинете заказы не оплачиваются с реального баланса.",
    );
  }
  if (!user.emailVerified) {
    throw new ApiError(
      403,
      "Подтвердите email в разделе «Настройки» перед оплатой заказа.",
    );
  }
  if (!salesEnabled()) throw new ApiError(503, "Оплата заказов пока отключена.");
  assertPilotUserAccess(user.email);

  const sql = db();
  const order = (await sql
    .prepare(
      "SELECT id,user_id,title,amount,status,kind,cost_amount,retail_amount,provider_payload FROM orders WHERE id=? AND user_id=?",
    )
    .get(orderId, user.id)) as LocalOrderRow | undefined;

  if (!order) throw new ApiError(404, "Заказ не найден.");

  if (
    order.status === "paid" ||
    order.status === "provisioning" ||
    order.status === "active"
  ) {
    return {
      ready: false as const,
      response: {
        ok: true,
        orderId: order.id,
        status: order.status,
        alreadyPaid: true,
        jobId: null as string | null,
        balanceRub: await ledgerBalanceRub(user.id),
      },
    };
  }

  if (order.status !== "draft") {
    throw new ApiError(400, "Этот заказ нельзя оплатить в текущем статусе.");
  }

  const parsedPayload = parseJsonObject(order.provider_payload);
  const kind =
    order.kind || (order.title.startsWith("Домен") ? "domain" : "vps");
  if (!isOrderKindEnabledForRelease(kind)) {
    throw new ApiError(403, "В первом релизе доступны только VPS и домены.");
  }

  const action =
    parsedPayload.action === "prolong" || parsedPayload.action === "transfer"
      ? parsedPayload.action
      : "register";
  const isRenewalOrder = kind === "domain" && action === "prolong";
  if (!isRenewalOrder && !newPurchasesEnabled()) {
    throw new ApiError(503, "Новые покупки временно приостановлены.");
  }

  if (kind === "domain" && timewebToken() && action === "register") {
    let personId =
      options.personId?.trim() ||
      (typeof parsedPayload.personId === "string"
        ? parsedPayload.personId.trim()
        : "");
    if (!personId) {
      const latest = (await sql
        .prepare(
          "SELECT id FROM domain_persons WHERE user_id=? ORDER BY created_at DESC LIMIT 1",
        )
        .get(user.id)) as { id: string } | undefined;
      personId = latest?.id ?? "";
    }
    if (!personId) {
      throw new ApiError(
        400,
        "Перед оплатой регистрации домена добавьте профиль администратора домена в разделе «Настройки».",
      );
    }
    const ownedPerson = (await sql
      .prepare("SELECT id FROM domain_persons WHERE id=? AND user_id=?")
      .get(personId, user.id)) as { id: string } | undefined;
    if (!ownedPerson) {
      throw new ApiError(
        404,
        "Выбранный профиль администратора домена не найден.",
      );
    }
    parsedPayload.personId = personId;
  }

  const plan = await resolveOrderClaimPlan(user.id, order, parsedPayload);
  if (plan.retailKopecks <= 0) {
    throw new ApiError(400, "Некорректная сумма заказа.");
  }
  await assertPilotSpendAvailable(plan.costKopecks / 100);

  const personId =
    typeof parsedPayload.personId === "string" ? parsedPayload.personId : null;

  return {
    ready: true as const,
    order,
    parsedPayload,
    personId,
    plan,
  };
}

/**
 * Pays a draft order directly via YooKassa (optionally reserving available wallet funds first).
 */
export async function createOrderYooKassaPayment(
  user: User,
  orderId: string,
  requestKey: string,
  options: { useBalance?: boolean; personId?: string } = {},
) {
  const prep = await validateOrderPaymentEligibility(user, orderId, {
    personId: options.personId,
  });
  if (!prep.ready) {
    return { mode: "wallet" as const, walletResult: prep.response };
  }

  if (!/^[\w-]{10,80}$/.test(requestKey)) {
    throw new ApiError(400, "Обновите страницу и повторите попытку.");
  }
  if (!yookassaConfigured()) {
    throw new ApiError(503, "Приём платежей через ЮKassa пока не настроен.");
  }

  const sql = db();
  const { order, plan } = prep;

  const existingByKey = (await sql
    .prepare(
      "SELECT id,external_id,amount_kopecks,wallet_reserved_kopecks,status,payload_json,provider_request_key FROM payments WHERE user_id=? AND request_key=?",
    )
    .get(user.id, requestKey)) as
    | (Pick<
        LocalPaymentRow,
        | "id"
        | "external_id"
        | "amount_kopecks"
        | "wallet_reserved_kopecks"
        | "status"
        | "payload_json"
      > & { provider_request_key: string | null })
    | undefined;

  if (existingByKey?.external_id) {
    const parsed = parseJsonObject(existingByKey.payload_json);
    const confirmation = parsed.confirmation as
      | { confirmation_url?: string }
      | undefined;
    return {
      mode: "card" as const,
      paymentId: existingByKey.id,
      externalId: existingByKey.external_id,
      status: existingByKey.status,
      amountRub: Math.round((existingByKey.amount_kopecks / 100) * 100) / 100,
      walletReservedRub:
        Math.round((existingByKey.wallet_reserved_kopecks / 100) * 100) / 100,
      confirmationUrl: confirmation?.confirmation_url ?? null,
    };
  }

  const activeOther = (await sql
    .prepare(
      "SELECT id FROM payments WHERE order_id=? AND status IN ('pending','waiting_for_capture') LIMIT 1",
    )
    .get(order.id)) as { id: string } | undefined;
  if (activeOther) {
    throw new ApiError(
      409,
      "По этому заказу уже создан незавершённый платёж. Завершите или отмените его.",
    );
  }

  let walletReserveKopecks = 0;
  if (options.useBalance) {
    const balanceRow = (await sql
      .prepare(ledgerBalanceQuery)
      .get(user.id)) as { balance_kopecks: number } | undefined;
    const balanceKopecks = Math.max(0, Number(balanceRow?.balance_kopecks ?? 0));
    if (balanceKopecks >= plan.retailKopecks) {
      const walletResult = await payOrderFromWallet(user, orderId, {
        personId: options.personId,
      });
      return { mode: "wallet" as const, walletResult };
    }
    if (balanceKopecks > 0 && plan.retailKopecks > MIN_CARD_PAYMENT_KOPECKS) {
      walletReserveKopecks = Math.min(
        balanceKopecks,
        plan.retailKopecks - MIN_CARD_PAYMENT_KOPECKS,
      );
    }
  }

  const cardKopecks = plan.retailKopecks - walletReserveKopecks;
  if (cardKopecks < MIN_CARD_PAYMENT_KOPECKS) {
    throw new ApiError(400, "Сумма оплаты картой должна быть не менее 1 ₽.");
  }

  const proposedId = randomUUID();
  const nowIso = new Date().toISOString();

  await batch(
    sql
      .prepare(
        "UPDATE orders SET provider_payload=?,updated_at=? WHERE id=? AND user_id=? AND status='draft'",
      )
      .bind(plan.payloadJson, nowIso, order.id, user.id),
    sql
      .prepare(
        `INSERT INTO payments (id,user_id,provider,external_id,amount_kopecks,purpose,order_id,wallet_reserved_kopecks,status,receipt_url,payload_json,created_at,updated_at,request_key,provider_request_key)
         SELECT ?,?,'yookassa',NULL,?,'order',?,?, 'pending', NULL, NULL, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM orders WHERE id=? AND user_id=? AND status='draft')
           AND NOT EXISTS (SELECT 1 FROM payments WHERE order_id=? AND status IN ('pending','waiting_for_capture'))
           AND (? = 0 OR (${ledgerBalanceQuery}) >= ?)
         ON CONFLICT(user_id,request_key) WHERE request_key IS NOT NULL DO NOTHING`,
      )
      .bind(
        proposedId,
        user.id,
        cardKopecks,
        order.id,
        walletReserveKopecks,
        nowIso,
        nowIso,
        requestKey,
        proposedId,
        order.id,
        user.id,
        order.id,
        walletReserveKopecks,
        user.id,
        walletReserveKopecks,
      ),
    ...(walletReserveKopecks > 0
      ? [
          sql
            .prepare(
              "INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()=1 ON CONFLICT(user_id,idempotency_key) DO NOTHING",
            )
            .bind(
              randomUUID(),
              user.id,
              "debit",
              walletReserveKopecks,
              "order_reserve",
              "payment",
              proposedId,
              `reserve:${proposedId}`,
              `Резерв баланса на оплату заказа: ${order.title}`,
              nowIso,
            ),
        ]
      : []),
    auditStatement(
      user.id,
      "billing.order_payment_initiated",
      "payment",
      proposedId,
      {
        orderId: order.id,
        cardKopecks,
        walletReserveKopecks,
      },
      true,
    ),
  );

  const payment = (await sql
    .prepare(
      "SELECT id,external_id,amount_kopecks,wallet_reserved_kopecks,status,payload_json,provider_request_key FROM payments WHERE user_id=? AND request_key=?",
    )
    .get(user.id, requestKey)) as
    | (Pick<
        LocalPaymentRow,
        | "id"
        | "external_id"
        | "amount_kopecks"
        | "wallet_reserved_kopecks"
        | "status"
        | "payload_json"
      > & { provider_request_key: string | null })
    | undefined;

  if (!payment) {
    throw new ApiError(
      409,
      "Не удалось создать платёж: заказ или баланс изменились. Обновите страницу.",
    );
  }

  if (payment.external_id) {
    const parsed = parseJsonObject(payment.payload_json);
    const confirmation = parsed.confirmation as
      | { confirmation_url?: string }
      | undefined;
    return {
      mode: "card" as const,
      paymentId: payment.id,
      externalId: payment.external_id,
      status: payment.status,
      amountRub: Math.round((payment.amount_kopecks / 100) * 100) / 100,
      walletReservedRub:
        Math.round((payment.wallet_reserved_kopecks / 100) * 100) / 100,
      confirmationUrl: confirmation?.confirmation_url ?? null,
    };
  }

  const cardRub = Math.round((payment.amount_kopecks / 100) * 100) / 100;
  try {
    const ykPayment = await createYooKassaPayment({
      paymentId: payment.id,
      amountKopecks: payment.amount_kopecks,
      customerEmail: user.email,
      returnUrl: `${publicOrigin()}/dashboard/orders?payment=${encodeURIComponent(payment.id)}`,
      description: `Оплата заказа: ${order.title}`,
      idempotenceKey: payment.provider_request_key ?? requestKey,
    });

    await sql
      .prepare(
        "UPDATE payments SET external_id=?,status=?,payload_json=?,updated_at=? WHERE id=? AND external_id IS NULL",
      )
      .run(
        ykPayment.id,
        ykPayment.status === "succeeded" ? "pending" : ykPayment.status,
        JSON.stringify(ykPayment),
        new Date().toISOString(),
        payment.id,
      );

    let synced: Awaited<ReturnType<typeof syncYooKassaPayment>> | null = null;
    if (ykPayment.status === "succeeded" && ykPayment.paid === true) {
      synced = await syncYooKassaPayment(ykPayment.id);
    }

    return {
      mode: "card" as const,
      paymentId: payment.id,
      externalId: ykPayment.id,
      status: synced?.status ?? ykPayment.status,
      amountRub: cardRub,
      walletReservedRub:
        Math.round((payment.wallet_reserved_kopecks / 100) * 100) / 100,
      confirmationUrl: ykPayment.confirmation?.confirmation_url ?? null,
      synced,
    };
  } catch (error) {
    const failIso = new Date().toISOString();
    await batch(
      sql
        .prepare(
          "UPDATE payments SET status='failed',updated_at=? WHERE id=? AND external_id IS NULL",
        )
        .bind(failIso, payment.id),
      ...(payment.wallet_reserved_kopecks > 0
        ? [
            sql
              .prepare(
                "INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()=1 ON CONFLICT(user_id,idempotency_key) DO NOTHING",
              )
              .bind(
                randomUUID(),
                user.id,
                "credit",
                payment.wallet_reserved_kopecks,
                "order_reserve_release",
                "payment",
                payment.id,
                `release:${payment.id}`,
                "Возврат резерва баланса: ошибка создания платежа в ЮKassa",
                failIso,
              ),
          ]
        : []),
    );
    if (error instanceof YooKassaApiError) {
      throw new ApiError(
        error.statusCode === 503 ? 503 : 502,
        "Не удалось создать платёж в ЮKassa. Попробуйте ещё раз.",
      );
    }
    throw error;
  }
}

/**
 * Cancels an awaiting card/split payment on an order and releases reserved wallet balance.
 */
export async function cancelPendingOrderPayment(user: User, orderId: string) {
  if (!salesEnabled()) {
    throw new ApiError(503, "Управление платежами пока отключено.");
  }
  const sql = db();
  const pending = (await sql
    .prepare(
      "SELECT id,external_id,wallet_reserved_kopecks,status FROM payments WHERE user_id=? AND order_id=? AND purpose='order' AND status IN ('pending','waiting_for_capture') LIMIT 1",
    )
    .get(user.id, orderId)) as
    | Pick<
        LocalPaymentRow,
        "id" | "external_id" | "wallet_reserved_kopecks" | "status"
      >
    | undefined;
  if (!pending) {
    throw new ApiError(404, "Активный ожидающий платёж по заказу не найден.");
  }

  if (pending.external_id && yookassaConfigured()) {
    const remote = await getYooKassaPayment(pending.external_id);
    if (remote.status === "succeeded" && remote.paid === true) {
      await syncYooKassaPayment(pending.external_id);
      throw new ApiError(
        409,
        "Платёж уже подтверждён в ЮKassa и принят в обработку.",
      );
    }
  }

  const nowIso = new Date().toISOString();
  await batch(
    sql
      .prepare(
        "UPDATE payments SET status='canceled',updated_at=? WHERE id=? AND user_id=? AND status IN ('pending','waiting_for_capture')",
      )
      .bind(nowIso, pending.id, user.id),
    ...(pending.wallet_reserved_kopecks > 0
      ? [
          sql
            .prepare(
              "INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE changes()=1 ON CONFLICT(user_id,idempotency_key) DO NOTHING",
            )
            .bind(
              randomUUID(),
              user.id,
              "credit",
              pending.wallet_reserved_kopecks,
              "order_reserve_release",
              "payment",
              pending.id,
              `release:${pending.id}`,
              "Возврат резерва баланса после отмены оплаты заказа",
              nowIso,
            ),
        ]
      : []),
    activityStatement(
      user.id,
      "Отменена незавершённая оплата заказа",
      true,
    ),
    auditStatement(
      user.id,
      "billing.order_payment_canceled",
      "payment",
      pending.id,
      {
        orderId,
        walletReleasedKopecks: pending.wallet_reserved_kopecks,
      },
      true,
    ),
  );

  return {
    ok: true,
    canceledPaymentId: pending.id,
    balanceRub: await ledgerBalanceRub(user.id),
  };
}

/**
 * Pays a draft order atomically from the user's wallet ledger and enqueues
 * provisioning + subscription records for execution.
 */
export async function payOrderFromWallet(
  user: User,
  orderId: string,
  options: { personId?: string } = {},
) {
  const prep = await validateOrderPaymentEligibility(user, orderId, options);
  if (!prep.ready) return prep.response;

  const sql = db();
  const { order, personId, plan } = prep;
  const activePayment = await sql
    .prepare(
      "SELECT id FROM payments WHERE order_id=? AND status IN ('pending','waiting_for_capture') LIMIT 1",
    )
    .get(order.id);
  if (activePayment) {
    throw new ApiError(
      409,
      "По этому заказу уже создан платёж в ЮKassa. Завершите или отмените его.",
    );
  }

  const subscriptionId = randomUUID();
  const jobId = randomUUID();
  // The guarded debit claims the current draft and checks the balance inside
  // the transaction. Every subsequent write depends on the previous write.
  const [debit, , ...tailResults] = await batch(
    sql
      .prepare(
        `INSERT INTO ledger_entries (id,user_id,direction,amount_kopecks,kind,reference_type,reference_id,idempotency_key,note,created_at)
         SELECT ?,?,?,?,?,?,?,?,?,?
         WHERE EXISTS (SELECT 1 FROM orders WHERE id=? AND user_id=? AND status='draft')
           AND NOT EXISTS (SELECT 1 FROM payments WHERE order_id=? AND status IN ('pending','waiting_for_capture'))
           AND (? IS NULL OR EXISTS (SELECT 1 FROM domain_persons WHERE id=? AND user_id=?))
           AND (${ledgerBalanceQuery}) >= ?
         ON CONFLICT(user_id,idempotency_key) DO NOTHING`,
      )
      .bind(
        randomUUID(),
        user.id,
        "debit",
        plan.retailKopecks,
        "order_charge",
        "order",
        order.id,
        `order:${order.id}`,
        `Оплата заказа: ${order.title}`,
        plan.nowIso,
        order.id,
        user.id,
        order.id,
        personId,
        personId,
        user.id,
        user.id,
        plan.retailKopecks,
      ),

    sql
      .prepare(
        "UPDATE orders SET status='paid',provider_payload=?,updated_at=? WHERE id=? AND changes()=1",
      )
      .bind(plan.payloadJson, plan.nowIso, order.id),

    ...(plan.skipSubscriptionCreate
      ? []
      : [
          sql
            .prepare(
              "INSERT INTO subscriptions (id,user_id,service_id,order_id,kind,title,period,cost_kopecks,retail_kopecks,approved_retail_kopecks,status,next_charge_at,grace_until,auto_renew,created_at,updated_at) SELECT ?,?,NULL,?,?,?,?,?,?,?,'active',?,NULL,1,?,? WHERE changes()=1",
            )
            .bind(
              subscriptionId,
              user.id,
              order.id,
              plan.kind,
              order.title,
              plan.period,
              plan.costKopecks,
              plan.retailKopecks,
              plan.retailKopecks,
              plan.nextChargeAt,
              plan.nowIso,
              plan.nowIso,
            ),
        ]),

    sql
      .prepare(
        "INSERT INTO provisioning_jobs (id,order_id,user_id,kind,payload_json,status,attempts,last_error,next_run_at,created_at,updated_at) SELECT ?,?,?,?,?,'queued',0,NULL,?,?,? WHERE changes()=1",
      )
      .bind(
        jobId,
        order.id,
        user.id,
        plan.kind,
        plan.payloadJson,
        plan.now,
        plan.nowIso,
        plan.nowIso,
      ),

    activityStatement(
      user.id,
      `Оплачен заказ: ${order.title} (${plan.retailRub} ₽)`,
      true,
    ),
    auditStatement(
      user.id,
      "order.paid",
      "order",
      order.id,
      {
        retailKopecks: plan.retailKopecks,
        subscriptionId: plan.skipSubscriptionCreate ? null : subscriptionId,
        jobId,
        kind: plan.kind,
      },
      true,
    ),
    sql
      .prepare("SELECT status FROM orders WHERE id=? AND user_id=?")
      .bind(order.id, user.id),
    sql.prepare(ledgerBalanceQuery).bind(user.id),
  );
  const current = tailResults[tailResults.length - 2];
  const balance = tailResults[tailResults.length - 1];
  const balanceKopecks = (balance.results[0] as { balance_kopecks: number })
    .balance_kopecks;
  const balanceRub = Math.round(balanceKopecks / 100);
  if (debit.meta.changes !== 1) {
    const status = (current.results[0] as { status: string } | undefined)
      ?.status;
    if (!status) throw new ApiError(404, "Заказ не найден.");
    if (status === "paid" || status === "provisioning" || status === "active") {
      return {
        ok: true,
        orderId: order.id,
        status,
        alreadyPaid: true,
        jobId: null,
        balanceRub,
      };
    }
    if (status !== "draft") {
      throw new ApiError(400, "Этот заказ нельзя оплатить в текущем статусе.");
    }
    const pendingNow = await sql
      .prepare(
        "SELECT id FROM payments WHERE order_id=? AND status IN ('pending','waiting_for_capture') LIMIT 1",
      )
      .get(order.id);
    if (pendingNow) {
      throw new ApiError(
        409,
        "По этому заказу уже создан платёж в ЮKassa. Завершите или отмените его.",
      );
    }
    if (balanceKopecks < plan.retailKopecks) {
      throw new ApiError(
        402,
        `Недостаточно средств на балансе. Требуется ${plan.retailRub} ₽, доступно ${balanceRub} ₽.`,
      );
    }
    throw new ApiError(
      409,
      "Заказ изменился. Проверьте настройки и повторите попытку.",
    );
  }

  return {
    ok: true,
    orderId: order.id,
    status: "paid",
    alreadyPaid: false,
    jobId,
    balanceRub,
  };
}
