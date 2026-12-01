import {
  ApiError,
  apiError,
  apiUser,
  checkOrigin,
  rateLimit,
} from "@cloud/lib/auth";
import {
  cancelPendingBatchPayment,
  cancelPendingOrderPayment,
  createBatchOrderYooKassaPayment,
  payOrdersFromWalletBatch,
} from "@cloud/lib/billing";
import { db, ledgerBalanceRub } from "@cloud/lib/database";
import { processSingleProvisioningJob } from "@cloud/lib/provisioning";
import { timewebToken } from "@cloud/lib/timeweb";

export const runtime = "nodejs";

async function executeJobsForBatch(
  userId: string,
  items: Array<{ orderId: string; title: string; jobId: string | null }>,
) {
  const outcomes: Array<{
    orderId: string;
    title: string;
    ok: boolean;
    status: string;
    serviceId: string | null;
    error?: string;
  }> = [];

  for (const item of items) {
    let ok = true;
    let serviceId: string | null = null;
    let errorMsg: string | undefined;
    if (item.jobId && timewebToken()) {
      try {
        const outcome = await processSingleProvisioningJob(item.jobId);
        if ("serviceId" in outcome) {
          serviceId = outcome.serviceId ?? null;
        }
        if ("ok" in outcome && !outcome.ok && !outcome.retryScheduled) {
          ok = false;
          errorMsg = outcome.error;
        }
      } catch (err) {
        ok = false;
        errorMsg = err instanceof Error ? err.message : String(err);
      }
    }
    const current = (await db()
      .prepare("SELECT status FROM orders WHERE id=? AND user_id=?")
      .get(item.orderId, userId)) as { status: string } | undefined;
    outcomes.push({
      orderId: item.orderId,
      title: item.title,
      ok,
      status: current?.status || "paid",
      serviceId,
      ...(errorMsg ? { error: errorMsg } : {}),
    });
  }

  return outcomes;
}

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const user = await apiUser();
    await rateLimit(`order-pay-all:${user.id}`, 20);
    const raw = await request.text();
    let parsed: Record<string, unknown> = {};
    if (raw.trim()) {
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        throw new ApiError(400, "Неверный формат запроса.");
      }
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        throw new ApiError(400, "Неверный формат запроса.");
      }
      parsed = json as Record<string, unknown>;
    }

    if (parsed.action === "cancel") {
      const paymentId =
        typeof parsed.paymentId === "string" ? parsed.paymentId.trim() : "";
      const orderId =
        typeof parsed.orderId === "string" ? parsed.orderId.trim() : "";
      if (paymentId) {
        return Response.json(
          await cancelPendingBatchPayment(user, paymentId),
          { headers: { "Cache-Control": "private, no-store" } },
        );
      }
      if (orderId) {
        return Response.json(
          await cancelPendingOrderPayment(user, orderId),
          { headers: { "Cache-Control": "private, no-store" } },
        );
      }
      throw new ApiError(400, "Укажите paymentId или orderId для отмены.");
    }

    const orderIds = Array.isArray(parsed.orderIds)
      ? parsed.orderIds
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter(Boolean)
          .slice(0, 50)
      : undefined;
    const personId =
      typeof parsed.personId === "string" ? parsed.personId : undefined;
    const mode =
      parsed.mode === "card" || parsed.mode === "split"
        ? parsed.mode
        : "wallet";

    if (mode === "card" || mode === "split") {
      const requestKey =
        typeof parsed.requestKey === "string" ? parsed.requestKey.trim() : "";
      const result = await createBatchOrderYooKassaPayment(user, requestKey, {
        orderIds,
        useBalance: mode === "split",
        personId,
      });

      if (result.mode === "wallet") {
        const provisioned = await executeJobsForBatch(user.id, result.orders);
        return Response.json(
          {
            ok: true,
            mode: "wallet",
            orders: provisioned,
            paidCount: provisioned.length,
            failedCount: provisioned.filter((o) => !o.ok).length,
            balanceRub: await ledgerBalanceRub(user.id),
          },
          { headers: { "Cache-Control": "private, no-store" } },
        );
      }

      if (result.synced?.status === "succeeded" && timewebToken()) {
        const jobIds = result.synced.jobIds ?? [];
        for (const jobId of jobIds) {
          await processSingleProvisioningJob(jobId).catch(() => null);
        }
      }

      return Response.json(result, {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const walletRes = await payOrdersFromWalletBatch(user, {
      orderIds,
      personId,
    });
    const provisioned = await executeJobsForBatch(user.id, walletRes.orders);
    return Response.json(
      {
        ok: true,
        mode: "wallet",
        orders: provisioned,
        paidCount: provisioned.length,
        failedCount: provisioned.filter((o) => !o.ok).length,
        balanceRub: await ledgerBalanceRub(user.id),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}

