const fs = require("fs");
const http = require("http");
const https = require("https");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, dialog } = require("electron");

/** Tray / Bilgi penceresinde gosterilen iletisim */
const KOBITOOLS_SUPPORT_EMAIL = "serkanyavuzmercan@gmail.com";

app.disableHardwareAcceleration();

/** Uygulama logosu (build/icon ile aynı kaynak; EXE + pencere + tepsi) */
function appIconForWindow() {
  const p = path.join(__dirname, "app-icon.png");
  return fs.existsSync(p) ? { icon: p } : {};
}

/** Paketlenmis KobiTools-Admin.exe: yaninda ic pencerede user onizlemesi */
function isAdminPackagedExe() {
  if (!app.isPackaged) return false;
  const base = path.basename(process.execPath).toLowerCase();
  return base.includes("kobitools") && base.includes("admin");
}

function isUserPackagedExe() {
  if (!app.isPackaged) return false;
  const base = path.basename(process.execPath).toLowerCase();
  return base.includes("kobitools") && base.includes("user");
}

/** Gelistirme: electron surecinde VITE_APP_VARIANT (vite ile ayni olmali) */
function getDevAppVariant() {
  return String(process.env.VITE_APP_VARIANT || process.env.KOBITOOLS_DEV_VARIANT || "").toLowerCase();
}

function isDevUserSession() {
  return !app.isPackaged && getDevAppVariant() === "user";
}

/** Admin yaninda kullanici onizleme penceresi (paketli Admin veya dev admin oturumu) */
function shouldOpenUserPreviewWindow() {
  if (isAdminPackagedExe()) return true;
  if (!app.isPackaged) return getDevAppVariant() !== "user";
  return false;
}

if (!app.isPackaged) {
  const devVariant = getDevAppVariant() || "admin";
  const baseUserData = app.getPath("userData");
  app.setPath("userData", path.join(baseUserData, `KobiTools-dev-${devVariant}`));
}

/**
 * Windows oturum açılışında uygulamayı başlat (Görev Yöneticisi → Başlangıç).
 * Her açılışta güvenli şekilde tekrar uygulanır; böylece eksik/bozulan kayıtlar düzeltilir.
 */
function registerOpenAtLogin() {
  if (!app.isPackaged || process.platform !== "win32") return;
  try {
    let loginName = "KobiTools";
    if (isAdminPackagedExe()) {
      loginName = "KobiToolsAdmin";
    } else if (isUserPackagedExe()) {
      loginName = "KobiToolsUser";
    } else {
      const exeBase = path.basename(process.execPath, path.extname(process.execPath));
      loginName = String(exeBase || "KobiTools").replace(/[^\w.-]+/g, "") || "KobiTools";
    }
    app.setLoginItemSettings({
      openAtLogin: true,
      name: loginName,
      path: process.execPath,
      args: []
    });
  } catch (e) {
    console.warn("Baslangic otomatik calistirma kaydedilemedi:", e?.message || e);
  }
}

function baseWindowOpts() {
  return {
    ...appIconForWindow(),
    width: 390,
    height: 800,
    minWidth: 390,
    minHeight: 800,
    maxWidth: 390,
    maxHeight: 800,
    frame: false,
    show: false,
    /** Windows: gorev cubugunda sabit ikon olmasin; yalnizca sag alttaki sistem tepsisi (Tray) */
    skipTaskbar: true,
    resizable: false,
    alwaysOnTop: false,
    backgroundColor: "#f3f4f6",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      /** Gizli pencerede socket.io / zamanlayicilar kisilmesin */
      backgroundThrottling: false,
      /**
       * Paketlenmis uygulama file:// ile acilir; http:// (localhost/LAN) API + socket.io icin
       * Win7 / eski Chromium'da CORS benzeri engelleri kaldirir.
       */
      webSecurity: !app.isPackaged
    }
  };
}

function positionBesideAdmin(adminBounds, win) {
  const workArea = screen.getPrimaryDisplay().workArea;
  const [windowWidth, windowHeight] = win.getSize();
  let x = adminBounds.x - windowWidth;
  let y = adminBounds.y;
  if (x < workArea.x) {
    x = adminBounds.x + adminBounds.width;
  }
  x = Math.min(Math.max(x, workArea.x), workArea.x + workArea.width - windowWidth);
  y = Math.min(Math.max(y, workArea.y), workArea.y + workArea.height - windowHeight);
  win.setPosition(Math.round(x), Math.round(y));
}

function destroyPreviewWindow() {
  try {
    if (previewWindow && !previewWindow.isDestroyed()) {
      previewWindow.destroy();
    }
  } catch {
    // ignored
  }
  previewWindow = null;
}

function createUserPreviewWindow() {
  if (!shouldOpenUserPreviewWindow()) return;
  if (previewWindow && !previewWindow.isDestroyed()) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const adminBounds = mainWindow.getBounds();

  previewWindow = new BrowserWindow(baseWindowOpts());

  const devUrl = process.env.VITE_DEV_SERVER_URL || "http://localhost:5173";
  if (!app.isPackaged) {
    const sep = devUrl.includes("?") ? "&" : "?";
    previewWindow.loadURL(`${devUrl}${sep}kobiPreview=user`);
  } else {
    const indexHtml = path.join(__dirname, "../dist/web/index.html");
    previewWindow.loadFile(indexHtml, { query: { kobiPreview: "user" } });
  }

  previewWindow.webContents.on("did-fail-load", (_event, code, desc, url) => {
    const t = trayStrings();
    const html = `<!doctype html><html lang="${getTrayUILang()}"><head><meta charset="utf-8"/><title>${t.loadErrorTitle}</title></head>
      <body style="margin:0;padding:24px;font-family:Arial,sans-serif;background:#0f172a;color:#e5e7eb">
      <h2 style="color:#f97316">${t.loadErrorHeading}</h2>
      <p>${t.loadErrorCode} ${code}</p><p>${desc || ""}</p>
      </body></html>`;
    previewWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });

  previewWindow.webContents.on("render-process-gone", () => {
    destroyPreviewWindow();
    if (shouldOpenUserPreviewWindow() && mainWindow && !mainWindow.isDestroyed()) {
      createUserPreviewWindow();
    }
  });

  previewWindow.once("ready-to-show", () => {
    positionBesideAdmin(adminBounds, previewWindow);
    previewWindow.show();
  });

  previewWindow.on("close", (event) => {
    if (!app.isQuiting) {
      event.preventDefault();
      previewWindow.hide();
    }
  });
}

/** Windows / sistem diline göre tray ve yerel mesajlar: tr veya en */
function getTrayUILang() {
  try {
    const loc = String(app.getLocale() || "")
      .toLowerCase()
      .replace(/_/g, "-");
    if (loc.startsWith("tr")) return "tr";
    const langs = typeof app.getPreferredSystemLanguages === "function" ? app.getPreferredSystemLanguages() : [];
    for (const l of langs) {
      const s = String(l || "")
        .toLowerCase()
        .replace(/_/g, "-");
      if (s.startsWith("tr")) return "tr";
    }
  } catch {
    // ignored
  }
  return "en";
}

function trayStrings() {
  const lang = getTrayUILang();
  /* TR strings use \\uXXXX so Windows tray menu shows correctly even if this file is not UTF-8 */
  const dict = {
    tr: {
      show: "G\u00F6ster",
      hide: "Gizle",
      alwaysOnTop: "Her zaman \u00FCstte",
      info: "Bilgi",
      settings: "Ayarlar",
      quit: "\u00C7\u0131k\u0131\u015F",
      tooltip: "KobiTools",
      infoTitle: "KobiTools \u2014 Bilgi",
      infoVersion: "S\u00FCr\u00FCm:",
      infoStatus: "Durum:",
      infoCopyright:
        "\u00A9 KobiTools. T\u00FCm haklar\u0131 sakl\u0131d\u0131r.",
      infoStatusActive: "Aktif",
      loadErrorTitle: "Y\u00FCkleme hatas\u0131",
      loadErrorHeading: "Aray\u00FCz y\u00FCklenemedi",
      loadErrorCode: "Kod:",
      loadErrorHint:
        "EXE ile ayn\u0131 klas\u00F6rde kobi-config.json kullanabilirsiniz; sunucu adresini kontrol edin."
    },
    en: {
      show: "Show",
      hide: "Hide",
      alwaysOnTop: "Always on top",
      info: "About",
      settings: "Settings",
      quit: "Quit",
      tooltip: "KobiTools",
      infoTitle: "KobiTools — About",
      infoVersion: "Version:",
      infoStatus: "Status:",
      infoCopyright: "\u00A9 KobiTools. All rights reserved.",
      infoStatusActive: "Active",
      loadErrorTitle: "Load error",
      loadErrorHeading: "Could not load the UI",
      loadErrorCode: "Code:",
      loadErrorHint:
        "Place kobi-config.json next to the EXE and check the server address."
    }
  };
  return dict[lang] || dict.en;
}

let mainWindow;
let previewWindow;
let tray;
let infoWindow;
/** Kullanici: ana pencere gizliyken bile gorunen anlik bildirim (sag alt) */
let announcementPopupWindow = null;
let announcementPopupCloseTimer = null;
/** Windows: baska uygulamalar TOPMOST'u dusurebilir; kisa aralikla yenile */
let announcementPopupTopTimer = null;
/** KobiTools-User.exe: bildirim ana surecte dinlenir (pencere gizliyken de calisir) */
let userAnnouncementSocket = null;
let userAnnouncementTheme = "light";
let userAnnouncementSoundEnabled = true;
/** Admin paket: resources/kobi-server.cjs (ELECTRON_RUN_AS_NODE) alt sureci */
let embeddedServerChild = null;

/** KobiTools-User: bu bilgisayara ozel hatirlatmalar (yerel dosya) */
let userRemindersList = [];
let userReminderTickTimer = null;
let reminderCenterWindow = null;

function shouldScheduleUserReminders() {
  if (!app.isPackaged) return true;
  return isUserPackagedExe() || isAdminPackagedExe();
}

function getUserRemindersFilePath() {
  if (!app.isPackaged) {
    return path.join(process.cwd(), "kobi-user-reminders.json");
  }
  const dir = path.dirname(process.execPath);
  if (isAdminPackagedExe()) {
    return path.join(dir, "kobi-user-reminders-preview.json");
  }
  return path.join(dir, "kobi-user-reminders.json");
}

function broadcastUserRemindersUpdated() {
  const payload = userRemindersList;
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("user-reminders-updated", payload);
    }
  } catch {
    // ignored
  }
  try {
    if (previewWindow && !previewWindow.isDestroyed()) {
      previewWindow.webContents.send("user-reminders-updated", payload);
    }
  } catch {
    // ignored
  }
}

const USER_REMINDERS_MAX = 7;

function normalizeUserRemindersList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const id = String(x.id ?? "").trim().slice(0, 64);
    const note = String(x.note ?? "")
      .trim()
      .slice(0, 50);
    const atMs = Number(x.atMs);
    if (!id || !note || !Number.isFinite(atMs)) continue;
    out.push({ id, note, atMs });
  }
  out.sort((a, b) => a.atMs - b.atMs);
  return out.slice(0, USER_REMINDERS_MAX);
}

function loadUserRemindersFromDisk() {
  try {
    const p = getUserRemindersFilePath();
    if (!fs.existsSync(p)) return [];
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    return normalizeUserRemindersList(data);
  } catch {
    return [];
  }
}

function persistUserRemindersToDisk() {
  try {
    const p = getUserRemindersFilePath();
    fs.writeFileSync(p, JSON.stringify(userRemindersList, null, 2), "utf8");
  } catch (e) {
    console.error("Hatirlatma dosyasi yazilamadi:", e?.message || e);
  }
}

function destroyReminderCenterWindow() {
  try {
    if (reminderCenterWindow && !reminderCenterWindow.isDestroyed()) {
      reminderCenterWindow.destroy();
    }
  } catch {
    // ignored
  }
  reminderCenterWindow = null;
}

function reminderOkLabel() {
  return getTrayUILang() === "tr" ? "Tamam" : "OK";
}

/** Windows: sistem uyarı (exclamation) sesi */
function playReminderAlertSound() {
  if (process.platform !== "win32") return;
  try {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemSounds]::Exclamation.Play()"
      ],
      { windowsHide: true },
      () => {}
    );
  } catch {
    // ignored
  }
}

function showReminderCenterWindow(noteText) {
  destroyReminderCenterWindow();
  const text = escapeHtml(String(noteText ?? "").slice(0, 50));
  const ok = escapeHtml(reminderOkLabel());
  const title = getTrayUILang() === "tr" ? "Hat\u0131rlatma" : "Reminder";
  const html = `<!DOCTYPE html>
<html lang="${getTrayUILang()}">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
  <title>${escapeHtml(title)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, Segoe UI, Arial, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 20px 16px;
    }
    .card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 14px;
      padding: 20px 18px;
      max-width: 340px;
      width: 100%;
      box-shadow: 0 12px 40px rgba(15, 23, 42, 0.12);
      text-align: center;
    }
    h1 {
      margin: 0 0 14px 0;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #64748b;
    }
    p.msg {
      margin: 0 0 18px 0;
      font-size: 16px;
      line-height: 1.45;
      font-weight: 600;
      color: #0f172a;
      word-break: break-word;
    }
    button {
      appearance: none;
      border: none;
      border-radius: 10px;
      padding: 10px 28px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      background: #2563eb;
      color: #fff;
    }
    button:hover { background: #1d4ed8; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p class="msg">${text}</p>
    <button type="button" onclick="window.close()">${ok}</button>
  </div>
</body>
</html>`;

  reminderCenterWindow = new BrowserWindow({
    ...appIconForWindow(),
    width: 380,
    height: 260,
    minWidth: 320,
    minHeight: 200,
    show: false,
    frame: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    center: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    autoHideMenuBar: true,
    title,
    backgroundColor: "#ffffff",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });
  try {
    reminderCenterWindow.setAlwaysOnTop(true, "screen-saver");
  } catch {
    reminderCenterWindow.setAlwaysOnTop(true);
  }
  reminderCenterWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  reminderCenterWindow.once("ready-to-show", () => {
    playReminderAlertSound();
    reminderCenterWindow.show();
    try {
      reminderCenterWindow.moveTop();
    } catch {
      // ignored
    }
  });
  reminderCenterWindow.on("closed", () => {
    reminderCenterWindow = null;
  });
}

function tickUserReminders() {
  if (!shouldScheduleUserReminders()) return;
  const now = Date.now();
  const next = [];
  let changed = false;
  for (const r of userRemindersList) {
    if (r.atMs <= now) {
      showReminderCenterWindow(r.note);
      changed = true;
    } else {
      next.push(r);
    }
  }
  if (changed) {
    userRemindersList = next;
    persistUserRemindersToDisk();
    broadcastUserRemindersUpdated();
  }
}

function startUserReminderScheduler() {
  if (!shouldScheduleUserReminders()) return;
  if (userReminderTickTimer) {
    clearInterval(userReminderTickTimer);
    userReminderTickTimer = null;
  }
  userRemindersList = loadUserRemindersFromDisk();
  setImmediate(tickUserReminders);
  userReminderTickTimer = setInterval(tickUserReminders, 12000);
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function destroyAnnouncementPopupWindow() {
  try {
    if (announcementPopupTopTimer) {
      clearInterval(announcementPopupTopTimer);
      announcementPopupTopTimer = null;
    }
    if (announcementPopupCloseTimer) {
      clearTimeout(announcementPopupCloseTimer);
      announcementPopupCloseTimer = null;
    }
    if (announcementPopupWindow && !announcementPopupWindow.isDestroyed()) {
      announcementPopupWindow.destroy();
    }
  } catch {
    // ignored
  }
  announcementPopupWindow = null;
}

function getWindowsPowerShellExe() {
  const root = process.env.SystemRoot || "C:\\Windows";
  const full = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    if (fs.existsSync(full)) return full;
  } catch {
    // ignored
  }
  return "powershell.exe";
}

/**
 * Play() PowerShell cikinca ses kesilebiliyor; PlaySync kisa wav icin guvenilir.
 * PowerShell yolu tam verilir (PATH sorunu olmasin).
 */
function playAnnouncementAlertSound() {
  if (process.platform === "win32") {
    const psExe = getWindowsPowerShellExe();
    const cmd =
      "try { $p = New-Object System.Media.SoundPlayer('C:\\Windows\\Media\\Windows Notify.wav'); $p.PlaySync() } catch { [console]::Beep(880, 280) }";
    execFile(
      psExe,
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmd],
      { windowsHide: true, timeout: 20000 },
      () => {}
    );
    return;
  }
  if (process.platform === "darwin") {
    execFile("afplay", ["/System/Library/Sounds/Glass.aiff"], { windowsHide: true }, () => {});
  }
}

function applyAnnouncementPopupAlwaysOnTop() {
  if (!announcementPopupWindow || announcementPopupWindow.isDestroyed()) return;
  try {
    try {
      announcementPopupWindow.setAlwaysOnTop(true, "screen-saver");
    } catch {
      announcementPopupWindow.setAlwaysOnTop(true);
    }
    if (process.platform === "darwin") {
      try {
        announcementPopupWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      } catch {
        // ignored
      }
    }
    try {
      announcementPopupWindow.moveTop();
    } catch {
      // ignored
    }
  } catch {
    // ignored
  }
}

function positionAndShowAnnouncementPopup() {
  if (!announcementPopupWindow || announcementPopupWindow.isDestroyed()) return;
  try {
    const wa = screen.getPrimaryDisplay().workArea;
    const [w, h] = announcementPopupWindow.getSize();
    const margin = 14;
    const x = Math.round(wa.x + wa.width - w - margin);
    const y = Math.round(wa.y + wa.height - h - margin);
    announcementPopupWindow.setPosition(x, y);
    applyAnnouncementPopupAlwaysOnTop();
    announcementPopupWindow.showInactive();
    applyAnnouncementPopupAlwaysOnTop();
    if (announcementPopupTopTimer) {
      clearInterval(announcementPopupTopTimer);
      announcementPopupTopTimer = null;
    }
    announcementPopupTopTimer = setInterval(() => {
      if (!announcementPopupWindow || announcementPopupWindow.isDestroyed()) {
        if (announcementPopupTopTimer) {
          clearInterval(announcementPopupTopTimer);
          announcementPopupTopTimer = null;
        }
        return;
      }
      applyAnnouncementPopupAlwaysOnTop();
    }, 1500);
  } catch {
    try {
      announcementPopupWindow.showInactive();
    } catch {
      // ignored
    }
  }
}

const ANNOUNCEMENT_POPUP_THEME_KEYS = ["white", "amber", "orange", "cyan", "rose", "green"];

function normalizeMainPopupStyle(raw) {
  const s = String(raw ?? "white")
    .trim()
    .toLowerCase();
  return ANNOUNCEMENT_POPUP_THEME_KEYS.includes(s) ? s : "white";
}

const POPUP_HTML_THEMES = {
  white: {
    bg: "#ffffff",
    border: "#e2e8f0",
    shadow: "0 10px 28px rgba(15, 23, 42, 0.18)",
    h: "#0f172a",
    p: "#334155"
  },
  amber: {
    bg: "#fef3c7",
    border: "#f59e0b",
    shadow: "0 10px 28px rgba(180, 83, 9, 0.28)",
    h: "#78350f",
    p: "#92400e"
  },
  orange: {
    bg: "#ffedd5",
    border: "#ea580c",
    shadow: "0 10px 28px rgba(194, 65, 12, 0.25)",
    h: "#7c2d12",
    p: "#9a3412"
  },
  cyan: {
    bg: "#cffafe",
    border: "#06b6d4",
    shadow: "0 10px 28px rgba(8, 145, 178, 0.26)",
    h: "#164e63",
    p: "#155e75"
  },
  rose: {
    bg: "#ffe4e6",
    border: "#e11d48",
    shadow: "0 10px 28px rgba(190, 18, 60, 0.22)",
    h: "#881337",
    p: "#9f1239"
  },
  green: {
    bg: "#d1fae5",
    border: "#10b981",
    shadow: "0 10px 28px rgba(5, 150, 105, 0.22)",
    h: "#065f46",
    p: "#047857"
  }
};

function showAnnouncementPopupWindow({ title, message, durationMs, theme: _theme, soundEnabled, popupStyle }) {
  destroyAnnouncementPopupWindow();
  const ms = Math.max(2000, Math.min(3600000, Number(durationMs) || 6000));
  const t = escapeHtml(title);
  const m = escapeHtml(message);
  const styleKey = normalizeMainPopupStyle(popupStyle);
  const th = POPUP_HTML_THEMES[styleKey] || POPUP_HTML_THEMES.white;
  const bg = th.bg;
  const border = th.border;
  const hColor = th.h;
  const pColor = th.p;
  const boxShadow = th.shadow;
  const html = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
  <style>
    * { box-sizing: border-box; }
    html { height: auto; min-height: 0; }
    body {
      margin: 0;
      padding: 12px 14px;
      min-height: 0;
      height: auto;
      font-family: system-ui, Segoe UI, Arial, sans-serif;
      background: ${bg};
      color: ${hColor};
      border-radius: 10px;
      overflow: hidden;
      border: 1px solid ${border};
      box-shadow: ${boxShadow};
      -webkit-font-smoothing: antialiased;
    }
    h1 {
      margin: 0 0 8px 0;
      font-size: 14px;
      font-weight: 700;
      line-height: 1.25;
      word-break: break-word;
      color: ${hColor};
    }
    p {
      margin: 0;
      font-size: 13px;
      line-height: 1.4;
      color: ${pColor};
      max-height: 120px;
      overflow-y: auto;
      word-break: break-word;
    }
  </style>
</head>
<body>
  <h1>${t}</h1>
  <p>${m}</p>
</body>
</html>`;

  announcementPopupWindow = new BrowserWindow({
    ...appIconForWindow(),
    width: 300,
    height: 120,
    minWidth: 280,
    minHeight: 80,
    maxWidth: 380,
    maxHeight: 320,
    frame: false,
    show: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    /** Windows TOPMOST icin true; odak calinti riskine structured showInactive ile */
    focusable: true,
    hasShadow: true,
    backgroundColor: bg,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });

  announcementPopupWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

  /** ready-to-show bazen data: URL icin atlanabiliyor; did-finish-load daha guvenilir */
  announcementPopupWindow.webContents.once("did-finish-load", () => {
    const win = announcementPopupWindow;
    const wc = win && !win.isDestroyed() ? win.webContents : null;
    const targetWidth = 300;
    const fit = () => {
      if (!win || win.isDestroyed()) return;
      positionAndShowAnnouncementPopup();
      if (soundEnabled !== false) {
        setImmediate(() => playAnnouncementAlertSound());
      }
    };
    if (!wc) {
      fit();
      return;
    }
    wc.executeJavaScript(
      `(function(){
        var b=document.body;
        if(!b) return 120;
        var h=Math.ceil(b.getBoundingClientRect().height);
        var s=Math.ceil(Math.max(b.scrollHeight,b.offsetHeight));
        return Math.max(h,s);
      })()`
    )
      .then((contentH) => {
        if (!win || win.isDestroyed()) return;
        const minH = 80;
        const maxH = 320;
        const n = Number(contentH);
        const base = Number.isFinite(n) ? n : minH;
        const h = Math.min(maxH, Math.max(minH, base + 2));
        try {
          win.setContentSize(targetWidth, h);
        } catch {
          // ignored
        }
      })
      .catch(() => {})
      .finally(fit);
  });

  announcementPopupWindow.on("closed", () => {
    if (announcementPopupTopTimer) {
      clearInterval(announcementPopupTopTimer);
      announcementPopupTopTimer = null;
    }
    if (announcementPopupCloseTimer) {
      clearTimeout(announcementPopupCloseTimer);
      announcementPopupCloseTimer = null;
    }
    announcementPopupWindow = null;
  });

  announcementPopupCloseTimer = setTimeout(() => {
    destroyAnnouncementPopupWindow();
  }, ms);
}

const DEFAULT_KOBI_PORT = 4000;

/** Paketlenmis Admin: kobi-config yoksa varsayilan API adresi (gomulu sunucu ile ayni port) */
function getDefaultApiUrlForPackagedAdmin() {
  const ip = getPreferredLanIpv4();
  if (ip) return `http://${ip}:${DEFAULT_KOBI_PORT}`;
  return `http://127.0.0.1:${DEFAULT_KOBI_PORT}`;
}

/** Ilk uygun yerel ag IPv4 (User makinelerinin Admin'e baglanmasi icin ayni adres) */
function getPreferredLanIpv4() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const fam = net.family;
      const v4 = fam === "IPv4" || fam === 4;
      if (v4 && !net.internal && net.address) candidates.push(String(net.address));
    }
  }
  if (candidates.length === 0) return null;
  const rank = (c) => {
    if (c.startsWith("192.168.")) return 0;
    if (c.startsWith("10.")) return 1;
    const m = /^172\.(\d+)\./.exec(c);
    if (m) {
      const n = Number(m[1]);
      if (n >= 16 && n <= 31) return 2;
    }
    return 3;
  };
  candidates.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return candidates[0];
}

/** Yazma: her zaman userData (AppData\Roaming\...) — Program Files'a yazma izni gerekmez */
function getKobiConfigWritePath() {
  if (!app.isPackaged) return path.join(process.cwd(), "kobi-config.json");
  return path.join(app.getPath("userData"), "kobi-config.json");
}

/** Okuma: userData varsa onu al, yoksa EXE dizinindekine bak (geriye donuk uyumluluk) */
function getKobiConfigReadPath() {
  if (!app.isPackaged) return path.join(process.cwd(), "kobi-config.json");
  const userDataPath = path.join(app.getPath("userData"), "kobi-config.json");
  if (fs.existsSync(userDataPath)) return userDataPath;
  const exeDirPath = path.join(path.dirname(process.execPath), "kobi-config.json");
  if (fs.existsSync(exeDirPath)) return exeDirPath;
  return userDataPath;
}

/** @deprecated Yazma icin getKobiConfigWritePath kullanin */
function getKobiConfigPathForMain() {
  return getKobiConfigWritePath();
}

function readKobiConfigObject() {
  const configPath = getKobiConfigReadPath();
  if (!fs.existsSync(configPath)) return {};
  const raw = fs.readFileSync(configPath, "utf8");
  const parsed = JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null ? parsed : {};
}

function getApiBaseUrlForMain() {
  try {
    const parsed = readKobiConfigObject();
    if (parsed?.apiUrl && typeof parsed.apiUrl === "string" && String(parsed.apiUrl).trim()) {
      return String(parsed.apiUrl).trim().replace(/\/$/, "");
    }
  } catch {
    // ignored
  }
  if (app.isPackaged && isAdminPackagedExe()) {
    return getDefaultApiUrlForPackagedAdmin();
  }
  return `http://localhost:${DEFAULT_KOBI_PORT}`;
}

/** apiUrl bu makineye mi (localhost, 127.0.0.1 veya yerel ag IPv4)? Uzak sunucu degilse gomulu sunucu baslatilir */
function isApiUrlThisMachine() {
  try {
    const u = new URL(getApiBaseUrlForMain());
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        const fam = net.family;
        const v4 = fam === "IPv4" || fam === 4;
        if (v4 && !net.internal && String(net.address) === h) return true;
      }
    }
  } catch {
    return true;
  }
  return false;
}

function httpRequestStatus(urlString, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlString);
    } catch (e) {
      reject(e);
      return;
    }
    const lib = u.protocol === "https:" ? https : http;
    const defaultPort = u.protocol === "https:" ? 443 : 80;
    const port = u.port ? Number(u.port) : defaultPort;
    const req = lib.request(
      {
        hostname: u.hostname,
        port,
        path: `${u.pathname}${u.search}`,
        method: "GET",
        timeout: timeoutMs ?? 2500
      },
      (res) => {
        res.resume();
        resolve(res.statusCode || 0);
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("timeout"));
    });
    req.end();
  });
}

/** Paketlenmis User: apiUrl yokken yerel ag /24 uzerinde Kobi sunucusunu ara */
function getLan24Prefixes() {
  const nets = os.networkInterfaces();
  const s = new Set();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const fam = net.family;
      const v4 = fam === "IPv4" || fam === 4;
      if (v4 && !net.internal && net.address) {
        const p = String(net.address).split(".");
        if (p.length === 4) s.add(`${p[0]}.${p[1]}.${p[2]}`);
      }
    }
  }
  return [...s];
}

async function probeKobiPublicSettings(baseUrl, timeoutMs) {
  const b = String(baseUrl).replace(/\/$/, "");
  try {
    const code = await httpRequestStatus(`${b}/public/settings`, timeoutMs);
    return code >= 200 && code < 300;
  } catch {
    return false;
  }
}

async function scanLanForKobiHttpServer() {
  const prefixes = getLan24Prefixes();
  if (prefixes.length === 0) return null;
  const port = DEFAULT_KOBI_PORT;
  const deadline = Date.now() + 14000;
  const batchSize = 56;
  for (const prefix of prefixes) {
    const hosts = [];
    for (let h = 1; h <= 254; h++) hosts.push(`${prefix}.${h}`);
    for (let i = 0; i < hosts.length; i += batchSize) {
      if (Date.now() > deadline) return null;
      const batch = hosts.slice(i, i + batchSize);
      const results = await Promise.all(
        batch.map((ip) => probeKobiPublicSettings(`http://${ip}:${port}`, 320))
      );
      const idx = results.findIndex(Boolean);
      if (idx !== -1) return `http://${batch[idx]}:${port}`;
    }
  }
  return null;
}

function notifyRendererLanDiscovery(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send("kobi-lan-discovery", payload);
  } catch {
    // ignored
  }
}

function notifyRendererKobiConfigUpdated() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send("kobi-config-updated");
  } catch {
    // ignored
  }
}

/** @returns {Promise<boolean>} Sunucu bulundu ve kaydedildi mi */
async function autoDiscoverKobiServerForPackagedUser() {
  if (!isUserPackagedExe()) return false;
  try {
    const raw = readKobiConfigObject();
    if (raw?.apiUrl && String(raw.apiUrl).trim()) return false;
  } catch {
    // devam
  }
  notifyRendererLanDiscovery({ status: "started" });
  let found;
  try {
    found = await scanLanForKobiHttpServer();
  } catch (e) {
    console.warn("LAN tarama hatasi:", e?.message || e);
    notifyRendererLanDiscovery({ status: "done", found: false });
    return false;
  }
  if (!found) {
    notifyRendererLanDiscovery({ status: "done", found: false });
    return false;
  }
  try {
    const configPath = getKobiConfigPathForMain();
    let obj = {};
    try {
      obj = readKobiConfigObject();
    } catch {
      obj = {};
    }
    obj.apiUrl = found.replace(/\/$/, "");
    fs.writeFileSync(configPath, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
    console.log("Otomatik sunucu adresi:", obj.apiUrl);
    notifyRendererLanDiscovery({ status: "done", found: true });
    notifyRendererKobiConfigUpdated();
    return true;
  } catch (e) {
    console.warn("Otomatik sunucu kaydi basarisiz:", e?.message || e);
    notifyRendererLanDiscovery({ status: "done", found: false });
    return false;
  }
}

/** Admin: diger PC'lerin baglanabilmesi icin Windows guvenlik duvari (TCP 4000) */
function ensureWindowsFirewallRuleForKobiServer() {
  if (process.platform !== "win32" || !isAdminPackagedExe()) return;
  const ruleName = "KobiTools Server TCP 4000";
  execFile(
    "netsh",
    [
      "advfirewall",
      "firewall",
      "add",
      "rule",
      `name=${ruleName}`,
      "dir=in",
      "action=allow",
      "protocol=TCP",
      "localport=4000",
      "profile=private,domain",
      "enable=yes"
    ],
    { windowsHide: true },
    (err) => {
      if (err) {
        console.warn("Guvenlik duvari kurali eklenemedi (yönetici olarak kurulum gerekebilir):", err.message || err);
      }
    }
  );
}

function httpGetJson(urlString, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlString);
    } catch (e) {
      reject(e);
      return;
    }
    const lib = u.protocol === "https:" ? https : http;
    const defaultPort = u.protocol === "https:" ? 443 : 80;
    const port = u.port ? Number(u.port) : defaultPort;
    const req = lib.request(
      {
        hostname: u.hostname,
        port,
        path: `${u.pathname}${u.search}`,
        method: "GET",
        timeout: timeoutMs ?? 8000
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          try {
            const sc = res.statusCode || 0;
            if (sc < 200 || sc >= 300) {
              reject(new Error(String(sc)));
              return;
            }
            const text = Buffer.concat(chunks).toString("utf8");
            resolve(JSON.parse(text));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("timeout"));
    });
    req.end();
  });
}

async function waitUntilPublicSettingsOk(baseUrl, maxAttempts, intervalMs) {
  const url = `${baseUrl.replace(/\/$/, "")}/public/settings`;
  const max = maxAttempts ?? 45;
  const gap = intervalMs ?? 120;
  for (let i = 0; i < max; i++) {
    try {
      const code = await httpRequestStatus(url, 900);
      if (code >= 200 && code < 300) return true;
    } catch {
      // devam
    }
    await new Promise((r) => setTimeout(r, gap));
  }
  return false;
}

/**
 * Sunucu paketi: esbuild cikisi; ELECTRON_RUN_AS_NODE ile ayni Admin.exe alt surec olarak calisir.
 */
function getEmbeddedServerScriptPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "kobi-server.cjs");
  }
  return path.join(__dirname, "..", "..", "server", "dist", "bundle.cjs");
}

function stopEmbeddedKobiServer() {
  if (!embeddedServerChild) return;
  const pid = embeddedServerChild.pid;
  try {
    if (process.platform === "win32" && pid) {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
    } else {
      embeddedServerChild.kill("SIGTERM");
    }
  } catch {
    // ignored
  }
  embeddedServerChild = null;
}

/**
 * Paketlenmis Admin: yerel API ise ve port bos ise resources/kobi-server.cjs
 * (Electron ile ayni ikili, ELECTRON_RUN_AS_NODE) alt surec olarak baslatilir.
 * Zaten ayakta sunucu varsa tekrar baslatilmaz.
 */
async function ensureEmbeddedKobiServerForAdmin() {
  if (!isAdminPackagedExe()) return;
  if (!isApiUrlThisMachine()) return;
  const scriptPath = getEmbeddedServerScriptPath();
  if (!fs.existsSync(scriptPath)) {
    console.warn("Gomulu sunucu betigi yok:", scriptPath);
    return;
  }
  const base = getApiBaseUrlForMain();
  try {
    const code = await httpRequestStatus(`${base}/public/settings`, 700);
    if (code >= 200 && code < 300) return;
  } catch {
    // sunucu yok veya erisilemiyor
  }
  const exeDir = path.dirname(process.execPath);
  try {
    embeddedServerChild = spawn(process.execPath, [scriptPath], {
      cwd: exeDir,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        KOBISAVE_DIR: path.join(app.getPath("userData"), "kobisave")
      },
      stdio: "ignore",
      windowsHide: true,
      detached: false
    });
    embeddedServerChild.on("error", (err) => console.error("Gomulu sunucu baslatilamadi:", err?.message || err));
    embeddedServerChild.on("exit", () => {
      embeddedServerChild = null;
    });
    const ready = await waitUntilPublicSettingsOk(base, 50, 120);
    if (!ready) {
      console.warn("Gomulu sunucu /public/settings yaniti vermedi (port veya guvenlik duvari?)");
    } else {
      ensureWindowsFirewallRuleForKobiServer();
    }
  } catch (e) {
    console.error(e);
  }
}

function getUserAppKeyForSocket() {
  try {
    const configPath = getKobiConfigReadPath();
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed?.userAppKey && typeof parsed.userAppKey === "string" && parsed.userAppKey.trim()) {
        return parsed.userAppKey.trim();
      }
    }
  } catch {
    // ignored
  }
  return "kobi-user-local-key";
}

function getAdminAppKeyForSocket() {
  try {
    const parsed = readKobiConfigObject();
    if (parsed?.adminAppKey && typeof parsed.adminAppKey === "string" && parsed.adminAppKey.trim()) {
      return parsed.adminAppKey.trim();
    }
  } catch {
    // ignored
  }
  return "kobi-admin-local-key";
}

function getKobisaveDirForEmbeddedServer() {
  return path.join(app.getPath("userData"), "kobisave");
}

function parseVersionFromFileName(name) {
  const m = /(\d+\.\d+\.\d+)/.exec(String(name || ""));
  return m ? m[1] : "";
}

function downloadFileToPath(urlString, destPath, timeoutMs = 600000) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(urlString);
    } catch (e) {
      reject(e);
      return;
    }
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.get(urlString, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        downloadFileToPath(res.headers.location, destPath, timeoutMs).then(resolve).catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const file = fs.createWriteStream(destPath);
      res.pipe(file);
      file.on("finish", () => file.close(() => resolve(destPath)));
      file.on("error", reject);
    });
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
  });
}

function refreshUserAnnouncementSettings() {
  const base = getApiBaseUrlForMain();
  httpGetJson(`${base}/public/settings`, 8000)
    .then((s) => {
      if (s && typeof s === "object") {
        userAnnouncementSoundEnabled = s.announcementSoundEnabled !== false;
      }
    })
    .catch(() => {});
}

/**
 * KobiTools-User.exe: Socket ana Node surecinde; pencere gizli / arka plan kisitli olsa da duyuru gelir.
 */
function startUserAnnouncementSocket() {
  if (!isUserPackagedExe()) return;
  try {
    const { io } = require("socket.io-client");
    const base = getApiBaseUrlForMain();
    refreshUserAnnouncementSettings();
    setInterval(refreshUserAnnouncementSettings, 60_000);
    if (userAnnouncementSocket) {
      try {
        userAnnouncementSocket.removeAllListeners();
        userAnnouncementSocket.disconnect();
      } catch {
        // ignored
      }
      userAnnouncementSocket = null;
    }
    const socket = io(base, {
      transports: ["polling", "websocket"],
      upgrade: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 10000,
      timeout: 20000,
      auth: {
        clientType: "user",
        appKey: getUserAppKeyForSocket(),
        silent: true
      }
    });
    socket.on("settings:update", (settings) => {
      if (settings && typeof settings === "object") {
        userAnnouncementSoundEnabled = settings.announcementSoundEnabled !== false;
      }
    });
    socket.on("announcement:new", (item) => {
      const sec = Number(item?.popupSeconds);
      const ms = Number.isFinite(sec) ? Math.max(2, Math.min(3600, Math.floor(sec))) * 1000 : 6000;
      showAnnouncementPopupWindow({
        title: String(item?.title ?? ""),
        message: String(item?.message ?? ""),
        durationMs: ms,
        theme: userAnnouncementTheme === "dark" ? "dark" : "light",
        soundEnabled: userAnnouncementSoundEnabled !== false,
        popupStyle: item?.popupStyle
      });
    });
    userAnnouncementSocket = socket;
  } catch (e) {
    console.error("Kullanici bildirim socketi baslatilamadi:", e?.message || e);
  }
}

function showOrRecreateMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    destroyPreviewWindow();
    createWindow();
    return;
  }

  if (mainWindow.webContents.isCrashed()) {
    destroyPreviewWindow();
    mainWindow.destroy();
    createWindow();
    return;
  }

  if (!mainWindow.isVisible()) mainWindow.show();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();

  if (previewWindow && !previewWindow.isDestroyed()) {
    previewWindow.show();
    positionBesideAdmin(mainWindow.getBounds(), previewWindow);
  }
}

let appInstanceActive = true;
if (app.isPackaged) {
  appInstanceActive = app.requestSingleInstanceLock();
  if (!appInstanceActive) {
    app.quit();
  } else {
    app.on("second-instance", () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        showOrRecreateMainWindow();
        mainWindow.webContents.send("already-running");
      }
    });
  }
}

function createWindow() {
  mainWindow = new BrowserWindow(baseWindowOpts());

  const devUrl = process.env.VITE_DEV_SERVER_URL || "http://localhost:5173";
  if (!app.isPackaged) {
    mainWindow.loadURL(devUrl);
  } else {
    const indexHtml = path.join(__dirname, "../dist/web/index.html");
    mainWindow.loadFile(indexHtml);
    mainWindow.webContents.on("did-fail-load", (_event, code, desc, url) => {
      const t = trayStrings();
      const html = `<!doctype html><html lang="${getTrayUILang()}"><head><meta charset="utf-8"/><title>${t.loadErrorTitle}</title></head>
        <body style="margin:0;padding:24px;font-family:Arial,sans-serif;background:#0f172a;color:#e5e7eb">
        <h2 style="color:#f97316">${t.loadErrorHeading}</h2>
        <p>${t.loadErrorCode} ${code}</p><p>${desc || ""}</p><p style="word-break:break-all;font-size:12px;color:#94a3b8">${url || ""}</p>
        <p>${t.loadErrorHint}</p>
        </body></html>`;
      mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    });

    mainWindow.webContents.on("render-process-gone", () => {
      destroyPreviewWindow();
      if (!mainWindow.isDestroyed()) {
        mainWindow.destroy();
      }
      createWindow();
    });
  }

  mainWindow.once("ready-to-show", () => {
    const workArea = screen.getPrimaryDisplay().workArea;
    const [windowWidth, windowHeight] = mainWindow.getSize();
    const x = workArea.x + workArea.width - windowWidth;
    const y = workArea.y + workArea.height - windowHeight;
    mainWindow.setPosition(Math.round(x), Math.round(y));
    mainWindow.show();
    if (shouldOpenUserPreviewWindow()) {
      createUserPreviewWindow();
    }
  });

  mainWindow.on("close", (event) => {
    if (!app.isQuiting) {
      event.preventDefault();
      mainWindow.hide();
      if (previewWindow && !previewWindow.isDestroyed()) {
        previewWindow.hide();
      }
    }
  });
}

function loadTrayIcon() {
  const candidates = [];
  if (app.isPackaged) {
    candidates.push(path.join(path.dirname(process.execPath), "tray-icon.png"));
  }
  candidates.push(path.join(__dirname, "tray-icon.png"));

  for (const iconPath of candidates) {
    try {
      if (fs.existsSync(iconPath)) {
        let img = nativeImage.createFromPath(iconPath);
        if (img.isEmpty()) continue;
        const { width, height } = img.getSize();
        const target = process.platform === "darwin" ? 22 : 16;
        if (width !== target || height !== target) {
          img = img.resize({ width: target, height: target });
        }
        return img;
      }
    } catch {
      // try next
    }
  }

  const iconSvg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">
      <rect x="0" y="0" width="16" height="16" rx="4" fill="#f97316" />
      <text x="8" y="11.5" text-anchor="middle" font-family="Arial, sans-serif" font-size="10" font-weight="700" fill="#ffffff">K</text>
    </svg>
  `;
  return nativeImage.createFromDataURL(`data:image/svg+xml;charset=UTF-8,${encodeURIComponent(iconSvg)}`);
}

/** Renderer: admin ust cubukta tray ile ayni goruntu */
function getTrayLogoDataUrl() {
  try {
    const img = loadTrayIcon();
    if (img.isEmpty()) return "";
    const png = img.toPNG();
    return `data:image/png;base64,${png.toString("base64")}`;
  } catch {
    return "";
  }
}

/** Araç resmi: dosya seç, en fazla ~400x240 JPEG (nativeImage, ek paket yok) */
const VEHICLE_IMG_MAX_W = 400;
const VEHICLE_IMG_MAX_H = 240;
const VEHICLE_JPEG_QUALITY = 82;

function pickVehicleImageFromDisk() {
  const parent = BrowserWindow.getFocusedWindow() || mainWindow;
  return dialog
    .showOpenDialog(parent || undefined, {
      title: "Araç resmi seç",
      filters: [{ name: "Resimler", extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"] }],
      properties: ["openFile"]
    })
    .then(({ canceled, filePaths }) => {
      if (canceled || !filePaths?.length) return { canceled: true, dataUrl: null };
      let img = nativeImage.createFromPath(filePaths[0]);
      if (img.isEmpty()) return { error: "empty", dataUrl: null };
      const { width: w, height: h } = img.getSize();
      if (w > VEHICLE_IMG_MAX_W || h > VEHICLE_IMG_MAX_H) {
        const ratio = Math.min(VEHICLE_IMG_MAX_W / w, VEHICLE_IMG_MAX_H / h);
        const nw = Math.max(1, Math.round(w * ratio));
        const nh = Math.max(1, Math.round(h * ratio));
        img = img.resize({ width: nw, height: nh });
      }
      const buf = img.toJPEG(VEHICLE_JPEG_QUALITY);
      const dataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
      return { dataUrl };
    })
    .catch((e) => ({ error: e.message || "failed", dataUrl: null }));
}

function createTray() {
  const t = trayStrings();
  tray = new Tray(loadTrayIcon());
  const contextMenu = Menu.buildFromTemplate([
    {
      label: t.show,
      click: () => {
        showOrRecreateMainWindow();
      }
    },
    {
      label: t.hide,
      click: () => {
        mainWindow?.hide();
        if (previewWindow && !previewWindow.isDestroyed()) {
          previewWindow.hide();
        }
      }
    },
    {
      label: t.alwaysOnTop,
      type: "checkbox",
      click: (menuItem) => mainWindow?.setAlwaysOnTop(menuItem.checked)
    },
    {
      label: t.info,
      click: () => {
        if (infoWindow && !infoWindow.isDestroyed()) {
          infoWindow.show();
          infoWindow.focus();
          return;
        }
        const ti = trayStrings();
        infoWindow = new BrowserWindow({
          ...appIconForWindow(),
          width: 340,
          height: 268,
          resizable: false,
          maximizable: false,
          minimizable: false,
          fullscreenable: false,
          autoHideMenuBar: true,
          center: true,
          alwaysOnTop: true,
          frame: true,
          skipTaskbar: true,
          backgroundColor: "#ffffff"
        });
        const html = `
          <!doctype html>
          <html lang="${getTrayUILang()}">
          <head>
            <meta charset="UTF-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            <title>${ti.infoTitle}</title>
            <style>
              body { margin:0; background:#ffffff; color:#111827; font-family:Arial,sans-serif; }
              .wrap { height:100vh; display:grid; place-items:center; padding:12px; box-sizing:border-box; }
              .card { width:280px; background:#ffffff; border:1px solid #e5e7eb; border-radius:12px; padding:16px; box-shadow:0 4px 15px rgba(0,0,0,.08); }
              h3 { margin:0 0 10px 0; font-size:20px; color:#111827; }
              p { margin:6px 0; font-size:14px; }
              .muted { color:#6b7280; }
              .support-email { margin:10px 0 0 0; font-size:12px; text-align:center; line-height:1.35; word-break:break-word; }
              .support-email a { color:#2563eb; text-decoration:none; }
              .copyright { margin:12px 0 0 0; padding-top:10px; border-top:1px solid #e5e7eb; font-size:11px; color:#6b7280; text-align:center; line-height:1.35; }
            </style>
          </head>
          <body>
            <div class="wrap">
              <div class="card">
                <h3>KobiTools</h3>
                <p><span class="muted">${ti.infoVersion}</span> ${app.getVersion()}</p>
                <p><span class="muted">${ti.infoStatus}</span> ${ti.infoStatusActive}</p>
                <p class="support-email"><a href="mailto:${KOBITOOLS_SUPPORT_EMAIL}">${KOBITOOLS_SUPPORT_EMAIL}</a></p>
                <p class="copyright">${ti.infoCopyright}</p>
              </div>
            </div>
          </body>
          </html>
        `;
        infoWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        infoWindow.on("closed", () => {
          infoWindow = null;
        });
      }
    },
    {
      label: t.settings,
      click: () => {
        showOrRecreateMainWindow();
        mainWindow?.webContents?.send("open-settings");
      }
    },
    { type: "separator" },
    {
      label: t.quit,
      click: () => {
        app.isQuiting = true;
        app.quit();
      }
    }
  ]);
  tray.setToolTip(t.tooltip);
  tray.setContextMenu(contextMenu);
  tray.on("double-click", () => {
    showOrRecreateMainWindow();
  });
}

if (appInstanceActive) {
  ipcMain.handle("toggle-always-on-top", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const state = !mainWindow.isAlwaysOnTop();
    mainWindow.setAlwaysOnTop(state);
    return state;
  });
  ipcMain.handle("get-app-info", () => ({
    name: "KobiTools",
    version: app.getVersion()
  }));

  ipcMain.handle("get-tray-logo-data-url", () => getTrayLogoDataUrl());

  ipcMain.handle("pick-vehicle-image", () => pickVehicleImageFromDisk());

  /** Anlik bildirim: ana pencere gizli olsa bile sag alt, her zaman ustte */
  ipcMain.handle("show-announcement-popup", (_e, payload) => {
    if (!payload || typeof payload !== "object") return false;
    setImmediate(() => {
      showAnnouncementPopupWindow({
        title: payload.title,
        message: payload.message,
        durationMs: payload.durationMs,
        theme: payload.theme === "dark" ? "dark" : "light",
        soundEnabled: payload.soundEnabled,
        popupStyle: payload.popupStyle
      });
    });
    return true;
  });

  ipcMain.handle("get-runtime-config", () => {
    try {
      let parsed = {};
      try {
        parsed = readKobiConfigObject();
      } catch (e) {
        return {
          _error: e.message || String(e),
          ...(app.isPackaged && isAdminPackagedExe()
            ? { apiUrl: getDefaultApiUrlForPackagedAdmin() }
            : {})
        };
      }
      if (app.isPackaged && isAdminPackagedExe()) {
        if (!parsed.apiUrl || typeof parsed.apiUrl !== "string" || !String(parsed.apiUrl).trim()) {
          parsed = { ...parsed, apiUrl: getDefaultApiUrlForPackagedAdmin() };
        }
      }
      return parsed;
    } catch (e) {
      const out = { _error: e.message || String(e) };
      if (app.isPackaged && isAdminPackagedExe()) {
        out.apiUrl = getDefaultApiUrlForPackagedAdmin();
      }
      return out;
    }
  });

  ipcMain.handle("save-kobi-config", (_e, payload) => {
    try {
      const configPath = getKobiConfigPathForMain();
      let obj = {};
      try {
        obj = readKobiConfigObject();
      } catch {
        obj = {};
      }
      if (payload && typeof payload === "object") {
        if (payload.apiUrl !== undefined) {
          const s = String(payload.apiUrl ?? "").trim().replace(/\/$/, "");
          if (s) obj.apiUrl = s;
        }
        if (payload.userAppKey !== undefined) {
          const k = String(payload.userAppKey ?? "").trim();
          if (k) obj.userAppKey = k;
        }
      }
      fs.writeFileSync(configPath, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
      notifyRendererKobiConfigUpdated();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  });

  ipcMain.handle("hide-window", () => {
    mainWindow?.hide();
    if (previewWindow && !previewWindow.isDestroyed()) {
      previewWindow.hide();
    }
  });
  ipcMain.handle("show-main-window", () => {
    showOrRecreateMainWindow();
  });
  ipcMain.handle("quit-app", () => {
    app.isQuiting = true;
    app.quit();
  });

  app.on("before-quit", () => {
    destroyReminderCenterWindow();
    if (userReminderTickTimer) {
      clearInterval(userReminderTickTimer);
      userReminderTickTimer = null;
    }
    destroyAnnouncementPopupWindow();
    stopEmbeddedKobiServer();
    try {
      if (userAnnouncementSocket) {
        userAnnouncementSocket.disconnect();
        userAnnouncementSocket = null;
      }
    } catch {
      // ignored
    }
  });

  ipcMain.handle("get-notification-mode", () => Boolean(app.isPackaged && isUserPackagedExe()));

  ipcMain.handle("get-user-reminders", () => {
    if (!shouldScheduleUserReminders()) return [];
    return userRemindersList;
  });

  ipcMain.handle("save-user-reminders", (_e, list) => {
    if (!shouldScheduleUserReminders()) return { ok: false, reminders: [] };
    userRemindersList = normalizeUserRemindersList(list);
    persistUserRemindersToDisk();
    broadcastUserRemindersUpdated();
    return { ok: true, reminders: userRemindersList };
  });

  ipcMain.on("user-popup-theme", (_e, theme) => {
    userAnnouncementTheme = theme === "dark" ? "dark" : "light";
  });

  ipcMain.handle("take-screenshot", async () => {
    try {
      const { desktopCapturer } = require("electron");
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width, height } = primaryDisplay.size;
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width, height }
      });
      if (!sources.length) return null;
      const jpegBuf = sources[0].thumbnail.toJPEG(80);
      return `data:image/jpeg;base64,${jpegBuf.toString("base64")}`;
    } catch {
      return null;
    }
  });

  ipcMain.handle("stage-user-update-installer", async () => {
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: "Kullanici guncelleme kurulumu secin",
        properties: ["openFile"],
        filters: [{ name: "Kurulum", extensions: ["exe"] }]
      });
      if (canceled || !filePaths?.[0]) return { ok: false, cancelled: true };
      const src = filePaths[0];
      const dir = path.join(getKobisaveDirForEmbeddedServer(), "updates");
      fs.mkdirSync(dir, { recursive: true });
      const dest = path.join(dir, "KobiTools-User-Setup.exe");
      fs.copyFileSync(src, dest);
      const version = parseVersionFromFileName(path.basename(src)) || app.getVersion();
      fs.writeFileSync(
        path.join(dir, "user-update-meta.json"),
        `${JSON.stringify({ version, stagedAt: new Date().toISOString() }, null, 2)}\n`,
        "utf8"
      );
      return { ok: true, meta: { available: true, version, size: fs.statSync(dest).size } };
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  });

  ipcMain.handle("apply-remote-user-update", async (_e, payload) => {
    if (!isUserPackagedExe()) {
      return { ok: false, error: "not_user_packaged" };
    }
    try {
      let downloadUrl = String(payload?.downloadUrl ?? "").trim();
      if (!downloadUrl) {
        downloadUrl = `${getApiBaseUrlForMain().replace(/\/$/, "")}/public/user-update-installer`;
      } else if (downloadUrl.startsWith("/")) {
        downloadUrl = `${getApiBaseUrlForMain().replace(/\/$/, "")}${downloadUrl}`;
      }
      const tempDir = path.join(app.getPath("temp"), "kobitools-update");
      fs.mkdirSync(tempDir, { recursive: true });
      const dest = path.join(tempDir, "KobiTools-User-Setup.exe");
      await downloadFileToPath(downloadUrl, dest);
      const child = spawn(dest, ["/S"], { detached: true, stdio: "ignore", windowsHide: true });
      child.unref();
      app.isQuiting = true;
      setTimeout(() => app.quit(), 400);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  });

  ipcMain.handle("save-screenshot-to-desktop", (_e, dataUrl) => {
    try {
      const desktopDir = app.getPath("desktop");
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const filePath = path.join(desktopDir, `ekran-goruntusu-${ts}.jpg`);
      const base64Data = String(dataUrl ?? "").replace(/^data:image\/\w+;base64,/, "");
      fs.writeFileSync(filePath, Buffer.from(base64Data, "base64"));
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  });

  ipcMain.on("admin-set-preview-theme", (_e, theme) => {
    const t = theme === "dark" ? "dark" : "light";
    if (previewWindow && !previewWindow.isDestroyed()) {
      previewWindow.webContents.send("preview-theme-update", t);
    }
  });

  app.whenReady().then(async () => {
    if (process.platform === "win32") {
      app.setAppUserModelId("com.kobitools.desktop");
    }
    registerOpenAtLogin();
    createWindow();
    createTray();
    startUserAnnouncementSocket();
    startUserReminderScheduler();
    if (isUserPackagedExe()) {
      void autoDiscoverKobiServerForPackagedUser();
    }
    void ensureEmbeddedKobiServerForAdmin();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.once("did-finish-load", () => {
        try {
          mainWindow.webContents.setBackgroundThrottling(false);
        } catch {
          // ignored
        }
      });
    }
  });

  app.on("activate", () => {
    showOrRecreateMainWindow();
  });
}
