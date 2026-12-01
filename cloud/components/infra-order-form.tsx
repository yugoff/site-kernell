"use client";
import { useEffect, useState, type FormEvent } from "react";
import { Info, LoaderCircle, Plus, ShieldCheck } from "lucide-react";
import { api, clientUuid, SelectField, type SelectOption } from "./ui";
import { money, type Service } from "@cloud/lib/catalog";

type InfraCategoryChoice =
  | "database"
  | "s3"
  | "k8s"
  | "balancer"
  | "cdn"
  | "router"
  | "network_drive"
  | "floating_ip"
  | "vpc"
  | "firewall";

const OPTIONS: Array<{ id: InfraCategoryChoice; label: string }> = [
  { id: "database", label: "Облачная БД (DBaaS)" },
  { id: "s3", label: "Объектное хранилище S3" },
  { id: "k8s", label: "Managed Kubernetes" },
  { id: "balancer", label: "Балансировщик" },
  { id: "cdn", label: "CDN-ресурс" },
  { id: "network_drive", label: "Сетевой диск" },
  { id: "router", label: "Облачный роутер" },
  { id: "floating_ip", label: "Плавающий IP" },
  { id: "vpc", label: "Приватная сеть VPC (бесплатно)" },
  { id: "firewall", label: "Группа Firewall (бесплатно)" },
];

const API_CATEGORY_MAP: Partial<Record<InfraCategoryChoice, string>> = {
  database: "databases",
  s3: "s3",
  k8s: "k8s",
  balancer: "balancers",
  cdn: "cdn",
  router: "routers",
  network_drive: "network_drives",
};

const INFRA_DESCRIPTIONS: Record<InfraCategoryChoice, string> = {
  database:
    "Управляемая база данных (PostgreSQL, MySQL, Redis, MongoDB и др.) с готовым сервером, резервированием и сетевым доступом.",
  s3: "Объектное хранилище для файлов, медиа, резервных копий и статики по S3-совместимому API.",
  k8s: "Управляемый кластер Kubernetes для запуска контейнеров, микросервисов и автоматического масштабирования.",
  balancer:
    "Распределяет входящий сетевой и HTTP/HTTPS-трафик между несколькими серверами для отказоустойчивости.",
  cdn: "Сеть доставки контента (CDN): кэширует статику и медиа ближе к пользователям и ускоряет загрузку сайта.",
  router:
    "Облачный маршрутизатор для маршрутизации трафика и связи приватных сетей с интернетом и внешними каналами.",
  network_drive:
    "Подключаемый облачный диск нужного объёма, который можно примонтировать к серверу как дополнительное хранилище.",
  floating_ip:
    "Выделенный публичный IPv4-адрес, который можно переключать между серверами без смены DNS-записей.",
  vpc: "Изолированная приватная сеть для защищённого обмена трафиком между серверами, базами данных и кластерами.",
  firewall:
    "Сетевой экран на уровне облака: фильтрует входящий и исходящий трафик серверов по правилам портов и IP.",
};

type GenericPreset = Record<string, unknown> & {
  id: number;
  description?: string;
  description_short?: string;
  retailPrice: number;
  type?: string;
  location?: string;
  cpu?: number;
  cpu_frequency?: string;
  ram?: number;
  disk?: number;
  storage_class?: string;
  replica_count?: number;
  request_per_second?: number;
  bandwidth?: number;
  node_count?: number;
  read?: number;
  write?: number;
  min?: number;
  max?: number;
  step?: number;
};

function formatMbToGb(mb: number): string {
  if (mb >= 1024) {
    const gb = mb / 1024;
    const formatted = Number.isInteger(gb)
      ? String(gb)
      : gb.toFixed(1).replace(/\.0$/, "");
    return `${formatted} ГБ`;
  }
  return `${mb} МБ`;
}

function formatStorageClass(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (normalized === "hot") return "Горячее (Hot)";
  if (normalized === "cold") return "Холодное (Cold)";
  return value;
}

function buildPresetSpecs(
  kind: InfraCategoryChoice,
  preset: GenericPreset | undefined,
): string[] {
  if (!preset) return [];
  const specs: string[] = [];

  if (typeof preset.cpu === "number" && preset.cpu > 0) {
    const freq =
      typeof preset.cpu_frequency === "string" && preset.cpu_frequency.trim()
        ? ` (${preset.cpu_frequency.trim()} ГГц)`
        : "";
    specs.push(`${preset.cpu} vCPU${freq}`);
  }
  if (typeof preset.ram === "number" && preset.ram > 0) {
    specs.push(`RAM ${formatMbToGb(preset.ram)}`);
  }
  if (typeof preset.disk === "number" && preset.disk > 0) {
    specs.push(`Диск ${formatMbToGb(preset.disk)}`);
  }
  if (typeof preset.storage_class === "string" && preset.storage_class.trim()) {
    specs.push(`Класс: ${formatStorageClass(preset.storage_class)}`);
  }
  if (kind === "network_drive" && typeof preset.type === "string" && preset.type.trim()) {
    specs.push(`Тип: ${preset.type.trim().toUpperCase()}`);
  }
  if (typeof preset.min === "number" && typeof preset.max === "number") {
    specs.push(`Объём: ${preset.min}–${preset.max} ГБ`);
  }
  if (typeof preset.read === "number" && preset.read > 0) {
    specs.push(`Чтение ${preset.read} МБ/с`);
  }
  if (typeof preset.write === "number" && preset.write > 0) {
    specs.push(`Запись ${preset.write} МБ/с`);
  }
  if (typeof preset.node_count === "number" && preset.node_count > 0) {
    specs.push(`Узлов: ${preset.node_count}`);
  }
  if (typeof preset.replica_count === "number" && preset.replica_count > 0) {
    specs.push(`Реплик: ${preset.replica_count}`);
  }
  if (typeof preset.request_per_second === "number" && preset.request_per_second > 0) {
    specs.push(`До ${preset.request_per_second} RPS`);
  }
  if (typeof preset.bandwidth === "number" && preset.bandwidth > 0) {
    specs.push(`Канал ${preset.bandwidth} Мбит/с`);
  }
  if (typeof preset.location === "string" && preset.location.trim()) {
    specs.push(`Локация: ${preset.location.trim()}`);
  }

  return specs;
}

function dbFamily(value: string): string {
  return value.trim().toLowerCase().replace(/[0-9_]+$/, "");
}

function formatPresetOption(
  kind: InfraCategoryChoice,
  preset: GenericPreset,
): SelectOption {
  if (kind === "network_drive") {
    const unit = String(preset.type || "nvme").toUpperCase();
    return {
      value: String(preset.id),
      label: `${preset.min ?? 10}–${preset.max ?? 1000} ГБ ${unit}`,
      badge: `${money(preset.retailPrice)}/ГБ`,
    };
  }
  if (kind === "router" && !preset.description_short) {
    const ramGb = Math.max(1, Math.round(Number(preset.ram || 1024) / 1024));
    return {
      value: String(preset.id),
      label: `${preset.cpu ?? 1} vCPU · ${ramGb} ГБ`,
      meta: preset.location || undefined,
      badge: money(preset.retailPrice),
    };
  }
  const base =
    preset.description_short || preset.description || `Тариф #${preset.id}`;
  return {
    value: String(preset.id),
    label: base,
    meta:
      preset.location && !base.includes(preset.location)
        ? preset.location
        : undefined,
    badge: money(preset.retailPrice),
  };
}

export function InfraOrderForm({
  s3Buckets,
  done,
}: {
  s3Buckets: Service[];
  done: (instantCreated: boolean) => Promise<void>;
}) {
  const [kind, setKind] = useState<InfraCategoryChoice>("database");
  const [name, setName] = useState("app-infra-1");
  const [catalog, setCatalog] = useState<Record<string, unknown> | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(
    () => Boolean(API_CATEGORY_MAP["database"]),
  );
  const [presetId, setPresetId] = useState<number>(0);

  const [dbType, setDbType] = useState("postgres16");
  const [bucketType, setBucketType] = useState<"private" | "public">("private");
  const [k8sVersion, setK8sVersion] = useState("1.30");
  const [networkDriver, setNetworkDriver] = useState("cilium");
  const [workerCount, setWorkerCount] = useState(1);
  const [balancerAlgo, setBalancerAlgo] = useState<"roundrobin" | "leastconn">("roundrobin");
  const [balancerProto, setBalancerProto] = useState<"http" | "http2" | "https" | "tcp">("http");
  const [balancerPort, setBalancerPort] = useState(80);
  const [driveSizeGb, setDriveSizeGb] = useState(10);
  const [storageServiceId, setStorageServiceId] = useState(s3Buckets[0]?.id || "");
  const [originHost, setOriginHost] = useState("");
  const [vpcLocation, setVpcLocation] = useState("ru-1");
  const [subnetV4, setSubnetV4] = useState("10.0.0.0/24");
  const [availabilityZone, setAvailabilityZone] = useState("msk-1");
  const [isDdosGuard, setIsDdosGuard] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [requestKey, setRequestKey] = useState(() => clientUuid());

  useEffect(() => {
    const apiCat = API_CATEGORY_MAP[kind];
    setError("");
    setCatalog(null);
    setRequestKey(clientUuid());
    if (!apiCat) {
      setCatalogLoading(false);
      return;
    }
    let active = true;
    setCatalogLoading(true);
    void api(`/api/catalog?category=${apiCat}`)
      .then((data) => {
        if (!active || !data) return;
        setCatalog(data);
        const presets = Array.isArray(data.presets)
          ? (data.presets as GenericPreset[])
          : [];
        if (kind === "database" && Array.isArray(data.types) && data.types[0]) {
          const types = data.types as Array<{ type: string }>;
          const preferred =
            types.find((t) => t.type === "postgres16") ??
            types.find((t) => t.type.startsWith("postgres")) ??
            types[0];
          const firstType = String(preferred.type);
          setDbType(firstType);
          const fam = dbFamily(firstType);
          const match =
            presets.find(
              (p) => !p.type || dbFamily(String(p.type)) === fam,
            ) ?? presets[0];
          if (match) setPresetId(match.id);
        } else if (presets[0]) {
          setPresetId(presets[0].id);
          if (kind === "network_drive" && presets[0].min) {
            setDriveSizeGb(Number(presets[0].min));
          }
        }
        if (kind === "k8s") {
          const versions = Array.isArray(data.versions) ? (data.versions as string[]) : [];
          const drivers = Array.isArray(data.networkDrivers)
            ? (data.networkDrivers as string[])
            : [];
          if (versions[0]) setK8sVersion(versions[0]);
          if (drivers[0]) setNetworkDriver(drivers[0]);
        }
      })
      .catch((err) => {
        if (active) {
          setError((err as Error).message || "Не удалось загрузить тарифы.");
        }
      })
      .finally(() => {
        if (active) setCatalogLoading(false);
      });
    return () => {
      active = false;
    };
  }, [kind]);

  const rawPresets = Array.isArray(catalog?.presets)
    ? (catalog.presets as GenericPreset[])
    : [];
  const filteredPresets =
    kind === "database"
      ? rawPresets.filter(
          (p) => !p.type || dbFamily(String(p.type)) === dbFamily(dbType),
        )
      : rawPresets;
  const activePreset =
    filteredPresets.find((p) => p.id === presetId) ?? filteredPresets[0];
  const presetDescription =
    activePreset?.description?.trim() ||
    activePreset?.description_short?.trim() ||
    "";
  const presetSpecs = buildPresetSpecs(kind, activePreset);

  const isFreeResource = kind === "vpc" || kind === "firewall";
  const estimatedPrice = isFreeResource
    ? 0
    : kind === "floating_ip"
      ? isDdosGuard
        ? 300
        : 180
      : kind === "network_drive" && activePreset
        ? Math.ceil(activePreset.retailPrice * driveSizeGb)
        : kind === "k8s" && activePreset
          ? activePreset.retailPrice * (1 + workerCount)
          : activePreset?.retailPrice;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (isFreeResource) {
        await api("/api/infra/resources", {
          kind,
          name,
          ...(kind === "vpc" ? { location: vpcLocation, subnetV4 } : {}),
        });
        await done(true);
        return;
      }

      await api("/api/orders", {
        kind,
        name,
        requestKey,
        ...(activePreset ? { presetId: activePreset.id } : {}),
        ...(kind === "database" ? { dbType } : {}),
        ...(kind === "s3" ? { bucketType } : {}),
        ...(kind === "k8s"
          ? {
              k8sVersion,
              networkDriver,
              workerPresetId: activePreset?.id,
              workerCount,
            }
          : {}),
        ...(kind === "balancer"
          ? { algo: balancerAlgo, proto: balancerProto, port: Number(balancerPort) }
          : {}),
        ...(kind === "network_drive" ? { sizeGb: Number(driveSizeGb) } : {}),
        ...(kind === "cdn"
          ? storageServiceId
            ? { storageServiceId }
            : { originHost }
          : {}),
        ...(kind === "floating_ip" ? { availabilityZone, isDdosGuard } : {}),
      });
      await done(false);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  function handleKindChange(nextKind: InfraCategoryChoice) {
    setKind(nextKind);
    setCatalog(null);
    setError("");
    setCatalogLoading(Boolean(API_CATEGORY_MAP[nextKind]));
  }

  return (
    <form className="purchase-form" onSubmit={submit}>
      <SelectField
        label="Тип сервиса"
        value={kind}
        onChange={(next) => handleKindChange(next as InfraCategoryChoice)}
        options={OPTIONS.map((opt) => ({
          value: opt.id,
          label: opt.label.replace(" (бесплатно)", ""),
          badge: opt.id === "vpc" || opt.id === "firewall" ? "Бесплатно" : undefined,
        }))}
      />

      <div className="infra-info-box">
        <Info size={16} />
        <span>{INFRA_DESCRIPTIONS[kind]}</span>
      </div>

      {kind !== "floating_ip" && (
        <label className="field">
          Название ресурса
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            minLength={2}
            maxLength={48}
          />
        </label>
      )}

      {kind === "database" && Array.isArray(catalog?.types) && (
        <SelectField
          label="Движок СУБД"
          value={dbType}
          onChange={(nextType) => {
            setDbType(nextType);
            const fam = dbFamily(nextType);
            const first =
              rawPresets.find(
                (p) => !p.type || dbFamily(String(p.type)) === fam,
              ) ?? rawPresets[0];
            if (first) setPresetId(first.id);
          }}
          options={(
            catalog.types as Array<{
              type: string;
              name: string;
              version: string;
            }>
          ).map((t) => ({
            value: t.type,
            label: `${t.name} ${t.version}`.trim(),
            meta: t.type,
          }))}
        />
      )}

      {kind === "s3" && (
        <SelectField
          label="Доступ к бакету"
          value={bucketType}
          onChange={(next) =>
            setBucketType(next === "public" ? "public" : "private")
          }
          options={[
            { value: "private", label: "Приватный", meta: "Доступ только по ключам S3" },
            { value: "public", label: "Публичный", meta: "Открытый доступ на чтение" },
          ]}
        />
      )}

      {kind === "k8s" && (
        <>
          <div className="form-two">
            <SelectField
              label="Версия Kubernetes"
              value={k8sVersion}
              onChange={setK8sVersion}
              options={(
                (catalog?.versions as string[] | undefined) ?? ["1.30"]
              ).map((v) => ({ value: v, label: v }))}
            />
            <SelectField
              label="CNI-драйвер"
              value={networkDriver}
              onChange={setNetworkDriver}
              options={(
                (catalog?.networkDrivers as string[] | undefined) ?? ["cilium"]
              ).map((d) => ({ value: d, label: d }))}
            />
          </div>
          <label className="field">
            Количество worker-нод
            <input
              type="number"
              min={1}
              max={20}
              value={workerCount}
              onChange={(e) => setWorkerCount(Number(e.target.value))}
              required
            />
          </label>
        </>
      )}

      {kind === "balancer" && (
        <>
          <SelectField
            label="Алгоритм балансировки"
            value={balancerAlgo}
            onChange={(next) =>
              setBalancerAlgo(next === "leastconn" ? "leastconn" : "roundrobin")
            }
            options={[
              { value: "roundrobin", label: "Round Robin" },
              { value: "leastconn", label: "Least Connections" },
            ]}
          />
          <div className="form-two">
            <SelectField
              label="Протокол"
              value={balancerProto}
              onChange={(next) =>
                setBalancerProto(next as typeof balancerProto)
              }
              options={[
                { value: "http", label: "HTTP" },
                { value: "http2", label: "HTTP/2" },
                { value: "https", label: "HTTPS" },
                { value: "tcp", label: "TCP" },
              ]}
            />
            <label className="field">
              Порт
              <input
                type="number"
                min={1}
                max={65535}
                value={balancerPort}
                onChange={(e) => setBalancerPort(Number(e.target.value))}
              />
            </label>
          </div>
        </>
      )}

      {kind === "network_drive" && (
        <label className="field">
          Объём диска, ГБ
          <input
            type="number"
            min={Number(activePreset?.min || 10)}
            max={Number(activePreset?.max || 10000)}
            step={Number(activePreset?.step || 10)}
            value={driveSizeGb}
            onChange={(e) => setDriveSizeGb(Number(e.target.value))}
            required
          />
        </label>
      )}

      {kind === "cdn" && (
        <>
          {s3Buckets.length > 0 && (
            <SelectField
              label="Источник S3 (или укажите сервер ниже)"
              value={storageServiceId}
              onChange={setStorageServiceId}
              options={[
                { value: "", label: "Внешний origin-сервер" },
                ...s3Buckets.map((b) => ({
                  value: b.id,
                  label: b.name,
                  meta: b.address,
                })),
              ]}
            />
          )}
          {!storageServiceId && (
            <label className="field">
              Origin домен или IP
              <input
                value={originHost}
                onChange={(e) => setOriginHost(e.target.value)}
                placeholder="origin.example.ru"
                required
              />
            </label>
          )}
        </>
      )}

      {kind === "floating_ip" && (
        <>
          <SelectField
            label="Зона доступности"
            value={availabilityZone}
            onChange={setAvailabilityZone}
            options={["msk-1", "spb-1", "spb-3", "ams-1", "fra-1", "ala-1"].map(
              (z) => ({ value: z, label: z }),
            )}
          />
          <label className="checkbox-field">
            <input
              type="checkbox"
              checked={isDdosGuard}
              onChange={(e) => setIsDdosGuard(e.target.checked)}
            />
            <span>Защита от DDoS L3/L4</span>
          </label>
        </>
      )}

      {kind === "vpc" && (
        <div className="form-two">
          <SelectField
            label="Локация"
            value={vpcLocation}
            onChange={setVpcLocation}
            options={[
              { value: "ru-1", label: "Москва (ru-1)" },
              { value: "ru-2", label: "Санкт-Петербург (ru-2)" },
              { value: "pl-1", label: "Польша (pl-1)" },
              { value: "nl-1", label: "Нидерланды (nl-1)" },
            ]}
          />
          <label className="field">
            Подсеть CIDR (RFC1918)
            <input
              value={subnetV4}
              onChange={(e) => setSubnetV4(e.target.value)}
              placeholder="10.0.0.0/24"
              required
            />
          </label>
        </div>
      )}

      {API_CATEGORY_MAP[kind] &&
        (filteredPresets.length > 0 ? (
          <>
            <SelectField
              label="Тариф"
              value={String(activePreset?.id ?? "")}
              onChange={(next) => setPresetId(Number(next))}
              options={filteredPresets.map((p) => formatPresetOption(kind, p))}
            />
            {(presetDescription || presetSpecs.length > 0) && (
              <div className="infra-preset-box">
                {presetDescription && (
                  <p className="infra-preset-desc">{presetDescription}</p>
                )}
                {presetSpecs.length > 0 && (
                  <div className="infra-spec-list">
                    {presetSpecs.map((spec) => (
                      <span key={spec} className="infra-spec-chip">
                        {spec}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <label className="field">
            Тариф
            <input
              readOnly
              value={
                catalogLoading
                  ? "Загружаем доступные тарифы…"
                  : error
                    ? "Не удалось загрузить тарифы. Попробуйте обновить страницу."
                    : "Для выбранной конфигурации пока нет доступных тарифов."
              }
            />
          </label>
        ))}

      <div className="order-summary">
        <span>{isFreeResource ? "Стоимость" : "Предварительно к оплате"}</span>
        <strong>
          {estimatedPrice !== undefined ? money(estimatedPrice) : "—"}
          {!isFreeResource && <small> / мес.</small>}
        </strong>
      </div>

      {!isFreeResource && (
        <p className="secure-note">
          <ShieldCheck size={17} /> Заказ сохранится в разделе «Заказы» для оплаты
          с баланса или картой.
        </p>
      )}

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <button
        className="button button-accent full"
        type="submit"
        disabled={
          busy ||
          Boolean(API_CATEGORY_MAP[kind] && !activePreset)
        }
      >
        {busy && <LoaderCircle size={18} className="spin" />}
        <Plus size={16} />
        {isFreeResource ? "Создать сейчас" : "Сохранить заказ"}
      </button>
    </form>
  );
}

