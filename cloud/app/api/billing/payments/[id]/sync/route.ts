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
    const isOrderOrBatch =
      result.purpose === "order" || result.purpose === "order_batch";
    if (result.status === "succeeded" && isOrderOrBatch && timewebToken()) {
      const sql = db();
      const jobIds = result.jobIds?.length
        ? result.jobIds
        : ((
            await sql
              .prepare(
                `SELECT pj.id
                 FROM provisioning_jobs pj
                 LEFT JOIN payment_orders po ON po.order_id=pj.order_id
                 WHERE pj.user_id=? AND pj.status='queued'
                   AND (pj.order_id=? OR po.payment_id=?)
                 ORDER BY pj.created_at ASC`,
              )
              .all(user.id, result.orderId ?? "", result.paymentId)
          ) as Array<{ id: string }>).map((row) => row.id);

      for (const jobId of jobIds) {
        const outcome = await processSingleProvisioningJob(jobId).catch(
          () => null,
        );
        if (outcome && "serviceId" in outcome && outcome.serviceId) {
          serviceId = serviceId ?? outcome.serviceId;
        }
      }

      if (result.orderId) {
        const order = (await sql
          .prepare("SELECT status FROM orders WHERE id=? AND user_id=?")
          .get(result.orderId, user.id)) as { status: string } | undefined;
        orderStatus = order?.status ?? null;
      }
    } else if (
      result.status === "succeeded" &&
      result.purpose !== "order" &&
      result.purpose !== "order_batch" &&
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
