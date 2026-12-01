import {
  ApiError,
  apiError,
  apiUser,
  checkOrigin,
  rateLimit,
} from "@cloud/lib/auth";
import {
  cancelPendingOrderPayment,
  createOrderYooKassaPayment,
  payOrderFromWallet,
} from "@cloud/lib/billing";
import { db, ledgerBalanceRub } from "@cloud/lib/database";
import { processSingleProvisioningJob } from "@cloud/lib/provisioning";
import { timewebToken } from "@cloud/lib/timeweb";

export const runtime = "nodejs";

async function runProvisioningAfterPayment(
  userId: string,
  orderId: string,
  jobId: string | null,
) {
  if (!jobId || !timewebToken()) return null;
  const outcome = await processSingleProvisioningJob(jobId);
  const currentOrder = (await db()
    .prepare("SELECT status FROM orders WHERE id=? AND user_id=?")
    .get(orderId, userId)) as { status: string } | undefined;

  if ("ok" in outcome && !outcome.ok && !outcome.retryScheduled) {
    throw new ApiError(outcome.error ? 400 : 400, outcome.error || "Не удалось выполнить заказ.");
  }

  return {
    ok: true,
    orderId,
    status: currentOrder?.status || "paid",
    alreadyPaid: false,
    serviceId: "serviceId" in outcome ? outcome.serviceId : null,
    balanceRub: await ledgerBalanceRub(userId),
  };
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    checkOrigin(request);
    const user = await apiUser();
    await rateLimit(`order-pay:${user.id}`, 30);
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
    const { id } = await context.params;

    if (parsed.action === "cancel") {
      const canceled = await cancelPendingOrderPayment(user, id);
      return Response.json(canceled, {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const personId =
      typeof parsed.personId === "string" ? parsed.personId : undefined;
    const mode =
      parsed.mode === "card" || parsed.mode === "split"
        ? parsed.mode
        : "wallet";

    if (mode === "card" || mode === "split") {
      const requestKey =
        typeof parsed.requestKey === "string" ? parsed.requestKey.trim() : "";
      const cardResult = await createOrderYooKassaPayment(
        user,
        id,
        requestKey,
        { useBalance: mode === "split", personId },
      );

      if (cardResult.mode === "wallet") {
        const provisioned = !cardResult.walletResult.alreadyPaid
          ? await runProvisioningAfterPayment(
              user.id,
              id,
              cardResult.walletResult.jobId,
            )
          : null;
        return Response.json(provisioned ?? cardResult.walletResult, {
          headers: { "Cache-Control": "private, no-store" },
        });
      }

      if (cardResult.synced?.status === "succeeded" && cardResult.synced.jobId) {
        const provisioned = await runProvisioningAfterPayment(
          user.id,
          id,
          cardResult.synced.jobId,
        );
        return Response.json(
          { ...cardResult, provisioned },
          { headers: { "Cache-Control": "private, no-store" } },
        );
      }

      return Response.json(cardResult, {
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const result = await payOrderFromWallet(user, id, { personId });
    if (!result.alreadyPaid && result.jobId) {
      const provisioned = await runProvisioningAfterPayment(
        user.id,
        id,
        result.jobId,
      );
      if (provisioned) {
        return Response.json(provisioned, {
          headers: { "Cache-Control": "private, no-store" },
        });
      }
    }

    return Response.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return apiError(error);
  }
}
