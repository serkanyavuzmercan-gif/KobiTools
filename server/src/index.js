import fs from "fs";
import path from "path";
import express from "express";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import {
  createDebouncedSaver,
  getSaveFilePath,
  loadPersistedState,
  sanitizeUserIpLabels
} from "./persist.js";
import { getUserUpdateExePath, readUserUpdateMeta, stageUserUpdateFromFile } from "./userUpdate.js";

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: { origin: "*" },
  /** Araç resmi data URL (base64) yayınları için */
  maxHttpBufferSize: 1e7
});

function getListenPort() {
  const raw = process.env.PORT;
  if (raw === undefined || raw === null || String(raw).trim() === "") return 4000;
  const n = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(n) || n < 1 || n > 65535) {
    console.warn(`PORT gecersiz (${String(raw)}), 4000 kullaniliyor.`);
    return 4000;
  }
  return n;
}

const PORT = getListenPort();
const ADMIN_APP_KEY = process.env.ADMIN_APP_KEY || "kobi-admin-local-key";
const USER_APP_KEY = process.env.USER_APP_KEY || "kobi-user-local-key";

/** socket.id -> { since, clientIp, hostname } — yalnizca listelenen (sessiz olmayan) kullanici baglantilari */
const userSessions = new Map();
/** Ayni IP ile yeniden baglanana kadar: cevrimdisi kullanici (admin listesinde kalir) */
const offlinePeersByIp = new Map();

function normalizeClientIp(raw) {
  if (raw === undefined || raw === null) return "";
  let s = String(raw).trim();
  if (s.startsWith("::ffff:")) s = s.slice(7);
  if (s === "::1") s = "127.0.0.1";
  return s.slice(0, 45);
}

function getClientIpFromSocket(socket) {
  try {
    const fwd = socket.handshake?.headers?.["x-forwarded-for"];
    if (typeof fwd === "string" && fwd.trim()) {
      return normalizeClientIp(fwd.split(",")[0]);
    }
    const a =
      socket.handshake?.address ||
      socket.conn?.remoteAddress ||
      socket.request?.connection?.remoteAddress ||
      "";
    return normalizeClientIp(a);
  } catch {
    return "";
  }
}

function getUserSessionsList() {
  const online = Array.from(userSessions.entries())
    .map(([id, v]) => {
      const ip = v.clientIp || "";
      const label = ip && userIpLabels[ip] ? userIpLabels[ip] : "";
      return {
        id,
        since: v.since,
        clientIp: ip,
        hostname: v.hostname || "",
        label,
        online: true
      };
    })
    .sort((a, b) => a.since.localeCompare(b.since));

  const onlineIps = new Set(online.map((r) => r.clientIp).filter(Boolean));

  const offline = [];
  for (const rec of offlinePeersByIp.values()) {
    const ip = rec.clientIp || "";
    if (!ip || onlineIps.has(ip)) continue;
    offline.push({
      id: `offline:${ip}`,
      since: rec.since,
      disconnectedAt: rec.disconnectedAt,
      clientIp: ip,
      hostname: rec.hostname || "",
      label: ip && userIpLabels[ip] ? userIpLabels[ip] : "",
      online: false
    });
  }
  offline.sort((a, b) => String(b.disconnectedAt).localeCompare(String(a.disconnectedAt)));

  const merged = [...online, ...offline];
  return merged.map((s, i) => ({
    order: i + 1,
    id: s.id,
    since: s.since,
    disconnectedAt: s.disconnectedAt ?? null,
    clientIp: s.clientIp,
    hostname: s.hostname,
    label: s.label,
    online: s.online !== false
  }));
}

function emitUserSessionsToAdmins() {
  io.to("admins").emit("user-sessions:update", getUserSessionsList());
}

function registerUserSession(socket, clientIp, silent) {
  const ip = normalizeClientIp(clientIp);
  if (ip) {
    offlinePeersByIp.delete(ip);
    for (const [sid, v] of userSessions.entries()) {
      if (normalizeClientIp(v.clientIp) === ip && sid !== socket.id) {
        userSessions.delete(sid);
      }
    }
  }
  userSessions.set(socket.id, {
    since: new Date().toISOString(),
    clientIp: ip,
    hostname: "",
    silent: Boolean(silent)
  });
  emitUserSessionsToAdmins();
}

function emitAdminPresenceToUsers() {
  let adminCount = 0;
  for (const s of io.sockets.sockets.values()) {
    if (s.data?.role === "admin") adminCount += 1;
  }
  io.to("users").emit("server:admin-presence", { online: adminCount > 0, count: adminCount });
}

io.use((socket, next) => {
  const auth = socket.handshake.auth || {};
  const clientType = auth.clientType;
  const appKey = auth.appKey;
  const silent = Boolean(auth.silent);

  socket.data.role = "guest";

  if (clientType === "admin" && appKey === ADMIN_APP_KEY) {
    socket.join("admins");
    socket.data.role = "admin";
    return next();
  }
  if (clientType === "user" && appKey === USER_APP_KEY) {
    socket.join("users");
    socket.data.role = "user";
    registerUserSession(socket, getClientIpFromSocket(socket), silent);
    return next();
  }
  return next();
});

app.use(cors());
/** Araç resmi data URL (base64) için */
app.use(express.json({ limit: "6mb" }));

const DEFAULT_ANNOUNCEMENTS = [
  {
    id: 1,
    title: "Hos geldiniz",
    message: "Sisteme giris yaptiniz.",
    createdAt: new Date().toISOString(),
    author: "admin",
    popupSeconds: 6,
    publishTime: "09:00"
  }
];

const DEFAULT_VEHICLES = [
  {
    id: 1,
    plate: "34 ABC 001",
    km: 125430,
    fuel: 65,
    fuelTypes: ["Benzin"],
    imageUrl: "https://picsum.photos/seed/arac1/120/80",
    inspectionDate: "",
    updatedAt: new Date().toISOString()
  },
  {
    id: 2,
    plate: "34 ABC 002",
    km: 84420,
    fuel: 40,
    fuelTypes: ["Mazot"],
    imageUrl: "https://picsum.photos/seed/arac2/120/80",
    inspectionDate: "",
    updatedAt: new Date().toISOString()
  }
];

const DEFAULT_RATE_SETTINGS = {
  pair1: { from: "USD", to: "TRY" },
  pair2: { from: "EUR", to: "TRY" }
};

/** Anlik bildirim popup renk sablonu (admin secimi, tum istemcilere yayinlanir) */
const ANNOUNCEMENT_POPUP_STYLES = ["white", "amber", "orange", "cyan", "rose", "green"];

function normalizeAnnouncementPopupStyle(raw) {
  const s = String(raw ?? "white")
    .trim()
    .toLowerCase();
  return ANNOUNCEMENT_POPUP_STYLES.includes(s) ? s : "white";
}

/** Pencere başlığı (admin) — istemci ile aynı üst sınır */
const WINDOW_TITLE_MAX = 25;

const USER_PANEL_KEYS = ["rates", "meal", "firms", "vehicles", "quickapps"];
const DEFAULT_USER_PANEL_ORDER = [...USER_PANEL_KEYS];

const DEFAULT_APP_SETTINGS = {
  title: "KobiTools",
  /** Bos: istemci yerel kobi-brand.png kullanir */
  logoUrl: "",
  firmsIntro: "",
  /** Bos ise istemci "Firmalar" yazar */
  firmsTitle: "",
  /** Kullanici: yemek bilgisi (tek satir, kisa) */
  mealInfo: "",
  /** Aylik YemekListe JSON (program/yil/ay/gunler); bos ise sadece mealInfo */
  mealProgramJson: "",
  /** Bildirimde ses (kullanici istemcisi) */
  announcementSoundEnabled: true,
  /** Bildirim penceresi renk sablonu */
  announcementPopupStyle: "white",
  /** Kullanici alt bandi kayan metin (max 77) */
  userTickerText: "",
  /** 8 sabit renk anahtarindan biri */
  userTickerColor: "blue",
  /** User ekraninda (baslik/duyuru haric) panel sira ayari */
  userPanelOrder: [...DEFAULT_USER_PANEL_ORDER]
};

const USER_TICKER_TEXT_MAX = 77;
const USER_TICKER_COLORS = ["blue", "red", "green", "orange", "purple", "teal", "rose", "slate"];

function normalizeUserTickerColor(raw) {
  const s = String(raw ?? "blue")
    .trim()
    .toLowerCase();
  return USER_TICKER_COLORS.includes(s) ? s : "blue";
}

function normalizeUserPanelOrder(raw) {
  const input = Array.isArray(raw) ? raw : [];
  const picked = [];
  for (const key of input) {
    const k = String(key ?? "").trim().toLowerCase();
    if (!USER_PANEL_KEYS.includes(k)) continue;
    if (picked.includes(k)) continue;
    picked.push(k);
  }
  for (const k of DEFAULT_USER_PANEL_ORDER) {
    if (!picked.includes(k)) picked.push(k);
  }
  return picked;
}

/** Zamanlanmis bildirimler: en fazla bu kadar kayit */
const MAX_SCHEDULED_NOTIFICATIONS = 20;

const DEFAULT_COMPANIES = [
  {
    id: 1,
    name: "Örnek Not",
    color: "#2563eb",
    description: "Bu alana admin aciklama yazar; kullanici fare ile uzerine gelince gorur.",
    order: 0,
    updatedAt: new Date().toISOString()
  }
];

const DEFAULT_QUICK_APPS_CONFIG = {
  title: "Uygulamalar",
  slotCount: 6
};

const PERSIST_DEFAULTS = {
  announcements: DEFAULT_ANNOUNCEMENTS,
  vehicles: DEFAULT_VEHICLES,
  companies: DEFAULT_COMPANIES,
  quickAppsConfig: DEFAULT_QUICK_APPS_CONFIG,
  quickApps: [],
  appSettings: DEFAULT_APP_SETTINGS,
  rateSettings: DEFAULT_RATE_SETTINGS,
  rates: { updatedAt: new Date().toISOString(), pairs: [] },
  userIpLabels: {}
};

function normalizeQuickAppsSlotCount(raw) {
  const n = Number(raw);
  return n === 9 ? 9 : 6;
}

function sanitizeQuickAppsItem(raw, slotCount) {
  const maxSlots = normalizeQuickAppsSlotCount(slotCount);
  if (!raw || typeof raw !== "object") return null;
  const slot = Number(raw.slot);
  if (!Number.isFinite(slot) || slot < 0 || slot >= maxSlots) return null;
  const url = `${raw.url ?? ""}`.trim().slice(0, 2000);
  const logoUrl = `${raw.logoUrl ?? ""}`.trim().slice(0, 800_000);
  if (!url && !logoUrl) return null;
  let safeUrl = "";
  if (url) {
    try {
      const u = new URL(url);
      if (u.protocol === "http:" || u.protocol === "https:") safeUrl = u.href.slice(0, 2000);
    } catch {
      safeUrl = "";
    }
  }
  if (!safeUrl && !logoUrl) return null;
  const id = Number(raw.id);
  return {
    id: Number.isFinite(id) ? id : Date.now() + slot,
    slot,
    label: `${raw.label ?? ""}`.trim().slice(0, 40),
    url: safeUrl,
    logoUrl,
    updatedAt: new Date().toISOString()
  };
}

function sanitizeQuickAppsList(arr, slotCount) {
  const maxSlots = normalizeQuickAppsSlotCount(slotCount);
  if (!Array.isArray(arr)) return [];
  const used = new Set();
  const out = [];
  for (const item of arr) {
    const next = sanitizeQuickAppsItem(item, maxSlots);
    if (!next || used.has(next.slot)) continue;
    used.add(next.slot);
    out.push(next);
  }
  return out.sort((a, b) => a.slot - b.slot);
}

function normalizeQuickAppsConfig(raw) {
  const title = `${raw?.title ?? DEFAULT_QUICK_APPS_CONFIG.title}`.trim().slice(0, 80);
  return {
    title: title || DEFAULT_QUICK_APPS_CONFIG.title,
    slotCount: normalizeQuickAppsSlotCount(raw?.slotCount)
  };
}

function publicQuickAppsPayload() {
  const config = normalizeQuickAppsConfig(quickAppsConfig);
  return {
    title: config.title,
    slotCount: config.slotCount,
    items: sanitizeQuickAppsList(quickApps, config.slotCount)
  };
}

function emitQuickAppsUpdate() {
  io.emit("quick-apps:update", publicQuickAppsPayload());
}

const SAVE_FILE = getSaveFilePath();
const loaded = loadPersistedState(SAVE_FILE, PERSIST_DEFAULTS);

let announcements = loaded ? loaded.announcements : structuredClone(DEFAULT_ANNOUNCEMENTS);
let vehicles = loaded ? loaded.vehicles : structuredClone(DEFAULT_VEHICLES);
let rates = loaded ? loaded.rates : { ...PERSIST_DEFAULTS.rates };
let rateSettings = loaded ? loaded.rateSettings : { ...DEFAULT_RATE_SETTINGS, pair1: { ...DEFAULT_RATE_SETTINGS.pair1 }, pair2: { ...DEFAULT_RATE_SETTINGS.pair2 } };
let appSettings = loaded
  ? { ...DEFAULT_APP_SETTINGS, ...loaded.appSettings }
  : { ...DEFAULT_APP_SETTINGS };
appSettings.firmsTitle = `${appSettings.firmsTitle ?? ""}`.trim().slice(0, 120);
appSettings.announcementSoundEnabled = appSettings.announcementSoundEnabled !== false;
appSettings.announcementPopupStyle = normalizeAnnouncementPopupStyle(appSettings.announcementPopupStyle);
appSettings.mealInfo = `${appSettings.mealInfo ?? ""}`.trim().slice(0, 500);
appSettings.mealProgramJson = String(appSettings.mealProgramJson ?? "").slice(0, 65536);
appSettings.userTickerText = `${appSettings.userTickerText ?? ""}`.trim().slice(0, USER_TICKER_TEXT_MAX);
appSettings.userTickerColor = normalizeUserTickerColor(appSettings.userTickerColor);
appSettings.userPanelOrder = normalizeUserPanelOrder(appSettings.userPanelOrder);
/** Bildirim id -> son yayinlanan gün (YYYY-MM-DD); her gün bir kez */
const lastAnnouncementDailyEmitDay = new Map();
/** Firmalar: sirali liste; user tarafinda renk + hover aciklama */
let companies = loaded ? loaded.companies : structuredClone(DEFAULT_COMPANIES);
let quickAppsConfig = loaded
  ? normalizeQuickAppsConfig(loaded.quickAppsConfig)
  : { ...DEFAULT_QUICK_APPS_CONFIG };
let quickApps = loaded
  ? sanitizeQuickAppsList(loaded.quickApps, quickAppsConfig.slotCount)
  : [];
/** IP -> adminin verdigi gorunen ad (kalici) */
let userIpLabels = sanitizeUserIpLabels(loaded?.userIpLabels ?? {});

function getPersistSnapshot() {
  return {
    announcements,
    vehicles,
    companies,
    quickAppsConfig: normalizeQuickAppsConfig(quickAppsConfig),
    quickApps: sanitizeQuickAppsList(quickApps, quickAppsConfig.slotCount),
    appSettings,
    rateSettings,
    rates,
    userIpLabels
  };
}

const { schedule: scheduleSave, flush: flushSave } = createDebouncedSaver(SAVE_FILE, getPersistSnapshot);

if (!loaded) {
  try {
    flushSave();
    console.log(`Kobisave: varsayilan veri kaydedildi -> ${SAVE_FILE}`);
  } catch {
    // flushSave icinde loglanir
  }
} else {
  console.log(`Kobisave: veriler yuklendi -> ${SAVE_FILE}`);
}

/** Eski kayitlarda quickapps panel sırası yoksa diske 5 panelli sıra yaz */
if (loaded) {
  const rawOrder = loaded.appSettings?.userPanelOrder;
  if (
    Array.isArray(rawOrder) &&
    !rawOrder.some((k) => String(k ?? "").trim().toLowerCase() === "quickapps")
  ) {
    scheduleSave();
    console.log("Kobisave: userPanelOrder quickapps ile guncellendi");
  }
}

const MAX_COMPANIES = 40;
const AVAILABLE_CURRENCIES = ["TRY", "USD", "EUR", "GBP", "CHF", "JPY"];

/** Canli doviz: Frankfurter (ECB tabanli). Surekli cekme yok; yerel saat 10, 12, 14. */
const RATE_API_BASE = "https://api.frankfurter.app/latest";
const RATE_DATA_SOURCE_META = {
  provider: "Frankfurter",
  providerUrl: "https://www.frankfurter.app/",
  apiBase: RATE_API_BASE
};
const RATE_REFRESH_LOCAL_HOURS = [10, 12, 14];
let lastRateRefreshSlotKey = null;

function normalizeAuthor(author) {
  const raw = `${author || ""}`.trim();
  if (!raw) return "Admin";
  if (raw.toLowerCase() === "admin-app") return "Admin";
  return raw;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function normalizePublishTimeString(raw) {
  const s = String(raw ?? "").trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return "09:00";
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min)) return "09:00";
  if (h < 0 || h > 23 || min < 0 || min > 59) return "09:00";
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function normalizeAnnouncement(item) {
  return {
    ...item,
    author: normalizeAuthor(item.author),
    popupSeconds: clampInt(item.popupSeconds, 2, 3600, 6),
    publishTime: normalizePublishTimeString(item.publishTime)
  };
}

function normalizedAnnouncements() {
  return announcements.map((a) => normalizeAnnouncement(a));
}

function normalizeHexColor(raw) {
  let s = `${raw || ""}`.trim();
  if (/^[0-9A-Fa-f]{6}$/.test(s)) s = `#${s}`;
  if (!/^#[0-9A-Fa-f]{6}$/.test(s)) return "#2563eb";
  return s.toLowerCase();
}

function sortedCompanies() {
  return [...companies].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

function emitCompanies() {
  io.emit("companies:update", sortedCompanies());
}

function normalizePlate(raw) {
  return `${raw ?? ""}`.trim().toUpperCase();
}

/** YYYY-MM-DD veya bos */
function normalizeInspectionDate(raw) {
  if (raw === undefined || raw === null) return "";
  const s = String(raw).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
  const d = new Date(`${s}T12:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  return s;
}

function normalizeVehicleImageUrl(raw) {
  return `${raw ?? ""}`.trim().slice(0, 800_000);
}

function normalizeFuelTypes(value) {
  const arr = Array.isArray(value) ? value : [];
  const allowed = ["Benzin", "Mazot", "LPG"];
  const filtered = [...new Set(arr.map((x) => `${x}`.trim()).filter((x) => allowed.includes(x)))];
  if (filtered.includes("Mazot") && filtered.length > 1) return { ok: false, message: "Mazot secildiginde baska yakit turu secilemez" };
  return { ok: true, fuelTypes: filtered };
}

async function refreshRates() {
  try {
    const pairs = [rateSettings.pair1, rateSettings.pair2];
    const nextPairs = [];
    for (const pair of pairs) {
      const response = await fetch(`${RATE_API_BASE}?from=${pair.from}&to=${pair.to}`);
      const data = await response.json();
      const raw = data?.rates?.[pair.to];
      nextPairs.push({
        from: pair.from,
        to: pair.to,
        value: raw ? Number(raw).toFixed(4) : "-"
      });
    }
    rates = {
      updatedAt: new Date().toISOString(),
      pairs: nextPairs
    };
    io.emit("rates:update", rates);
    scheduleSave();
  } catch (error) {
    console.error("Doviz verisi alinamadi:", error.message);
  }
}

function tickScheduledRateRefresh() {
  const d = new Date();
  const h = d.getHours();
  const m = d.getMinutes();
  if (m !== 0 || !RATE_REFRESH_LOCAL_HOURS.includes(h)) return;
  const slotKey = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}-${h}`;
  if (slotKey === lastRateRefreshSlotKey) return;
  lastRateRefreshSlotKey = slotKey;
  refreshRates();
}

/**
 * setInterval(60s) duvar saatine gore kayar; 12:00 gibi tam saatleri atlayabiliyordu.
 * Her dakikanin basina hizala (or. 12:00:00, 13:00:00).
 */
function startRateRefreshScheduler() {
  const msIntoMinute = Date.now() % 60_000;
  const delay = msIntoMinute === 0 ? 0 : 60_000 - msIntoMinute;
  setTimeout(() => {
    tickScheduledRateRefresh();
    setInterval(tickScheduledRateRefresh, 60_000);
  }, delay);
}

refreshRates();
startRateRefreshScheduler();

function shutdownPersist() {
  try {
    flushSave();
  } catch {
    // ignored
  }
}

process.once("SIGINT", () => {
  shutdownPersist();
  process.exit(0);
});
process.once("SIGTERM", () => {
  shutdownPersist();
  process.exit(0);
});

function adminAppOnly(req, res, next) {
  const appKey = req.headers["x-admin-app-key"];
  if (!appKey || appKey !== ADMIN_APP_KEY) return res.status(403).json({ message: "Bu islem sadece admin uygulamasinda aciktir" });
  next();
}

app.get("/public/rates", (req, res) => res.json(rates));
app.get("/public/rate-settings", (req, res) =>
  res.json({
    pair1: rateSettings.pair1,
    pair2: rateSettings.pair2,
    availableCurrencies: AVAILABLE_CURRENCIES,
    rateDataSource: {
      ...RATE_DATA_SOURCE_META,
      refreshHoursLocal: RATE_REFRESH_LOCAL_HOURS
    }
  })
);
app.get("/public/announcements", (req, res) => res.json(normalizedAnnouncements()));
app.get("/public/vehicles", (req, res) => res.json(vehicles));
app.get("/public/settings", (req, res) =>
  res.json({
    title: appSettings.title,
    logoUrl: appSettings.logoUrl,
    firmsIntro: appSettings.firmsIntro,
    firmsTitle: appSettings.firmsTitle ?? "",
    mealInfo: appSettings.mealInfo ?? "",
    mealProgramJson: appSettings.mealProgramJson ?? "",
    announcementSoundEnabled: Boolean(appSettings.announcementSoundEnabled),
    announcementPopupStyle: normalizeAnnouncementPopupStyle(appSettings.announcementPopupStyle),
    userTickerText: `${appSettings.userTickerText ?? ""}`.trim().slice(0, USER_TICKER_TEXT_MAX),
    userTickerColor: normalizeUserTickerColor(appSettings.userTickerColor),
    userPanelOrder: normalizeUserPanelOrder(appSettings.userPanelOrder),
    userPanelOrderKeys: [...USER_PANEL_KEYS]
  })
);
app.get("/public/companies", (req, res) => res.json(sortedCompanies()));
app.get("/public/quick-apps", (req, res) => res.json(publicQuickAppsPayload()));

app.get("/admin/user-sessions", adminAppOnly, (req, res) => {
  res.json(getUserSessionsList());
});

app.get("/admin/user-update", adminAppOnly, (req, res) => {
  res.json(readUserUpdateMeta());
});

app.post("/admin/user-update/stage", adminAppOnly, (req, res) => {
  const sourcePath = typeof req.body?.sourcePath === "string" ? req.body.sourcePath.trim() : "";
  const version = typeof req.body?.version === "string" ? req.body.version.trim() : "";
  const result = stageUserUpdateFromFile(sourcePath, version);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

app.get("/public/user-update-info", (req, res) => {
  const meta = readUserUpdateMeta();
  res.json({
    available: meta.available,
    version: meta.version,
    size: meta.size
  });
});

app.get("/public/user-update-installer", (req, res) => {
  const exePath = getUserUpdateExePath();
  if (!fs.existsSync(exePath)) {
    return res.status(404).json({ message: "Guncelleme paketi yok" });
  }
  res.download(exePath, path.basename(exePath));
});

app.put("/admin/user-ip-label", adminAppOnly, (req, res) => {
  const ip = normalizeClientIp(req.body?.ip);
  const raw = req.body?.label !== undefined ? String(req.body.label) : "";
  const label = raw.trim().slice(0, 22);
  if (!ip) {
    return res.status(400).json({ message: "Gecerli IP gerekli" });
  }
  if (!label) {
    delete userIpLabels[ip];
  } else {
    userIpLabels[ip] = label;
  }
  userIpLabels = sanitizeUserIpLabels(userIpLabels);
  scheduleSave();
  emitUserSessionsToAdmins();
  res.json({ ok: true, ip, label: label || null });
});

app.post("/admin/companies", adminAppOnly, (req, res) => {
  if (companies.length >= MAX_COMPANIES) {
    return res.status(400).json({ message: `En fazla ${MAX_COMPANIES} firma eklenebilir` });
  }
  const name = `${req.body?.name || ""}`.trim().slice(0, 25);
  if (!name) return res.status(400).json({ message: "Firma adi gerekli" });
  const description = `${req.body?.description || ""}`.trim().slice(0, 2000);
  const color = normalizeHexColor(req.body?.color);
  const maxOrder = companies.reduce((m, c) => Math.max(m, c.order ?? 0), -1);
  const item = {
    id: Date.now(),
    name,
    color,
    description,
    order: maxOrder + 1,
    updatedAt: new Date().toISOString()
  };
  companies = [...companies, item];
  emitCompanies();
  scheduleSave();
  res.status(201).json(item);
});

app.put("/admin/companies/:id", adminAppOnly, (req, res) => {
  const id = Number(req.params.id);
  const idx = companies.findIndex((c) => c.id === id);
  if (idx === -1) return res.status(404).json({ message: "Firma bulunamadi" });
  const name = req.body?.name !== undefined ? `${req.body.name}`.trim().slice(0, 25) : companies[idx].name;
  if (!name) return res.status(400).json({ message: "Firma adi bos olamaz" });
  const description =
    req.body?.description !== undefined ? `${req.body.description}`.trim().slice(0, 2000) : companies[idx].description;
  const color = req.body?.color !== undefined ? normalizeHexColor(req.body.color) : companies[idx].color;
  let order = companies[idx].order ?? 0;
  if (req.body?.order !== undefined) {
    const n = Number(req.body.order);
    if (Number.isFinite(n)) order = Math.max(0, Math.min(MAX_COMPANIES * 2, Math.floor(n)));
  }
  companies[idx] = {
    ...companies[idx],
    name,
    description,
    color,
    order,
    updatedAt: new Date().toISOString()
  };
  emitCompanies();
  scheduleSave();
  res.json(companies[idx]);
});

app.delete("/admin/companies/:id", adminAppOnly, (req, res) => {
  const id = Number(req.params.id);
  const exists = companies.some((c) => c.id === id);
  if (!exists) return res.status(404).json({ message: "Firma bulunamadi" });
  companies = companies.filter((c) => c.id !== id);
  emitCompanies();
  scheduleSave();
  res.status(204).send();
});

app.post("/admin/announcements", adminAppOnly, (req, res) => {
  if (announcements.length >= MAX_SCHEDULED_NOTIFICATIONS) {
    return res.status(400).json({
      message: `En fazla ${MAX_SCHEDULED_NOTIFICATIONS} bildirim eklenebilir.`
    });
  }
  const { title, message, author, popupSeconds, publishTime } = req.body;
  const ptRaw = publishTime !== undefined && publishTime !== null ? String(publishTime).trim() : "";
  if (!ptRaw || !/^(\d{1,2}):(\d{2})$/.test(ptRaw)) {
    return res.status(400).json({ message: "Yayin saati (SS:DD) gerekli" });
  }
  const nowIso = new Date().toISOString();
  const item = normalizeAnnouncement({
    id: Date.now(),
    title,
    message,
    createdAt: nowIso,
    author,
    popupSeconds,
    publishTime: ptRaw
  });
  if (!item.title?.trim() || !item.message?.trim()) {
    return res.status(400).json({ message: "Baslik ve mesaj gerekli" });
  }
  announcements = [item, ...announcements].slice(0, MAX_SCHEDULED_NOTIFICATIONS);
  io.emit("announcements:update", normalizedAnnouncements());
  scheduleSave();
  res.status(201).json(item);
});

app.put("/admin/announcements/:id", adminAppOnly, (req, res) => {
  const id = Number(req.params.id);
  const { title, message, author, popupSeconds, publishTime } = req.body;
  const idx = announcements.findIndex((a) => a.id === id);
  if (idx === -1) return res.status(404).json({ message: "Duyuru bulunamadi" });
  const prev = announcements[idx];
  const nowIso = new Date().toISOString();
  const ptIn =
    publishTime !== undefined && publishTime !== null
      ? String(publishTime).trim()
      : prev.publishTime ?? "09:00";
  if (!ptIn || !/^(\d{1,2}):(\d{2})$/.test(ptIn)) {
    return res.status(400).json({ message: "Gecerli yayin saati (SS:DD) gerekli" });
  }
  const prevPt = normalizePublishTimeString(prev.publishTime);
  const updated = normalizeAnnouncement({
    ...prev,
    title: (title || prev.title).trim(),
    message: (message || prev.message).trim(),
    author: normalizeAuthor(author || prev.author || "Admin"),
    popupSeconds: popupSeconds ?? prev.popupSeconds,
    publishTime: ptIn,
    updatedAt: nowIso
  });
  announcements[idx] = updated;
  if (normalizePublishTimeString(updated.publishTime) !== prevPt) {
    lastAnnouncementDailyEmitDay.delete(id);
  }
  io.emit("announcements:update", normalizedAnnouncements());
  scheduleSave();
  res.json(updated);
});

app.delete("/admin/announcements/:id", adminAppOnly, (req, res) => {
  const id = Number(req.params.id);
  const exists = announcements.some((a) => a.id === id);
  if (!exists) return res.status(404).json({ message: "Duyuru bulunamadi" });
  announcements = announcements.filter((a) => a.id !== id);
  lastAnnouncementDailyEmitDay.delete(id);
  io.emit("announcements:update", normalizedAnnouncements());
  scheduleSave();
  res.status(204).send();
});

app.post("/admin/vehicles", adminAppOnly, (req, res) => {
  const { plate, km, fuel, fuelLpg, imageUrl, fuelTypes, inspectionDate } = req.body;
  if (vehicles.length >= 4) return res.status(400).json({ message: "Maksimum 4 arac eklenebilir" });
  const normalized = normalizeFuelTypes(fuelTypes);
  if (!normalized.ok) return res.status(400).json({ message: normalized.message });
  const nextKm = Number(km);
  const nextFuel = Number(fuel);
  const nextFuelLpg = Number(fuelLpg);
  const vehicle = {
    id: Date.now(),
    plate: normalizePlate(plate),
    km: Number.isFinite(nextKm) ? nextKm : 0,
    fuel: Number.isFinite(nextFuel) ? Math.max(0, Math.min(100, nextFuel)) : 0,
    fuelLpg: Number.isFinite(nextFuelLpg) ? Math.max(0, Math.min(100, nextFuelLpg)) : 0,
    fuelTypes: normalized.fuelTypes,
    imageUrl: normalizeVehicleImageUrl(imageUrl),
    inspectionDate: normalizeInspectionDate(inspectionDate),
    updatedAt: new Date().toISOString()
  };
  vehicles = [vehicle, ...vehicles];
  io.emit("vehicles:update", vehicles);
  scheduleSave();
  res.status(201).json(vehicle);
});

app.put("/admin/vehicles/:id", adminAppOnly, (req, res) => {
  const id = Number(req.params.id);
  const { km, fuel, fuelLpg, plate, imageUrl, fuelTypes, inspectionDate } = req.body;
  const idx = vehicles.findIndex((v) => v.id === id);
  if (idx === -1) return res.status(404).json({ message: "Arac bulunamadi" });
  const nextKm = Number(km);
  const nextFuel = Number(fuel);
  const nextFuelLpg = Number(fuelLpg);
  const normalized = normalizeFuelTypes(fuelTypes);
  if (!normalized.ok) return res.status(400).json({ message: normalized.message });
  vehicles[idx] = {
    ...vehicles[idx],
    plate: normalizePlate(plate !== undefined ? plate : vehicles[idx].plate),
    imageUrl: normalizeVehicleImageUrl(imageUrl !== undefined ? imageUrl : vehicles[idx].imageUrl),
    km: Number.isFinite(nextKm) ? nextKm : vehicles[idx].km,
    fuel: Number.isFinite(nextFuel) ? Math.max(0, Math.min(100, nextFuel)) : vehicles[idx].fuel,
    fuelLpg: fuelLpg !== undefined ? (Number.isFinite(nextFuelLpg) ? Math.max(0, Math.min(100, nextFuelLpg)) : 0) : (vehicles[idx].fuelLpg ?? 0),
    fuelTypes: normalized.fuelTypes.length ? normalized.fuelTypes : vehicles[idx].fuelTypes || [],
    inspectionDate:
      inspectionDate !== undefined && inspectionDate !== null
        ? normalizeInspectionDate(inspectionDate)
        : normalizeInspectionDate(vehicles[idx].inspectionDate),
    updatedAt: new Date().toISOString()
  };
  io.emit("vehicles:update", vehicles);
  scheduleSave();
  res.json(vehicles[idx]);
});

app.delete("/admin/vehicles/:id", adminAppOnly, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) return res.status(400).json({ message: "Gecersiz arac id" });
  const idx = vehicles.findIndex((v) => Number(v.id) === id);
  if (idx === -1) return res.status(404).json({ message: "Arac bulunamadi" });
  vehicles = vehicles.filter((v) => Number(v.id) !== id);
  io.emit("vehicles:update", vehicles);
  scheduleSave();
  /** 204 bos govde bazi axios surumlerinde JSON parse hatasina yol acabiliyor */
  return res.status(200).json({ ok: true });
});

app.put("/admin/quick-apps", adminAppOnly, (req, res) => {
  const body = req.body || {};
  const nextConfig = normalizeQuickAppsConfig({
    title: body.title !== undefined && body.title !== null ? body.title : quickAppsConfig.title,
    slotCount:
      body.slotCount !== undefined && body.slotCount !== null
        ? body.slotCount
        : quickAppsConfig.slotCount
  });
  quickAppsConfig = nextConfig;
  quickApps = sanitizeQuickAppsList(body.items, nextConfig.slotCount);
  const payload = publicQuickAppsPayload();
  emitQuickAppsUpdate();
  scheduleSave();
  res.json(payload);
});

app.put("/admin/settings", adminAppOnly, (req, res) => {
  const body = req.body || {};
  const {
    title,
    logoUrl,
    firmsIntro,
    firmsTitle,
    mealInfo,
    mealProgramJson,
    announcementSoundEnabled,
    announcementPopupStyle,
    userTickerText,
    userTickerColor,
    userPanelOrder
  } = body;
  const nextPopupStyle =
    announcementPopupStyle !== undefined && announcementPopupStyle !== null
      ? normalizeAnnouncementPopupStyle(announcementPopupStyle)
      : normalizeAnnouncementPopupStyle(appSettings.announcementPopupStyle);
  const nextTitle =
    title !== undefined && title !== null
      ? String(title).trim().slice(0, WINDOW_TITLE_MAX) || "KobiTools"
      : appSettings.title;
  const nextLogoUrl =
    logoUrl !== undefined && logoUrl !== null ? String(logoUrl).trim() : appSettings.logoUrl;
  const nextFirmsIntro =
    firmsIntro !== undefined && firmsIntro !== null
      ? `${firmsIntro}`.trim().slice(0, 2000)
      : appSettings.firmsIntro;
  const nextFirmsTitle =
    firmsTitle !== undefined && firmsTitle !== null
      ? `${firmsTitle}`.trim().slice(0, 120)
      : appSettings.firmsTitle ?? "";
  const nextMealInfo =
    mealInfo !== undefined && mealInfo !== null
      ? `${mealInfo}`.trim().slice(0, 500)
      : appSettings.mealInfo ?? "";
  const nextMealProgramJson =
    mealProgramJson !== undefined && mealProgramJson !== null
      ? String(mealProgramJson).slice(0, 65536)
      : appSettings.mealProgramJson ?? "";
  const nextUserTickerText =
    userTickerText !== undefined && userTickerText !== null
      ? `${userTickerText}`.trim().slice(0, USER_TICKER_TEXT_MAX)
      : `${appSettings.userTickerText ?? ""}`.trim().slice(0, USER_TICKER_TEXT_MAX);
  const nextUserTickerColor =
    userTickerColor !== undefined && userTickerColor !== null
      ? normalizeUserTickerColor(userTickerColor)
      : normalizeUserTickerColor(appSettings.userTickerColor);
  const nextUserPanelOrder =
    userPanelOrder !== undefined && userPanelOrder !== null
      ? normalizeUserPanelOrder(userPanelOrder)
      : normalizeUserPanelOrder(appSettings.userPanelOrder);
  appSettings = {
    title: nextTitle,
    logoUrl: nextLogoUrl,
    firmsIntro: nextFirmsIntro,
    firmsTitle: nextFirmsTitle,
    mealInfo: nextMealInfo,
    mealProgramJson: nextMealProgramJson,
    announcementSoundEnabled:
      announcementSoundEnabled !== undefined && announcementSoundEnabled !== null
        ? Boolean(announcementSoundEnabled)
        : Boolean(appSettings.announcementSoundEnabled),
    announcementPopupStyle: nextPopupStyle,
    userTickerText: nextUserTickerText,
    userTickerColor: nextUserTickerColor,
    userPanelOrder: nextUserPanelOrder
  };
  const settingsPayload = {
    title: appSettings.title,
    logoUrl: appSettings.logoUrl,
    firmsIntro: appSettings.firmsIntro,
    firmsTitle: appSettings.firmsTitle ?? "",
    mealInfo: appSettings.mealInfo ?? "",
    mealProgramJson: appSettings.mealProgramJson ?? "",
    announcementSoundEnabled: Boolean(appSettings.announcementSoundEnabled),
    announcementPopupStyle: nextPopupStyle,
    userTickerText: appSettings.userTickerText,
    userTickerColor: appSettings.userTickerColor,
    userPanelOrder: normalizeUserPanelOrder(appSettings.userPanelOrder)
  };
  io.emit("settings:update", settingsPayload);
  scheduleSave();
  res.json({
    ...settingsPayload,
    userPanelOrderKeys: [...USER_PANEL_KEYS]
  });
});

app.put("/admin/rate-settings", adminAppOnly, (req, res) => {
  const pair1From = `${req.body?.pair1?.from || ""}`.trim().toUpperCase();
  const pair1To = `${req.body?.pair1?.to || ""}`.trim().toUpperCase();
  const pair2From = `${req.body?.pair2?.from || ""}`.trim().toUpperCase();
  const pair2To = `${req.body?.pair2?.to || ""}`.trim().toUpperCase();

  const validPair = (from, to) =>
    AVAILABLE_CURRENCIES.includes(from) && AVAILABLE_CURRENCIES.includes(to) && from !== to;

  if (!validPair(pair1From, pair1To) || !validPair(pair2From, pair2To)) {
    return res.status(400).json({ message: "Gecersiz doviz ciftleri secildi" });
  }

  rateSettings = {
    pair1: { from: pair1From, to: pair1To },
    pair2: { from: pair2From, to: pair2To }
  };
  refreshRates();
  io.emit("rate-settings:update", {
    pair1: rateSettings.pair1,
    pair2: rateSettings.pair2,
    availableCurrencies: AVAILABLE_CURRENCIES,
    rateDataSource: {
      ...RATE_DATA_SOURCE_META,
      refreshHoursLocal: RATE_REFRESH_LOCAL_HOURS
    }
  });
  scheduleSave();
  return res.json({
    pair1: rateSettings.pair1,
    pair2: rateSettings.pair2,
    availableCurrencies: AVAILABLE_CURRENCIES,
    rateDataSource: {
      ...RATE_DATA_SOURCE_META,
      refreshHoursLocal: RATE_REFRESH_LOCAL_HOURS
    }
  });
});

io.on("connection", (socket) => {
  if (socket.data.role === "admin") {
    socket.emit("user-sessions:update", getUserSessionsList());
    emitAdminPresenceToUsers();
  }
  if (socket.data.role === "user") {
    emitAdminPresenceToUsers();
  }
  socket.on("client:meta", (payload) => {
    if (socket.data.role !== "user" || !userSessions.has(socket.id)) return;
    const prev = userSessions.get(socket.id);
    const hn =
      typeof payload?.hostname === "string" ? payload.hostname.trim().slice(0, 120) : "";
    userSessions.set(socket.id, { ...prev, hostname: hn });
    emitUserSessionsToAdmins();
  });

  socket.on("admin:show-user-window", (payload) => {
    if (socket.data.role !== "admin") return;
    const targetId = typeof payload?.socketId === "string" ? payload.socketId.trim() : "";
    if (!targetId) return;
    io.to(targetId).emit("user:show-window");
  });

  socket.on("admin:request-screenshot", (payload) => {
    if (socket.data.role !== "admin") return;
    const targetId = typeof payload?.socketId === "string" ? payload.socketId.trim() : "";
    if (!targetId) return;
    io.to(targetId).emit("user:take-screenshot", { adminSocketId: socket.id });
  });

  socket.on("user:screenshot-data", (payload) => {
    const adminSocketId = typeof payload?.adminSocketId === "string" ? payload.adminSocketId.trim() : "";
    const dataUrl = typeof payload?.dataUrl === "string" ? payload.dataUrl : null;
    if (!adminSocketId || !dataUrl) return;
    io.to(adminSocketId).emit("admin:screenshot-result", {
      socketId: socket.id,
      dataUrl,
      timestamp: Date.now()
    });
  });

  socket.on("user:screenshot-error", (payload) => {
    const adminSocketId = typeof payload?.adminSocketId === "string" ? payload.adminSocketId.trim() : "";
    if (!adminSocketId) return;
    io.to(adminSocketId).emit("admin:screenshot-result", {
      socketId: socket.id,
      error: true,
      timestamp: Date.now()
    });
  });

  socket.on("admin:push-user-update", (payload) => {
    if (socket.data.role !== "admin") return;
    const targetId = typeof payload?.socketId === "string" ? payload.socketId.trim() : "";
    if (!targetId || targetId.startsWith("offline:")) return;
    if (!userSessions.has(targetId)) return;
    const meta = readUserUpdateMeta();
    if (!meta.available) return;
    const host = socket.handshake?.headers?.host;
    const proto =
      socket.handshake?.headers?.["x-forwarded-proto"] === "https" ? "https" : "http";
    const baseUrl = host ? `${proto}://${host}` : "";
    io.to(targetId).emit("user:app-update", {
      version: meta.version,
      size: meta.size,
      downloadUrl: baseUrl ? `${baseUrl}/public/user-update-installer` : "/public/user-update-installer",
      pushedAt: new Date().toISOString(),
      adminSocketId: socket.id
    });
  });

  socket.on("user:app-update-status", (payload) => {
    const adminSocketId = typeof payload?.adminSocketId === "string" ? payload.adminSocketId.trim() : "";
    if (!adminSocketId) return;
    io.to(adminSocketId).emit("admin:user-update-status", {
      socketId: socket.id,
      phase: payload?.phase,
      message: payload?.message,
      ok: payload?.ok !== false,
      version: payload?.version,
      timestamp: Date.now()
    });
  });

  socket.on("disconnect", () => {
    if (socket.data.role === "user" && userSessions.has(socket.id)) {
      const prev = userSessions.get(socket.id);
      userSessions.delete(socket.id);
      const ip = prev?.clientIp ? normalizeClientIp(prev.clientIp) : "";
      if (ip) {
        offlinePeersByIp.set(ip, {
          clientIp: ip,
          hostname: String(prev?.hostname ?? "").slice(0, 120),
          since: prev?.since || new Date().toISOString(),
          disconnectedAt: new Date().toISOString()
        });
        while (offlinePeersByIp.size > 200) {
          const k = offlinePeersByIp.keys().next().value;
          if (k === undefined) break;
          offlinePeersByIp.delete(k);
        }
      }
      emitUserSessionsToAdmins();
    }
    if (socket.data.role === "admin") {
      emitAdminPresenceToUsers();
    }
  });
});

/** Her bildirim kendi yayin saatinde (sunucu yerel), günde bir kez kullanicilara */
function tickScheduledAnnouncementsDaily() {
  const list = normalizedAnnouncements();
  if (list.length === 0) return;
  const now = new Date();
  const slot = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const popupStyle = normalizeAnnouncementPopupStyle(appSettings.announcementPopupStyle);
  for (const item of list) {
    if (item.publishTime !== slot) continue;
    if (lastAnnouncementDailyEmitDay.get(item.id) === todayStr) continue;
    lastAnnouncementDailyEmitDay.set(item.id, todayStr);
    io.emit("announcement:new", {
      ...item,
      popupStyle
    });
  }
}

httpServer.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.error(
      `Port ${PORT} baska bir program tarafindan kullaniliyor (or. zaten acik KobiServer / baska servis).`
    );
    console.error("Cozum: O programi kapatin veya PORT ortam degiskeni ile baska port secin (or. set PORT=4001).");
  } else {
    console.error("Sunucu baslatilamadi:", err?.message || err);
  }
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 100);
});

process.on("uncaughtException", (err) => {
  console.error("Yakalanmamis hata:", err?.stack || err?.message || err);
  process.exit(1);
});

process.on("unhandledRejection", (reason) => {
  console.error("Islenmeyen promise reddi:", reason);
});

/** 0.0.0.0: localhost + LAN uzerinden diger PC (User) baglantisi icin */
httpServer.listen(PORT, "0.0.0.0", () => {
  console.log(`Server calisiyor: port ${PORT} (0.0.0.0 - LAN ve localhost)`);
  console.log("Not: Admin islemleri icin x-admin-app-key gerekir.");
  setInterval(tickScheduledAnnouncementsDaily, 5000);
  setImmediate(tickScheduledAnnouncementsDaily);
});
