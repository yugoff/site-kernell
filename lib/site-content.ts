// Содержимое основного сайта. Отрасли, кейсы и цифры — из презентации «ML-Uslugi.pdf».

export const industries = ["медицина", "логистика", "недвижимость", "промышленность"];

export type Case = {
  tag: string;
  metric?: string;
  outcome: string;
  title: string;
  text: string;
  stack: string;
};

export const cases: Case[] = [
  {
    tag: "логистика · на серверах клиента",
    metric: "−90%",
    outcome: "времени на проверку документов",
    title: "Проверка логистических документов",
    text: "Сверяет инвойсы, ТТН, CMR и упаковочные листы, находит расхождения и пропущенные реквизиты. Каждое замечание указывает на фрагмент документа. Работает на серверах компании на локальной LLM.",
    stack: "Qwen3:8B · GLM-OCR · MarkItDown · FastAPI",
  },
  {
    tag: "медицина · RAG",
    metric: "2 000+",
    outcome: "страниц документации в одном Telegram-боте",
    title: "AI-ассистент техподдержки сети клиник",
    text: "Отвечает сотрудникам по работе с медицинской информационной системой — только по внутренней документации и со ссылкой на первоисточник.",
    stack: "GPT-4o · FAISS · Telegram Bot API",
  },
  {
    tag: "медицина · RAG",
    outcome: "Каждый ответ прослеживается до документа",
    title: "RAG-система для медицинского учреждения",
    text: "Ответы врачам и администрации по историям болезни, протоколам и нормативным актам — только по проверенным источникам. Внедрена в рабочие процессы.",
    stack: "FAISS · Transformers · FastAPI",
  },
  {
    tag: "недвижимость",
    outcome: "Оценка стоимости по рыночным аналогам",
    title: "AI-анализ объектов недвижимости",
    text: "Собирает рыночные данные, подбирает аналоги по локации, площади и состоянию и готовит аналитический отчёт. Каждый вывод — со ссылками на объекты.",
    stack: "Claude API · CIAN API · FastAPI",
  },
  {
    tag: "computer vision · RL",
    outcome: "Распознавание с БПЛА в реальном времени",
    title: "Computer Vision и робототехника",
    text: "Обработка видеопотока с БПЛА, сопоставление изображений для промышленной среды, автообучение моделей в CVAT и RL-агент для посадки дрона на платформу.",
    stack: "YOLO · OpenCV · PyTorch · stable_baselines3",
  },
];

export const stats = [
  { value: "6+ лет", label: "в разработке ПО" },
  { value: "4 года", label: "ML в продакшне" },
  { value: "15+", label: "проектов и внедрений" },
];

export const why = [
  {
    title: "Экспертиза",
    text: "Вся техническая команда — выпускники или студенты МГУ, МГТУ им. Баумана и НИЯУ МИФИ. Победители и призёры AI-хакатонов и олимпиад.",
  },
  {
    title: "Прозрачность",
    text: "На каждом этапе — демо, метрики качества, доступ к репозиторию и трекеру задач.",
  },
  {
    title: "С кем работаем",
    text: "С компаниями, где есть сложные интеллектуальные процессы, большие объёмы данных и понятный экономический эффект.",
  },
];

export const steps = [
  {
    number: "I",
    title: "Разбираемся в задаче",
    text: "Погружаемся в процессы, данные и KPI, чтобы найти точку максимального эффекта.",
    code: `audit.business({
  processes: 'analyze',
  data: 'connect',
  kpi: 'define'
})`,
  },
  {
    number: "II",
    title: "Проверяем гипотезу",
    text: "Запускаем быстрый PoC на реальных данных и измеряем, работает ли решение.",
    code: `poc.run({
  hypothesis: 'validate',
  data: 'real-world',
  metric: 'business-impact'
})`,
  },
  {
    number: "III",
    title: "Создаём и развиваем",
    text: "Превращаем подтверждённую гипотезу в рабочий продукт и масштабируем его вместе с бизнесом.",
    code: `product.deploy({
  target: 'production',
  feedback: 'continuous'
})

// ready to scale`,
  },
];

export const cloudSummary = ["домены", "VPS на Linux", "единый кабинет"];

export const cloudPreview = {
  modules: [
    { label: "серверы", title: "VPS", meta: "Linux · NVMe · SSH" },
    { label: "адреса", title: "Домены", meta: ".ru · .рф · .com · DNS" },
  ],
  items: [
    { name: "production-01", meta: "2 vCPU · 4 ГБ · 50 ГБ NVMe" },
    { name: "your-project.ru", meta: "домен и DNS-записи" },
  ],
};

export const pad = (n: number) => String(n).padStart(2, "0");
