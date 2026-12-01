import "server-only";
import { createHash, createHmac } from "node:crypto";
import { cloudSetting } from "./settings";

export type MailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

const DEFAULT_POSTBOX_ENDPOINT =
  "https://postbox.cloud.yandex.net/v2/email/outbound-emails";

function publicOrigin(): string {
  return (cloudSetting("CLOUD_ORIGIN") || "https://cloud.kernell.ru").replace(
    /\/$/,
    "",
  );
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function hmacSha256Hex(key: Buffer, data: string): string {
  return createHmac("sha256", key).update(data, "utf8").digest("hex");
}

function signAwsSigV4Headers(input: {
  url: URL;
  body: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(input.body);

  const canonicalUri = input.url.pathname
    ? encodeURI(decodeURI(input.url.pathname))
    : "/";
  const sortedParams = [...input.url.searchParams.entries()].sort((a, b) =>
    a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0]),
  );
  const canonicalQuerystring = sortedParams
    .map(
      ([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`,
    )
    .join("&");

  const canonicalHeaders =
    `content-type:application/json\n` +
    `host:${input.url.host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = "content-type;host;x-amz-content-sha256;x-amz-date";

  const canonicalRequest = [
    "POST",
    canonicalUri,
    canonicalQuerystring,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${input.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, input.region);
  const kService = hmacSha256(kRegion, input.service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = hmacSha256Hex(kSigning, stringToSign);

  return {
    "Content-Type": "application/json",
    "X-Amz-Date": amzDate,
    "X-Amz-Content-Sha256": payloadHash,
    Authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

async function sendViaPostbox(message: MailMessage): Promise<boolean> {
  const accessKeyId = cloudSetting("POSTBOX_ACCESS_KEY_ID")?.trim();
  const secretAccessKey = cloudSetting("POSTBOX_SECRET_ACCESS_KEY")?.trim();
  if (!accessKeyId || !secretAccessKey) {
    return false;
  }

  const endpoint =
    cloudSetting("POSTBOX_ENDPOINT")?.trim() || DEFAULT_POSTBOX_ENDPOINT;
  const region = cloudSetting("POSTBOX_REGION")?.trim() || "ru-central1";
  const service = cloudSetting("POSTBOX_SERVICE")?.trim() || "ses";
  const fromEmail =
    cloudSetting("MAILER_FROM")?.trim() || "notifications@cloud.kernell.ru";
  const replyTo = cloudSetting("MAILER_REPLY_TO")?.trim();

  const url = new URL(endpoint);
  const payload = JSON.stringify({
    FromEmailAddress: fromEmail,
    Destination: { ToAddresses: [message.to] },
    ...(replyTo ? { ReplyToAddresses: [replyTo] } : {}),
    Content: {
      Simple: {
        Subject: { Data: message.subject, Charset: "UTF-8" },
        Body: {
          Text: { Data: message.text, Charset: "UTF-8" },
          ...(message.html
            ? { Html: { Data: message.html, Charset: "UTF-8" } }
            : {}),
        },
      },
    },
  });

  const headers = signAwsSigV4Headers({
    url,
    body: payload,
    accessKeyId,
    secretAccessKey,
    region,
    service,
  });

  const response = await fetch(url.toString(), {
    method: "POST",
    headers,
    body: payload,
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    throw new Error(`Postbox failed with HTTP ${response.status}`);
  }
  return true;
}

/**
 * Dispatches transactional mail through a configured webhook relay
 * (MAILER_WEBHOOK_URL) or Yandex Cloud Postbox v2 (POSTBOX_ACCESS_KEY_ID).
 * In early preview without a mail gateway, delivery returns false cleanly.
 */
export async function sendMail(message: MailMessage): Promise<boolean> {
  const webhookUrl = cloudSetting("MAILER_WEBHOOK_URL")?.trim();
  if (webhookUrl) {
    const webhookToken = cloudSetting("MAILER_WEBHOOK_TOKEN")?.trim();
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(webhookToken ? { Authorization: `Bearer ${webhookToken}` } : {}),
      },
      body: JSON.stringify(message),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new Error(`Mailer webhook failed with HTTP ${response.status}`);
    }
    return true;
  }

  return sendViaPostbox(message);
}

export async function sendVerificationEmail(
  email: string,
  name: string,
  rawToken: string,
): Promise<boolean> {
  const url = `${publicOrigin()}/verify-email?token=${encodeURIComponent(rawToken)}`;
  return sendMail({
    to: email,
    subject: "Подтвердите email — Kernell Cloud",
    text: `Здравствуйте, ${name}!\n\nПодтвердите адрес электронной почты в Kernell Cloud по ссылке:\n${url}\n\nСсылка действует 24 часа.`,
  });
}

export async function sendPasswordResetEmail(
  email: string,
  name: string,
  rawToken: string,
): Promise<boolean> {
  const url = `${publicOrigin()}/reset-password?token=${encodeURIComponent(rawToken)}`;
  return sendMail({
    to: email,
    subject: "Восстановление пароля — Kernell Cloud",
    text: `Здравствуйте, ${name}!\n\nЧтобы задать новый пароль для аккаунта Kernell Cloud, перейдите по ссылке:\n${url}\n\nСсылка действует 30 минут. Если вы не запрашивали сброс пароля, просто проигнорируйте это письмо.`,
  });
}

export async function sendRenewalReminderEmail(input: {
  email: string;
  name: string;
  serviceTitle: string;
  amountRub: number;
  dueAtIso: string;
  daysRemaining: number;
  autoRenew: boolean;
}): Promise<boolean> {
  const dueDate = input.dueAtIso.slice(0, 10);
  const when =
    input.daysRemaining <= 1
      ? "менее чем через 24 часа"
      : `через ${input.daysRemaining} дн. (${dueDate})`;
  return sendMail({
    to: input.email,
    subject: `Напоминание о продлении: ${input.serviceTitle} — Kernell Cloud`,
    text: `Здравствуйте, ${input.name}!\n\nСрок оплаты услуги «${input.serviceTitle}» заканчивается ${when}.\nСтоимость продления: ${input.amountRub} ₽.\n${
      input.autoRenew
        ? "Автопродление включено — убедитесь, что на балансе в кабинете достаточно средств."
        : "Автопродление выключено — вы можете продлить услугу вручную в личном кабинете."
    }\n\nПерейти в кабинет: ${publicOrigin()}/dashboard/billing`,
  });
}

export async function sendLowBalanceRenewalEmail(input: {
  email: string;
  name: string;
  serviceTitle: string;
  requiredRub: number;
  balanceRub: number;
  dueAtIso: string;
}): Promise<boolean> {
  const dueDate = input.dueAtIso.slice(0, 10);
  return sendMail({
    to: input.email,
    subject: `Пополните баланс для автопродления: ${input.serviceTitle}`,
    text: `Здравствуйте, ${input.name}!\n\nМы попытались выполнить автопродление услуги «${input.serviceTitle}» перед окончанием оплаченного периода (${dueDate}), но на балансе недостаточно средств.\nТребуется: ${input.requiredRub} ₽, доступно: ${input.balanceRub} ₽.\n\nПополните баланс, чтобы избежать приостановки: ${publicOrigin()}/dashboard/billing`,
  });
}

export async function sendPriceIncreaseApprovalEmail(input: {
  email: string;
  name: string;
  serviceTitle: string;
  oldRub: number;
  newRub: number;
  dueAtIso: string;
}): Promise<boolean> {
  const dueDate = input.dueAtIso.slice(0, 10);
  return sendMail({
    to: input.email,
    subject: `Подтвердите новую цену продления: ${input.serviceTitle}`,
    text: `Здравствуйте, ${input.name}!\n\nЦена продления услуги «${input.serviceTitle}» изменилась с ${input.oldRub} ₽ на ${input.newRub} ₽ (дата окончания периода: ${dueDate}).\nАвтопродление временно поставлено на паузу, чтобы не списать повышенную сумму без вашего согласия.\n\nПодтвердите новую стоимость или продлите услугу вручную в кабинете: ${publicOrigin()}/dashboard/overview`,
  });
}

export async function sendServiceSuspendedEmail(input: {
  email: string;
  name: string;
  serviceTitle: string;
  amountRub: number;
  graceUntilIso: string;
}): Promise<boolean> {
  const graceDate = input.graceUntilIso.slice(0, 10);
  return sendMail({
    to: input.email,
    subject: `Услуга приостановлена: ${input.serviceTitle} — Kernell Cloud`,
    text: `Здравствуйте, ${input.name}!\n\nУслуга «${input.serviceTitle}» приостановлена из-за окончания оплаченного периода.\nВы можете восстановить работу в течение 7 дней (до ${graceDate}), пополнив баланс на ${input.amountRub} ₽ и нажав «Продлить» / «Восстановить» в личном кабинете:\n${publicOrigin()}/dashboard/overview`,
  });
}
