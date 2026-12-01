export const EMAIL = "info@kernell.ru";
export const TELEGRAM_HANDLE = "@timm_ai";
export const TELEGRAM_URL = "https://t.me/timm_ai";
export const CLOUD_DOMAIN = "cloud.kernell.ru";
export const CLOUD_URL = "https://cloud.kernell.ru";

export function mailto(subject: string, body = "") {
  const params = new URLSearchParams({ subject, body });
  // URLSearchParams кодирует пробел как "+", а в mailto нужен %20.
  return `mailto:${EMAIL}?${params.toString().replace(/\+/g, "%20")}`;
}

export const MAIL_DISCUSS = mailto(
  "Обсудить задачу",
  "Здравствуйте!\n\nХотим обсудить задачу:\n\nКомпания:\nКратко о задаче:\n",
);
export const MAIL_HYPOTHESIS = mailto(
  "Проверка гипотезы (PoC)",
  "Здравствуйте!\n\nХотим проверить гипотезу:\n\nГипотеза:\nКакие данные есть:\nКакой эффект ожидаем:\n",
);

// Реквизиты исполнителя для подвала. Это открытые данные из ЕГРИП.
export const LEGAL = {
  name: "ИП Муртазин Тимур Ринатович",
  inn: "504790573610",
  ogrnip: "325508100033286",
};
