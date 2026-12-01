import {
  apiError,
  apiUser,
  checkOrigin,
  rateLimit,
} from "@cloud/lib/auth";
import { syncUserPaymentById } from "@cloud/lib/billing";
import { retryAutoRenewalsForUser } from "@cloud/lib/billing-worker";
import { db, ledgerBalanceRub } from "@cloud/lib/database";
import { processSingleProvisioningJob } from "@cloud/lib/provisioning";
import { timewebToken } from "@cloud/lib/timeweb";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    checkOrigin(request);
    const user = await apiUser();
    await rateLimit(`pay-sync:${user.id}`, 30);
    const { id } = await context.params;
    const result = await syncUserPaymentById(user.id, id);

    let serviceId: string | null = null;
    let orderStatus: string | null = null;
    if (
      result.status === "succeeded" &&
      result.purpose === "order" &&
      result.orderId &&
      timewebToken()
    ) {
      const jobId =
        result.jobId ??
        ((
          await db()
            .prepare(
              "SELECT id FROM provisioning_jobs WHERE order_id=? AND user_id=? AND status='queued' ORDER BY created_at DESC LIMIT 1",
            )
            .get(result.orderId, user.id)
        )?.id as string | undefined) ??
        null;

      if (jobId) {
        const outcome = await processSingleProvisioningJob(jobId);
        if ("serviceId" in outcome) {
          serviceId = outcome.serviceId ?? null;
        }
      }
      const order = (await db()
        .prepare("SELECT status FROM orders WHERE id=? AND user_id=?")
        .get(result.orderId, user.id)) as { status: string } | undefined;
      orderStatus = order?.status ?? null;
    } else if (
      result.status === "succeeded" &&
      result.purpose !== "order" &&
      result.credited
    ) {
      await retryAutoRenewalsForUser(user.id).catch(() => null);
    }

    return Response.json(
      {
        ...result,
        orderStatus,
        serviceId,
        balanceRub: await ledgerBalanceRub(user.id),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}
