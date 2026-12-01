import {
  ApiError,
  apiError,
  jsonBody,
} from "@cloud/lib/auth";
import { activityStatement, auditStatement, batch, db } from "@cloud/lib/database";
import { assertInternalSecret } from "@cloud/lib/internal-auth";
import { processSingleProvisioningJob, refundOrderIfNeeded } from "@cloud/lib/provisioning";
import { timewebToken } from "@cloud/lib/timeweb";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    assertInternalSecret(request);
    const { searchParams } = new URL(request.url);
    const orderId = searchParams.get("id")?.trim();
    const status = searchParams.get("status")?.trim() || "needs_review";
    const limit = Math.min(
      50,
      Math.max(1, Number(searchParams.get("limit") || 20)),
    );

    const sql = db();
    const orders = (orderId
      ? await sql
          .prepare(
            "SELECT id,user_id,title,amount,status,kind,cost_amount,retail_amount,provider_payload,created,updated_at FROM orders WHERE id=? LIMIT 1",
          )
          .all(orderId)
      : await sql
          .prepare(
            "SELECT id,user_id,title,amount,status,kind,cost_amount,retail_amount,provider_payload,created,updated_at FROM orders WHERE status=? ORDER BY updated_at DESC,created DESC LIMIT ?",
          )
          .all(status, limit)) as Array<Record<string, unknown>>;

    const items = await Promise.all(
      orders.map(async (order) => {
        const id = String(order.id);
        const [payments, jobs, subscriptions, audit] = await batch(
          sql
            .prepare(
              "SELECT id,provider,external_id,amount_kopecks,purpose,wallet_reserved_kopecks,refunded_kopecks,refund_status,status,created_at,updated_at FROM payments WHERE order_id=? ORDER BY created_at DESC",
            )
            .bind(id),
          sql
            .prepare(
              "SELECT id,kind,status,attempts,last_error,next_run_at,updated_at FROM provisioning_jobs WHERE order_id=? ORDER BY created_at DESC",
            )
            .bind(id),
          sql
            .prepare(
              "SELECT id,service_id,status,next_charge_at,grace_until,retail_kopecks,approved_retail_kopecks,pending_retail_kopecks FROM subscriptions WHERE order_id=? ORDER BY created_at DESC",
            )
            .bind(id),
          sql
            .prepare(
              "SELECT id,action,target_type,target_id,meta_json,created_at FROM audit_logs WHERE target_type='order' AND target_id=? ORDER BY id DESC LIMIT 20",
            )
            .bind(id),
        );
        return {
          order,
          payments: payments.results,
          jobs: jobs.results,
          subscriptions: subscriptions.results,
          auditLogs: audit.results,
        };
      }),
    );

    return Response.json(
      { ok: true, count: items.length, items },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  try {
    assertInternalSecret(request);
    const body = await jsonBody(request);
    const action = typeof body.action === "string" ? body.action.trim() : "";
    const orderId = typeof body.orderId === "string" ? body.orderId.trim() : "";
    const reason =
      typeof body.reason === "string" && body.reason.trim()
        ? body.reason.trim().slice(0, 200)
        : "Операторская обработка заказа";

    if (!orderId || orderId.length > 80) {
      throw new ApiError(400, "Укажите orderId.");
    }

    const sql = db();
    const order = (await sql
      .prepare("SELECT id,user_id,title,status FROM orders WHERE id=?")
      .get(orderId)) as
      | { id: string; user_id: string; title: string; status: string }
      | undefined;
    if (!order) {
      throw new ApiError(404, "Заказ не найден.");
    }

    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    if (action === "requeue") {
      if (
        order.status !== "needs_review" &&
        order.status !== "paid" &&
        order.status !== "provisioning"
      ) {
        throw new ApiError(
          409,
          `Заказ в статусе ${order.status} нельзя перезапустить.`,
        );
      }
      const job = (await sql
        .prepare(
          "SELECT id FROM provisioning_jobs WHERE order_id=? ORDER BY created_at DESC LIMIT 1",
        )
        .get(order.id)) as { id: string } | undefined;
      if (!job) {
        throw new ApiError(404, "Задача провижининга для заказа не найдена.");
      }

      await batch(
        sql
          .prepare(
            "UPDATE orders SET status='provisioning',updated_at=? WHERE id=?",
          )
          .bind(nowIso, order.id),
        sql
          .prepare(
            "UPDATE provisioning_jobs SET status='queued',attempts=0,last_error=NULL,next_run_at=?,updated_at=? WHERE id=?",
          )
          .bind(now, nowIso, job.id),
        auditStatement(order.user_id, "internal.order_requeued", "order", order.id, {
          jobId: job.id,
          reason,
        }),
      );

      let execution: unknown = null;
      if (body.executeNow !== false && timewebToken()) {
        execution = await processSingleProvisioningJob(job.id);
      }

      return Response.json(
        { ok: true, action: "requeue", orderId: order.id, jobId: job.id, execution },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    if (action === "refund") {
      if (
        order.status !== "needs_review" &&
        order.status !== "paid" &&
        order.status !== "provisioning"
      ) {
        throw new ApiError(
          409,
          `Заказ в статусе ${order.status} нельзя вернуть через этот маршрут.`,
        );
      }
      await sql
        .prepare(
          "UPDATE orders SET status='provisioning',updated_at=? WHERE id=? AND status='needs_review'",
        )
        .run(nowIso, order.id);
      await refundOrderIfNeeded(order.id, reason);
      const updated = (await sql
        .prepare("SELECT status FROM orders WHERE id=?")
        .get(order.id)) as { status: string } | undefined;
      return Response.json(
        { ok: true, action: "refund", orderId: order.id, status: updated?.status },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    if (action === "mark_active") {
      await batch(
        sql
          .prepare("UPDATE orders SET status='active',updated_at=? WHERE id=?")
          .bind(nowIso, order.id),
        sql
          .prepare(
            "UPDATE provisioning_jobs SET status='done',last_error=NULL,updated_at=? WHERE order_id=? AND status!='done'",
          )
          .bind(nowIso, order.id),
        activityStatement(
          order.user_id,
          `Заказ подтверждён службой поддержки: ${order.title}`,
        ),
        auditStatement(
          order.user_id,
          "internal.order_marked_active",
          "order",
          order.id,
          { reason },
        ),
      );
      return Response.json(
        { ok: true, action: "mark_active", orderId: order.id, status: "active" },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }

    throw new ApiError(400, "Укажите action: requeue, refund или mark_active.");
  } catch (error) {
    return apiError(error);
  }
}

