import fs from "fs";
import path from "path";

const SAVE_VERSION = 1;
const DATA_BASENAME = "data.json";

/**
 * Paketli KobiServer.exe: EXE'nin oldugu klasor/kobisave
 * Gelistirme: calisma dizini/kobisave
 */
export function getKobisaveDir() {
  const envDir = String(process.env.KOBISAVE_DIR || "").trim();
  if (envDir) return envDir;
  const base = process.pkg ? path.dirname(process.execPath) : process.cwd();
  return path.join(base, "kobisave");
}

export function getSaveFilePath() {
  return path.join(getKobisaveDir(), DATA_BASENAME);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function isPlainObject(x) {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

/** IP -> gorunen ad (admin); anahtarlar normalizeClientIp ile uyumlu string */
export function sanitizeUserIpLabels(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const ip = String(k ?? "").trim().slice(0, 45);
    if (!ip) continue;
    const label = String(v ?? "").trim().slice(0, 22);
    if (!label) continue;
    out[ip] = label;
    if (Object.keys(out).length >= 500) break;
  }
  return out;
}

const MAX_ANNOUNCEMENTS_PERSIST = 20;

function normalizePublishTimePersist(raw) {
  const s = String(raw ?? "").trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return "09:00";
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return "09:00";
  if (h < 0 || h > 23 || min < 0 || min > 59) return "09:00";
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function sanitizeAnnouncements(arr) {
  if (!Array.isArray(arr)) return null;
  return arr
    .filter((a) => a && typeof a === "object")
    .map((a) => ({
      id: Number(a.id),
      title: `${a.title ?? ""}`.trim(),
      message: `${a.message ?? ""}`.trim(),
      createdAt: `${a.createdAt ?? new Date().toISOString()}`,
      author: `${a.author ?? "admin"}`,
      popupSeconds: Number.isFinite(Number(a.popupSeconds))
        ? Math.max(2, Math.min(3600, Math.floor(Number(a.popupSeconds))))
        : 6,
      publishTime: normalizePublishTimePersist(a.publishTime),
      ...(a.updatedAt ? { updatedAt: `${a.updatedAt}` } : {})
    }))
    .filter((a) => Number.isFinite(a.id) && a.title && a.message)
    .slice(0, MAX_ANNOUNCEMENTS_PERSIST);
}

function sanitizeVehicles(arr) {
  if (!Array.isArray(arr)) return null;
  const allowed = ["Benzin", "Mazot", "LPG"];
  return arr
    .filter((v) => v && typeof v === "object")
    .map((v) => {
      function parseFuelPct(raw) {
        if (typeof raw === "string" && raw.endsWith("%")) {
          const n = Number(raw.replace("%", "").trim());
          return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
        }
        const n = Number(raw);
        return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
      }
      const fuel = parseFuelPct(v.fuel);
      const fuelLpg = parseFuelPct(v.fuelLpg);
      const ft = Array.isArray(v.fuelTypes) ? v.fuelTypes.map((x) => `${x}`.trim()).filter((x) => allowed.includes(x)) : [];
      let inspectionDate = `${v.inspectionDate ?? ""}`.trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(inspectionDate)) inspectionDate = "";
      return {
        id: Number(v.id),
        plate: `${v.plate ?? ""}`.trim().toUpperCase(),
        km: Number.isFinite(Number(v.km)) ? Number(v.km) : 0,
        fuel,
        fuelLpg,
        fuelTypes: ft,
        imageUrl: `${v.imageUrl ?? ""}`.trim().slice(0, 800_000),
        inspectionDate,
        updatedAt: `${v.updatedAt ?? new Date().toISOString()}`
      };
    })
    .filter((v) => Number.isFinite(v.id) && v.plate)
    .slice(0, 4);
}

function normalizeQuickAppsSlotCount(raw) {
  const n = Number(raw);
  return n === 9 ? 9 : 6;
}

function sanitizeQuickAppsConfig(obj, fallback) {
  const fb = isPlainObject(fallback) ? fallback : { title: "Uygulamalar", slotCount: 6 };
  const src = isPlainObject(obj) ? obj : {};
  return {
    title: `${src.title ?? fb.title ?? "Uygulamalar"}`.trim().slice(0, 80) || "Uygulamalar",
    slotCount: normalizeQuickAppsSlotCount(src.slotCount ?? fb.slotCount)
  };
}

function sanitizeQuickAppsItems(arr, slotCount) {
  const maxSlots = normalizeQuickAppsSlotCount(slotCount);
  if (!Array.isArray(arr)) return [];
  const used = new Set();
  const out = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const slot = Number(item.slot);
    if (!Number.isFinite(slot) || slot < 0 || slot >= maxSlots || used.has(slot)) continue;
    const url = `${item.url ?? ""}`.trim().slice(0, 2000);
    const logoUrl = `${item.logoUrl ?? ""}`.trim().slice(0, 800_000);
    if (!url && !logoUrl) continue;
    let safeUrl = "";
    if (url) {
      try {
        const u = new URL(url);
        if (u.protocol === "http:" || u.protocol === "https:") safeUrl = u.href.slice(0, 2000);
      } catch {
        safeUrl = "";
      }
    }
    if (!safeUrl && !logoUrl) continue;
    used.add(slot);
    out.push({
      id: Number.isFinite(Number(item.id)) ? Number(item.id) : Date.now() + slot,
      slot,
      label: `${item.label ?? ""}`.trim().slice(0, 40),
      url: safeUrl,
      logoUrl,
      updatedAt: `${item.updatedAt ?? new Date().toISOString()}`
    });
  }
  return out.sort((a, b) => a.slot - b.slot);
}

function sanitizeCompanies(arr) {
  if (!Array.isArray(arr)) return null;
  return arr
    .filter((c) => c && typeof c === "object")
    .map((c) => ({
      id: Number(c.id),
      name: `${c.name ?? ""}`.trim().slice(0, 120),
      color: /^#[0-9A-Fa-f]{6}$/.test(`${c.color || ""}`.trim())
        ? `${c.color}`.trim().toLowerCase()
        : "#2563eb",
      description: `${c.description ?? ""}`.trim().slice(0, 2000),
      order: Number.isFinite(Number(c.order)) ? Number(c.order) : 0,
      updatedAt: `${c.updatedAt ?? new Date().toISOString()}`
    }))
    .filter((c) => Number.isFinite(c.id) && c.name)
    .slice(0, 40);
}

const POPUP_STYLES = ["white", "amber", "orange", "cyan", "rose", "green"];

const USER_TICKER_TEXT_MAX = 77;
const USER_TICKER_COLOR_KEYS = ["blue", "red", "green", "orange", "purple", "teal", "rose", "slate"];
const USER_PANEL_KEYS = ["rates", "meal", "firms", "vehicles", "quickapps"];

/** index.js WINDOW_TITLE_MAX ile aynı */
const WINDOW_TITLE_MAX = 25;

function sanitizeAppSettings(obj, fallback) {
  if (!isPlainObject(obj)) return { ...fallback };
  const ps = String(obj.announcementPopupStyle ?? "white")
    .trim()
    .toLowerCase();
  const popupStyle = POPUP_STYLES.includes(ps) ? ps : fallback.announcementPopupStyle ?? "white";
  const tc = String(obj.userTickerColor ?? fallback.userTickerColor ?? "blue")
    .trim()
    .toLowerCase();
  const tickerColor = USER_TICKER_COLOR_KEYS.includes(tc) ? tc : "blue";
  const nextPanelOrderRaw = Array.isArray(obj.userPanelOrder)
    ? obj.userPanelOrder
    : Array.isArray(fallback.userPanelOrder)
      ? fallback.userPanelOrder
      : USER_PANEL_KEYS;
  const panelOrder = [];
  for (const k of nextPanelOrderRaw) {
    const n = String(k ?? "").trim().toLowerCase();
    if (!USER_PANEL_KEYS.includes(n)) continue;
    if (panelOrder.includes(n)) continue;
    panelOrder.push(n);
  }
  for (const k of USER_PANEL_KEYS) {
    if (!panelOrder.includes(k)) panelOrder.push(k);
  }
  return {
    title: `${obj.title ?? fallback.title}`.trim().slice(0, WINDOW_TITLE_MAX) || fallback.title,
    logoUrl: `${obj.logoUrl ?? fallback.logoUrl}`.trim(),
    firmsIntro: `${obj.firmsIntro ?? fallback.firmsIntro}`.trim().slice(0, 2000),
    firmsTitle: `${obj.firmsTitle ?? fallback.firmsTitle ?? ""}`.trim().slice(0, 120),
    mealInfo: `${obj.mealInfo ?? fallback.mealInfo ?? ""}`.trim().slice(0, 500),
    mealProgramJson: `${obj.mealProgramJson ?? fallback.mealProgramJson ?? ""}`.slice(0, 65536),
    announcementSoundEnabled: obj.announcementSoundEnabled !== false,
    announcementPopupStyle: popupStyle,
    userTickerText: `${obj.userTickerText ?? fallback.userTickerText ?? ""}`.trim().slice(0, USER_TICKER_TEXT_MAX),
    userTickerColor: tickerColor,
    userPanelOrder: panelOrder
  };
}

function sanitizeRateSettings(obj, fallback) {
  if (!isPlainObject(obj)) return { ...fallback };
  const p1 = obj.pair1;
  const p2 = obj.pair2;
  const next = { ...fallback };
  if (isPlainObject(p1) && p1.from && p1.to) {
    next.pair1 = { from: `${p1.from}`.toUpperCase(), to: `${p1.to}`.toUpperCase() };
  }
  if (isPlainObject(p2) && p2.from && p2.to) {
    next.pair2 = { from: `${p2.from}`.toUpperCase(), to: `${p2.to}`.toUpperCase() };
  }
  return next;
}

function sanitizeRates(obj, fallback) {
  if (!isPlainObject(obj)) return { ...fallback };
  const pairs = Array.isArray(obj.pairs) ? obj.pairs : [];
  return {
    updatedAt: `${obj.updatedAt ?? fallback.updatedAt}`,
    pairs: pairs
      .filter((p) => p && typeof p === "object")
      .map((p) => ({
        from: `${p.from ?? ""}`,
        to: `${p.to ?? ""}`,
        value: `${p.value ?? "-"}`
      }))
  };
}

/**
 * Dosyadan okunup dogrulanmis state; dosya yoksa veya hata varsa null
 */
export function loadPersistedState(filePath, defaults) {
  try {
    if (!fs.existsSync(filePath)) {
      console.log(`Kobisave: ilk calistirma, ${filePath} olusturulacak.`);
      return null;
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const data = JSON.parse(raw);
    if (!isPlainObject(data)) return null;

    const ann = sanitizeAnnouncements(data.announcements);
    const veh = sanitizeVehicles(data.vehicles);
    const comp = sanitizeCompanies(data.companies);
    const qaConfig = sanitizeQuickAppsConfig(data.quickAppsConfig, defaults.quickAppsConfig);
    const qaItems = sanitizeQuickAppsItems(data.quickApps, qaConfig.slotCount);
    const app = sanitizeAppSettings(data.appSettings, defaults.appSettings);
    const rs = sanitizeRateSettings(data.rateSettings, defaults.rateSettings);
    const rt = sanitizeRates(data.rates, defaults.rates);
    const ipLabels = sanitizeUserIpLabels(data.userIpLabels ?? defaults.userIpLabels ?? {});

    return {
      announcements: ann && ann.length ? ann : structuredClone(defaults.announcements),
      vehicles: veh && veh.length ? veh : structuredClone(defaults.vehicles),
      companies: comp && comp.length ? comp : structuredClone(defaults.companies),
      quickAppsConfig: qaConfig,
      quickApps: qaItems,
      appSettings: app,
      rateSettings: rs,
      rates: rt,
      userIpLabels: ipLabels
    };
  } catch (e) {
    console.error("Kobisave okunamadi (varsayilan veri kullanilacak):", e.message);
    return null;
  }
}

export function savePersistedState(filePath, state) {
  const dir = path.dirname(filePath);
  ensureDir(dir);
  const payload = {
    version: SAVE_VERSION,
    savedAt: new Date().toISOString(),
    announcements: state.announcements,
    vehicles: state.vehicles,
    companies: state.companies,
    quickAppsConfig: state.quickAppsConfig,
    quickApps: state.quickApps,
    appSettings: state.appSettings,
    rateSettings: state.rateSettings,
    rates: state.rates,
    userIpLabels: state.userIpLabels
  };
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

export function createDebouncedSaver(filePath, getState, delayMs = 400) {
  let timer = null;

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    try {
      savePersistedState(filePath, getState());
    } catch (e) {
      console.error("Kobisave yazilamadi:", e.message);
    }
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      try {
        savePersistedState(filePath, getState());
      } catch (e) {
        console.error("Kobisave yazilamadi:", e.message);
      }
    }, delayMs);
  }

  return { schedule, flush };
}
