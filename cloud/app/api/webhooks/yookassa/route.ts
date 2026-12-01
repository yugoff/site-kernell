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
      if (
        synced.matched &&
        synced.status === "succeeded" &&
        synced.purpose === "order" &&
        synced.orderId &&
        timewebToken()
      ) {
        const jobId =
          synced.jobId ??
          ((
            await db()
              .prepare(
                "SELECT id FROM provisioning_jobs WHERE order_id=? AND status='queued' ORDER BY created_at DESC LIMIT 1",
              )
              .get(synced.orderId)
          )?.id as string | undefined) ??
          null;
        if (jobId) {
          await processSingleProvisioningJob(jobId);
        }
      } else if (
        synced.matched &&
        synced.status === "succeeded" &&
        synced.purpose !== "order" &&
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
