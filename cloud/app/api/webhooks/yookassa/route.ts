import { cloudSetting } from "@cloud/lib/settings";
import { ApiError, apiError, jsonBody, rateLimit } from "@cloud/lib/auth";
import { syncYooKassaPayment, syncYooKassaRefund } from "@cloud/lib/billing";
import { retryAutoRenewalsForUser } from "@cloud/lib/billing-worker";
import { db } from "@cloud/lib/database";
import { processSingleProvisioningJob } from "@cloud/lib/provisioning";
import { timewebToken } from "@cloud/lib/timeweb";
import { isTrustedYooKassaIp, yookassaConfigured } from "@cloud/lib/yookassa";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    if (!yookassaConfigured()) {
      throw new ApiError(503, "ЮKassa не настроена.");
    }
    if (cloudSetting("YOOKASSA_VERIFY_WEBHOOK_IP") !== "false") {
      const ip = request.headers.get("cf-connecting-ip")?.trim() || null;
      if (!isTrustedYooKassaIp(ip)) {
        throw new ApiError(403, "Недоверенный источник уведомления.");
      }
    }
    await rateLimit("webhook:yookassa", 300, 60_000);

    const body = await jsonBody(request);
    const event = typeof body.event === "string" ? body.event : "";
    const object =
      body.object && typeof body.object === "object"
        ? (body.object as Record<string, unknown>)
        : null;
    const externalId = typeof object?.id === "string" ? object.id.trim() : "";

    if (!event || !externalId || externalId.length > 100) {
      throw new ApiError(400, "Некорректное уведомление ЮKassa.");
    }

    if (
      event === "payment.succeeded" ||
      event === "payment.canceled" ||
      event === "payment.waiting_for_capture"
    ) {
      const synced = await syncYooKassaPayment(externalId);
      const isOrderOrBatch =
        synced.matched &&
        (synced.purpose === "order" || synced.purpose === "order_batch");
      if (isOrderOrBatch && synced.status === "succeeded" && timewebToken()) {
        const jobIds = synced.jobIds?.length
          ? synced.jobIds
          : ((
              await db()
                .prepare(
                  `SELECT pj.id
                   FROM provisioning_jobs pj
                   LEFT JOIN payment_orders po ON po.order_id=pj.order_id
                   WHERE pj.status='queued'
                     AND (pj.order_id=? OR po.payment_id=?)
                   ORDER BY pj.created_at ASC`,
                )
                .all(synced.orderId ?? "", synced.paymentId)
            ) as Array<{ id: string }>).map((row) => row.id);
        for (const jobId of jobIds) {
          await processSingleProvisioningJob(jobId).catch(() => null);
        }
      } else if (
        synced.matched &&
        synced.status === "succeeded" &&
        synced.purpose !== "order" &&
        synced.purpose !== "order_batch" &&
        synced.credited &&
        synced.userId
      ) {
        await retryAutoRenewalsForUser(synced.userId).catch(() => null);
      }
    } else if (event === "refund.succeeded" || event === "refund.canceled") {
      await syncYooKassaRefund(externalId);
    }

    return Response.json({ ok: true });
  } catch (error) {
    return apiError(error);
  }
}
