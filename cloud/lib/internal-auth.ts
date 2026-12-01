import "server-only";
import { timingSafeEqual } from "node:crypto";
import { ApiError } from "./auth";
import { cloudSetting } from "./settings";

export function assertInternalSecret(request: Request) {
  const configured = cloudSetting("CLOUD_INTERNAL_SECRET")?.trim();
  if (!configured) {
    throw new ApiError(503, "Внутренний секрет не настроен.");
  }
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const expectedBuf = Buffer.from(configured, "utf8");
  const actualBuf = Buffer.from(token, "utf8");
  if (
    expectedBuf.length !== actualBuf.length ||
    !timingSafeEqual(expectedBuf, actualBuf)
  ) {
    throw new ApiError(401, "Недостаточно прав.");
  }
}

