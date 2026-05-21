import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { io } from "socket.io-client";

const DEFAULT_API_URL = import.meta.env.VITE_API_URL || "http://localhost:4000";
/** Electron (ozellikle Win7 / yavas ag) icin HTTP istekleri */
const AXIOS_REQ_CFG = { timeout: 20000 };
const APP_VARIANT = import.meta.env.VITE_APP_VARIANT || "user";
/** Admin Mini Not: görünen ad (mini not adı) alanı */
const MINI_NOTE_NAME_MAX = 25;
/** Bağlı kullanıcı görünen adı (IP ile sabit; sunucu ile aynı) */
const USER_IP_LABEL_MAX = 22;
/** Admin: pencere başlığı (sunucu ile aynı üst sınır) */
const WINDOW_TITLE_MAX = 25;
/** Hatırlatma notu (yerel + sunucu doğrulaması Electron’da) */
const REMINDER_NOTE_MAX = 50;
/** Kullanıcı / önizleme: en fazla hatırlatma (main.cjs ile aynı) */
const USER_REMINDERS_MAX = 7;
/** Admin: yemek bilgisi metni (sunucu) */
const MEAL_INFO_MAX = 500;
/** Aylık YemekListe JSON (sunucu) */
const MEAL_PROGRAM_JSON_MAX = 65536;
/** Kullanıcı alt bandı kayan duyuru metni (sunucu ile aynı) */
const USER_TICKER_MAX = 77;
const USER_TICKER_COLORS = [
  { id: "blue", hex: "#2563eb" },
  { id: "red", hex: "#dc2626" },
  { id: "green", hex: "#059669" },
  { id: "orange", hex: "#ea580c" },
  { id: "purple", hex: "#7c3aed" },
  { id: "teal", hex: "#0d9488" },
  { id: "rose", hex: "#e11d48" },
  { id: "slate", hex: "#475569" }
];
const USER_PANEL_KEYS = ["rates", "meal", "firms", "vehicles", "quickapps"];

function normalizeUserPanelOrderClient(raw) {
  const input = Array.isArray(raw) ? raw : [];
  const picked = [];
  for (const key of input) {
    const k = String(key ?? "").trim().toLowerCase();
    if (!USER_PANEL_KEYS.includes(k)) continue;
    if (picked.includes(k)) continue;
    picked.push(k);
  }
  for (const k of USER_PANEL_KEYS) {
    if (!picked.includes(k)) picked.push(k);
  }
  return picked;
}

function normalizeUserTickerColorClient(raw) {
  const s = String(raw ?? "blue")
    .trim()
    .toLowerCase();
  return USER_TICKER_COLORS.some((c) => c.id === s) ? s : "blue";
}

function getUserTickerHex(id) {
  return USER_TICKER_COLORS.find((c) => c.id === id)?.hex ?? "#2563eb";
}

function isValidMealProgramShape(obj) {
  if (!obj || typeof obj !== "object") return false;
  const yil = Number(obj.yil);
  const ay = Number(obj.ay);
  if (!Number.isFinite(yil) || yil < 2000 || yil > 2100) return false;
  if (!Number.isFinite(ay) || ay < 1 || ay > 12) return false;
  if (!Array.isArray(obj.gunler)) return false;
  return true;
}

function getMealLinesForLocalDate(program, y, m, day) {
  if (!isValidMealProgramShape(program)) return null;
  if (program.yil !== y || program.ay !== m) return null;
  const row = program.gunler.find((g) => Number(g?.gun) === day);
  if (!row) return null;
  const keys = ["yemek1", "yemek2", "yemek3", "yemek4"];
  const lines = keys.map((k) => String(row[k] ?? "").trim()).filter(Boolean);
  if (lines.length === 0) return null;
  return lines.join("\n");
}

/** Yerel tarih: kullanıcı bilgisayarının günü */
function getMealDisplayForToday(mealProgramJson, mealInfoFallback) {
  const d = new Date();
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const raw = String(mealProgramJson ?? "").trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      const lines = getMealLinesForLocalDate(parsed, y, m, day);
      if (lines !== null) return lines;
    } catch {
      // ignore
    }
  }
  return String(mealInfoFallback ?? "").trim();
}

/** Bugün için JSON: 4 hücre [y1,y2,y3,y4]; hepsi boşsa null (yedek metne düşülür). */
function getMealProgramYemekCellsForToday(mealProgramJson) {
  const raw = String(mealProgramJson ?? "").trim();
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const d = new Date();
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  if (!isValidMealProgramShape(parsed)) return null;
  if (parsed.yil !== y || parsed.ay !== m) return null;
  const row = parsed.gunler.find((g) => Number(g?.gun) === day);
  if (!row) return null;
  const keys = ["yemek1", "yemek2", "yemek3", "yemek4"];
  const cells = keys.map((k) => String(row[k] ?? "").trim());
  if (cells.every((c) => !c)) return null;
  return cells;
}

function MealYemekGrid({ cells }) {
  if (!cells?.length) return null;
  return (
    <div className="user-meal-grid">
      {cells.map((s, i) => (
        <span key={i} className="user-meal-grid-cell">
          {s || "\u00A0"}
        </span>
      ))}
    </div>
  );
}

function formatMealJsonSummary(str, t) {
  const s = String(str ?? "").trim();
  if (!s) return "";
  try {
    const o = JSON.parse(s);
    if (!isValidMealProgramShape(o)) return "";
    return t.mealJsonSummary
      .replace("{yil}", String(o.yil))
      .replace("{ay}", String(o.ay))
      .replace("{n}", String(o.gunler?.length ?? 0));
  } catch {
    return "";
  }
}

function normalizeClientReminders(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((r) => r && typeof r === "object" && r.id != null && Number.isFinite(Number(r.atMs)))
    .map((r) => ({
      id: String(r.id),
      note: String(r.note ?? "").trim().slice(0, REMINDER_NOTE_MAX),
      atMs: Number(r.atMs)
    }))
    .sort((a, b) => a.atMs - b.atMs)
    .slice(0, USER_REMINDERS_MAX);
}

/** Sunucu ile ayni anahtarlar (bildirim popup renkleri) */
const ANNOUNCEMENT_POPUP_STYLES = ["white", "amber", "orange", "cyan", "rose", "green"];

const MAX_SCHEDULED_NOTIFICATIONS = 20;

function normalizePopupStyleClient(raw) {
  const s = String(raw ?? "white")
    .trim()
    .toLowerCase();
  return ANNOUNCEMENT_POPUP_STYLES.includes(s) ? s : "white";
}

function getPopupStyleLabel(t, id) {
  switch (id) {
    case "white":
      return t.popupStyleWhite;
    case "amber":
      return t.popupStyleAmber;
    case "orange":
      return t.popupStyleOrange;
    case "cyan":
      return t.popupStyleCyan;
    case "rose":
      return t.popupStyleRose;
    case "green":
      return t.popupStyleGreen;
    default:
      return id;
  }
}

function isUserPreviewWindow() {
  if (typeof window === "undefined") return false;
  try {
    return new URLSearchParams(window.location.search).get("kobiPreview") === "user";
  } catch {
    return false;
  }
}

/** Admin EXE: ikinci pencerede user arayuzu (User.exe calismaz) */
const IS_USER_PREVIEW = isUserPreviewWindow();
const IS_ADMIN_APP = APP_VARIANT === "admin" && !IS_USER_PREVIEW;

/** Tarayıcı / dev: dosya seçildiğinde Electron ile aynı maks. boyut (JPEG) */
const VEHICLE_IMG_MAX_W = 400;
const VEHICLE_IMG_MAX_H = 240;
const QUICK_APP_IMG_MAX = 96;

function normalizeQuickAppsSlotCountClient(raw) {
  return Number(raw) === 9 ? 9 : 6;
}

function buildQuickAppSlotList(items, slotCount) {
  const count = normalizeQuickAppsSlotCountClient(slotCount);
  const slots = Array.from({ length: count }, () => null);
  for (const item of Array.isArray(items) ? items : []) {
    const s = Number(item?.slot);
    if (!Number.isFinite(s) || s < 0 || s >= count || slots[s]) continue;
    slots[s] = item;
  }
  return slots;
}

function slotsDraftFromQuickAppsPayload(payload) {
  const count = normalizeQuickAppsSlotCountClient(payload?.slotCount);
  const slots = Array.from({ length: count }, () => ({
    label: "",
    url: "",
    logoUrl: ""
  }));
  for (const item of payload?.items || []) {
    const s = Number(item?.slot);
    if (!Number.isFinite(s) || s < 0 || s >= count) continue;
    slots[s] = {
      label: `${item.label ?? ""}`,
      url: `${item.url ?? ""}`,
      logoUrl: `${item.logoUrl ?? ""}`
    };
  }
  return slots;
}

function openQuickAppLink(rawUrl) {
  const url = String(rawUrl ?? "").trim();
  if (!url) return;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return;
    window.open(u.href, "_blank", "noopener,noreferrer");
  } catch {
    // ignore
  }
}

function shrinkImageFileToDataUrl(file, maxW = VEHICLE_IMG_MAX_W, maxH = VEHICLE_IMG_MAX_H) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (w <= 0 || h <= 0) {
        reject(new Error("bad"));
        return;
      }
      const ratio = Math.min(maxW / w, maxH / h, 1);
      const nw = Math.max(1, Math.round(w * ratio));
      const nh = Math.max(1, Math.round(h * ratio));
      const canvas = document.createElement("canvas");
      canvas.width = nw;
      canvas.height = nh;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        reject(new Error("ctx"));
        return;
      }
      ctx.drawImage(img, 0, 0, nw, nh);
      resolve(canvas.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("load"));
    };
    img.src = url;
  });
}

/** Muayene tarihi ile bugün aynı takvim ayı/yılında mı (uyarı) */
function isVehicleInspectionDueThisMonth(inspectionDateStr) {
  if (!inspectionDateStr || typeof inspectionDateStr !== "string") return false;
  const part = inspectionDateStr.trim().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(part)) return false;
  const now = new Date();
  const cur = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  return part === cur;
}

function formatVehicleInspectionDate(iso, lang) {
  if (!iso || typeof iso !== "string") return "—";
  const s = iso.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return "—";
  const d = new Date(`${s}T12:00:00`);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(lang === "en" ? "en-GB" : "tr-TR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  });
}

/** Taslakta imageUrl "" ise sunucu URL'sine dönme (|| hatası) */
function vehicleDisplayImageUrl(draft, serverVehicle) {
  if (draft && Object.prototype.hasOwnProperty.call(draft, "imageUrl")) {
    return draft.imageUrl ?? "";
  }
  return serverVehicle?.imageUrl ?? "";
}
const ADMIN_APP_KEY = import.meta.env.VITE_ADMIN_APP_KEY || "kobi-admin-local-key";
const USER_APP_KEY = import.meta.env.VITE_USER_APP_KEY || "kobi-user-local-key";
const i18n = {
  tr: {
    noLogin: "Kullanıcı Sürümü",
    adminMode: "Admin Sürümü",
    rates: "Canlı Döviz Kurları",
    rateSource1: "Kaynak Para 1",
    rateTarget1: "Hedef Para 1",
    rateSource2: "Kaynak Para 2",
    rateTarget2: "Hedef Para 2",
    saveRates: "Döviz Ayarını Kaydet/Güncelle",
    rateDataSourceHeading: "Kur verisi kaynağı",
    rateDataSourceBank: "ECB (Avrupa Merkez Bankası) referans kurları",
    rateDataSourceSchedule:
      "Sunucunun yerel saatine göre günde üç kez (10:00, 12:00 ve 14:00) güncellenir; sürekli arka planda istek atılmaz.",
    announcements: "Duyurular",
    vehicles: "Araçlar",
    companyVehicles: "Şirket Araçları",
    tryText: "TL",
    addAnnouncement: "Bildirim Ekle",
    publishTimeLabel: "Günlük yayın saati",
    publishTimeHelp: "Sunucunun yerel saati. Bu kayıt, değiştirilene kadar her gün bu saatte kullanıcılara gösterilir.",
    publishTimeInvalid: "Geçerli bir saat seçin (SS:DD).",
    popupDurationSeconds: "Ekranda kalma süresi (sn)",
    settings: "Pencere Başlık Ayarı",
    logoUrl: "Logo URL",
    save: "Kaydet",
    edit: "Düzenle",
    delete: "Sil",
    cancel: "İptal",
    yes: "Evet",
    no: "Hayır",
    update: "Güncelle",
    saveVehicle: "Araç Verisini Kaydet",
    deleteVehicle: "Aracı sil",
    addVehicle: "Yeni Araç Ekle",
    vehicleLimitReached: "Maksimum 4 araç sınırına ulaşıldı",
    title: "Başlık",
    message: "Mesaj",
    author: "Yazan Kişi",
    by: "Yazan",
    km: "KM",
    fuel: "Yakıt",
    fuelType: "Yakıt Türü",
    plate: "Plaka",
    imageUrl: "Resim URL",
    vehicleImage: "Araç resmi",
    vehicleImagePick: "Dosyadan seç",
    vehicleImageOptionalUrl: "İsteğe bağlı URL",
    vehicleImageHint:
      "Dosya en fazla 400×240 piksele kadar küçültülür (JPEG). İsterseniz aşağıya internet adresi de yazabilirsiniz.",
    vehicleImageClear: "Resmi kaldır",
    vehicleInspection: "Muayene tarihi",
    diesel: "Mazot",
    gasoline: "Benzin",
    lpg: "LPG",
    lastUpdated: "Son güncelleme",
    connectionError: "Sunucuya bağlanılamadı",
    appSettings: "Uygulama Ayarları",
    theme: "Tema",
    light: "Gündüz",
    dark: "Gece",
    language: "Dil",
    turkish: "Türkçe",
    english: "İngilizce",
    close: "Kapat",
    info: "Bilgi",
    version: "Sürüm",
    rightsReserved: "© KobiTools. Tüm hakları saklıdır.",
    alreadyRunningTitle: "Uyarı",
    alreadyRunningMessage: "Uygulama zaten çalışıyor",
    firms: "Mini Not",
    firmName: "Mini not",
    firmColor: "Görünüm rengi",
    firmDescription: "Açıklama (hover)",
    firmOrder: "Sıra",
    addFirm: "Mini not ekle",
    saveFirm: "Mini not kaydet",
    deleteFirm: "Sil",
    adminTabGeneral: "Genel",
    userTickerSection: "Duyuru",
    userTickerHelp:
      "Bu metin kullanıcı ekranının en altındaki bantta seçilen renkte soldan sağa kayarak gösterilir. En fazla 77 karakter.",
    userTickerColorLabel: "Yazı rengi",
    userPanelOrderHeading: "Kullanıcı panel sırası",
    userPanelOrderHelp:
      "Başlık ve alt duyuru bandı sabittir; canlı döviz, menü, mini not, şirket araçları ve uygulamalar panellerinin sırasını değiştirebilirsiniz.",
    moveUp: "Yukarı",
    moveDown: "Aşağı",
    adminTabRates: "Döviz",
    adminTabFirms: "Not",
    adminTabNews: "Bildirim",
    adminTabVehicles: "Araçlar",
    adminTabQuickApps: "Uygulamalar",
    adminTabOther: "Diğer",
    quickAppsSectionHeading: "Hızlı uygulamalar",
    quickAppsAdminSection: "Uygulamalar ayarları",
    quickAppsTitleLabel: "Kullanıcı paneli başlığı",
    quickAppsTitleHelp: "Bu metin kullanıcı ekranındaki uygulamalar kutusunun başlığıdır.",
    quickAppsTitlePreview: "Kullanıcıda görünecek",
    quickAppsGridSizeLabel: "Logo düzeni",
    quickAppsGrid6: "3×2 (6 logo)",
    quickAppsGrid9: "3×3 (9 logo)",
    quickAppsSlotLabel: "Kutu",
    quickAppsUrlLabel: "Bağlantı (https)",
    quickAppsLogoLabel: "Logo",
    quickAppsChooseLogo: "Logo seç",
    quickAppsClearSlot: "Temizle",
    quickAppsSave: "Uygulamaları kaydet",
    quickAppsEmptySlot: "Boş",
    quickAppsOpenHint: "Logoya tıklayarak uygulamayı açın",
    firmHint: "İmleci mini not üzerine getirince açıklama görünür.",
    firmsSectionIntro: "Mini not bölüm açıklaması",
    firmsSectionIntroHelp: "Bu metin kullanıcıda mini not başlığının hemen altında görünür.",
    firmsSectionHeading: "Mini not başlığı",
    firmsSectionHeadingHelp: "Bu kutudaki başlık kullanıcı ekranında Mini Not başlığı olur.",
    saveMiniNoteTitle: "Mini not başlığını kaydet",
    saveFirmsIntro: "Mini not bölüm açıklamasını kaydet",
    sentNotifications: "Yapılan Bildirimler",
    noFirmsYet: "Henüz firma yok.",
    remindersHeading: "Hatırlatmalar",
    remindersPersonal: "(kullanıcıya özel)",
    reminderNote: "Not",
    reminderDate: "Tarih",
    reminderTime: "Saat",
    reminderHourPlaceholder: "SS",
    reminderMinPlaceholder: "DD",
    addReminder: "Hatırlatma ekle",
    noRemindersYet: "Henüz hatırlatma yok.",
    mealSectionHeading: "Günün menüsü",
    mealInfoLabel: "Yemek bilgisi",
    mealJsonUploadLabel: "Aylık menü listesi (JSON)",
    mealJsonChooseFile: "JSON dosyası seç",
    mealJsonInvalid: "Geçersiz dosya. YemekListe formatı (program, yıl, ay, gunler) gerekli.",
    mealJsonSummary: "Yüklü program: {yil} / ay {ay} · {n} gün",
    mealJsonClear: "Programı kaldır",
    mealJsonNoFile: "Henüz aylık JSON yüklenmedi.",
    mealInfoFallbackHelp:
      "Yedek metin: JSON yoksa, ay uyuşmazsa veya bugünün satırı boşsa kullanıcıda bu gösterilir.",
    reminderNotePlaceholder: "Kısa not (en fazla 50 karakter)",
    reminderWhen: "Zaman",
    reminderChars: "karakter",
    refresh: "Yenile",
    refreshing: "Yenileniyor…",
    minimizeToTray: "Tray'e küçült",
    saveSuccess: "Kayıt başarılı",
    saveFailed: "Kayıt başarısız",
    panelOrderOldServer:
      "Panel sırası kaydedilemedi: port 4000'de eski API çalışıyor. Tüm pencereleri kapatıp npm run dev:desktop:full ile yeniden başlatın.",
    panelOrderMismatch:
      "Panel sırası sunucuda farklı kaydedildi. API'yi yeniden başlatın (npm run dev:desktop:full).",
    connectedUsers: "Bağlı kullanıcılar",
    noConnectedUsers: "Şu an bağlı kullanıcı yok.",
    showUserWindow: "Zorla göster",
    screenshotUser: "Ekran çek",
    screenshotPending: "...",
    screenshotSaved: "Masaüstüne kaydedildi",
    screenshotFailed: "Alınamadı",
    userUpdateSection: "Kullanıcı program güncellemesi",
    userUpdateStageHelp:
      "Bir kez kullanıcı kurulum dosyasını (EXE) yükleyin; bağlı kullanıcılara tek tıkla güncelleme gönderebilirsiniz.",
    userUpdateStageBtn: "Güncelleme paketini yükle",
    userUpdateStaged: "Hazır paket sürümü: {version}",
    userUpdateNotStaged: "Henüz güncelleme paketi yüklenmedi.",
    pushUserUpdate: "Programı güncelle",
    pushUserUpdatePending: "Gönderiliyor…",
    pushUserUpdateNoPackage: "Önce güncelleme paketini yükleyin.",
    pushUserUpdateSent: "Güncelleme isteği gönderildi",
    userUpdateOfferTitle: "Program güncellemesi",
    userUpdateOfferBody:
      "Yönetici sürüm {version} güncellemesini gönderdi. Kurulum birkaç dakika sürebilir; program yeniden başlayacaktır.",
    userUpdateOfferInstall: "Şimdi güncelle",
    userUpdateOfferLater: "Sonra",
    userUpdateApplying: "Güncelleme indiriliyor ve kuruluyor…",
    userUpdateApplyFailed: "Güncelleme başarısız",
    adminPresenceOnline: "Sunucu / yönetici bağlantısı aktif",
    adminPresenceOffline: "Yönetici bağlantısı yok — ayarlar senkron olmayabilir",
    userOnline: "Çevrimiçi",
    userOffline: "Çevrimdışı",
    userDisconnectedAt: "Son görülme",
    userConnectedAt: "Bağlantı",
    userSlot: "Kullanıcı",
    userSessionPc: "Bilgisayar",
    userSessionIp: "IP",
    userSessionDisplayName: "Görünen ad",
    userSessionDisplayNameHelp: "IP adresine sabitlenir; boş kayıtta isim silinir.",
    announcementSoundOn: "Bildirim uyarı sesi",
    announcementSoundHelp: "Açıkken bildirim penceresi açıldığında kısa bir uyarı sesi çalar.",
    popupStyleHeading: "Bildirim penceresi rengi",
    popupStyleHelp: "Seçim kaydedildiğinde kullanıcıda açılan bildirim penceresi bu renkte görünür.",
    popupStyleWhite: "Beyaz",
    popupStyleAmber: "Sarı",
    popupStyleOrange: "Turuncu",
    popupStyleCyan: "Turkuaz",
    popupStyleRose: "Pembe",
    popupStyleGreen: "Yeşil",
    reminderLimitReached: "En fazla 7 hatırlatma eklenebilir.",
    reminderPastTime: "Geçmiş bir tarih veya saat seçilemez.",
    userServerSetupTitle: "Sunucu adresi",
    userServerSetupHint:
      "İlk açılışta aynı yerel ağda sunucu (TCP 4000) otomatik aranır. Bulunamazsa Admin’in kurulu olduğu bilgisayarın IP’sini yazın (ör. 192.168.1.10). Ayarlar kullanıcı profilinizde saklanır.",
    userServerDiscovering: "Yerel ağda sunucu aranıyor…",
    userServerUrlPlaceholder: "192.168.1.10 veya http://192.168.1.10:4000",
    userServerSave: "Kaydet",
    userServerUseLocalhost: "Sunucu bu bilgisayarda (localhost)",
    userServerEditUrl: "Sunucu adresini değiştir",
    userServerPasswordTitle: "Kurulum şifresi",
    userServerPasswordHint: "Sunucu adresini girmek veya değiştirmek için yönetici kurulum şifresini girin.",
    userServerPasswordPlaceholder: "Şifre",
    userServerPasswordContinue: "Devam",
    userServerPasswordWrong: "Şifre hatalı.",
    userServerInvalidUrl: "Geçerli bir adres girin.",
    announcementTitleRequired: "Lütfen bildirim için bir başlık girin.",
    announcementMessageRequired: "Lütfen bildirim için bir mesaj girin."
  },
  en: {
    noLogin: "User Version",
    adminMode: "Admin Version",
    rates: "Live Exchange Rates",
    rateSource1: "Source Currency 1",
    rateTarget1: "Target Currency 1",
    rateSource2: "Source Currency 2",
    rateTarget2: "Target Currency 2",
    saveRates: "Save / update exchange settings",
    rateDataSourceHeading: "Exchange rate data source",
    rateDataSourceBank: "ECB (European Central Bank) reference rates",
    rateDataSourceSchedule:
      "Rates refresh three times per day at 10:00, 12:00, and 14:00 (server local time). There is no continuous background polling.",
    announcements: "Announcements",
    vehicles: "Vehicles",
    companyVehicles: "Company Vehicles",
    tryText: "TRY",
    addAnnouncement: "Add notification",
    publishTimeLabel: "Daily broadcast time",
    publishTimeHelp:
      "Server local time. This entry is shown to users every day at this time until you change or delete it.",
    publishTimeInvalid: "Pick a valid time (HH:MM).",
    popupDurationSeconds: "Popup duration (seconds)",
    settings: "Window Title Settings",
    logoUrl: "Logo URL",
    save: "Save",
    edit: "Edit",
    delete: "Delete",
    cancel: "Cancel",
    yes: "Yes",
    no: "No",
    update: "Update",
    saveVehicle: "Save Vehicle Data",
    deleteVehicle: "Delete vehicle",
    addVehicle: "Add New Vehicle",
    vehicleLimitReached: "Maximum 4 vehicle limit reached",
    title: "Title",
    message: "Message",
    author: "Author",
    by: "By",
    km: "KM",
    fuel: "Fuel",
    fuelType: "Fuel Type",
    plate: "Plate",
    imageUrl: "Image URL",
    vehicleImage: "Vehicle image",
    vehicleImagePick: "Choose file",
    vehicleImageOptionalUrl: "Optional URL",
    vehicleImageHint:
      "Files are scaled down to at most 400×240 pixels (JPEG). You can also paste an image URL below.",
    vehicleImageClear: "Remove image",
    vehicleInspection: "Inspection date",
    diesel: "Diesel",
    gasoline: "Gasoline",
    lpg: "LPG",
    lastUpdated: "Last updated",
    connectionError: "Cannot connect to server",
    appSettings: "App Settings",
    theme: "Theme",
    light: "Light",
    dark: "Dark",
    language: "Language",
    turkish: "Turkish",
    english: "English",
    close: "Close",
    info: "Info",
    version: "Version",
    rightsReserved: "© KobiTools. All rights reserved.",
    alreadyRunningTitle: "Warning",
    alreadyRunningMessage: "Application is already running",
    firms: "Mini Note",
    firmName: "Mini note",
    firmColor: "Display color",
    firmDescription: "Description (on hover)",
    firmOrder: "Order",
    addFirm: "Add mini note",
    saveFirm: "Save company",
    deleteFirm: "Delete",
    adminTabGeneral: "General",
    userTickerSection: "Announcement banner",
    userTickerHelp:
      "This text scrolls left to right in the bottom bar on the user screen in the selected color. Up to 77 characters.",
    userTickerColorLabel: "Text color",
    userPanelOrderHeading: "User panel order",
    userPanelOrderHelp:
      "The header and bottom ticker are fixed; you can reorder live rates, meal, mini note, company vehicles, and quick apps panels below.",
    moveUp: "Up",
    moveDown: "Down",
    adminTabRates: "Rates",
    adminTabFirms: "Note",
    adminTabNews: "Notifications",
    adminTabVehicles: "Vehicles",
    adminTabQuickApps: "Apps",
    adminTabOther: "Other",
    quickAppsSectionHeading: "Quick apps",
    quickAppsAdminSection: "Apps settings",
    quickAppsTitleLabel: "User panel heading",
    quickAppsTitleHelp: "Shown as the apps panel title on the user screen.",
    quickAppsTitlePreview: "User will see",
    quickAppsGridSizeLabel: "Logo layout",
    quickAppsGrid6: "3×2 (6 logos)",
    quickAppsGrid9: "3×3 (9 logos)",
    quickAppsSlotLabel: "Slot",
    quickAppsUrlLabel: "Link (https)",
    quickAppsLogoLabel: "Logo",
    quickAppsChooseLogo: "Choose logo",
    quickAppsClearSlot: "Clear",
    quickAppsSave: "Save apps",
    quickAppsEmptySlot: "Empty",
    quickAppsOpenHint: "Click a logo to open the app",
    firmHint: "Hover a mini note to see its description.",
    firmsSectionIntro: "Mini note section description",
    firmsSectionIntroHelp: "Shown under the Mini Note heading on the user screen.",
    firmsSectionHeading: "Mini note heading",
    firmsSectionHeadingHelp: "This value is used as the Mini Note heading on user screen.",
    saveMiniNoteTitle: "Save mini note heading",
    saveFirmsIntro: "Save mini note section description",
    sentNotifications: "Sent Notifications",
    noFirmsYet: "No companies yet.",
    remindersHeading: "Reminders",
    remindersPersonal: "(personal)",
    reminderNote: "Note",
    reminderDate: "Date",
    reminderTime: "Time",
    reminderHourPlaceholder: "HH",
    reminderMinPlaceholder: "MM",
    addReminder: "Add reminder",
    noRemindersYet: "No reminders yet.",
    mealSectionHeading: "Today's menu",
    mealInfoLabel: "Meal information",
    mealJsonUploadLabel: "Monthly menu (JSON file)",
    mealJsonChooseFile: "Choose JSON file",
    mealJsonInvalid: "Invalid file. Expected YemekListe shape (program, yil, ay, gunler).",
    mealJsonSummary: "Loaded: {yil} / month {ay} · {n} days",
    mealJsonClear: "Remove program",
    mealJsonNoFile: "No monthly JSON file loaded yet.",
    mealInfoFallbackHelp:
      "Fallback text: shown when there is no JSON, the month does not match, or today’s row is empty.",
    reminderNotePlaceholder: "Short note (max 50 characters)",
    reminderWhen: "When",
    reminderChars: "chars",
    refresh: "Refresh",
    refreshing: "Refreshing…",
    minimizeToTray: "Minimize to tray",
    saveSuccess: "Save successful",
    saveFailed: "Save failed",
    panelOrderOldServer:
      "Panel order not saved: old API on port 4000. Close all apps and run npm run dev:desktop:full.",
    panelOrderMismatch:
      "Panel order mismatch on server. Restart API (npm run dev:desktop:full).",
    connectedUsers: "Connected users",
    noConnectedUsers: "No users connected right now.",
    showUserWindow: "Force show",
    screenshotUser: "Capture screen",
    screenshotPending: "...",
    screenshotSaved: "Saved to desktop",
    screenshotFailed: "Failed",
    userUpdateSection: "User app update package",
    userUpdateStageHelp: "Upload the user setup EXE once, then push updates to connected users.",
    userUpdateStageBtn: "Upload update package",
    userUpdateStaged: "Staged version: {version}",
    userUpdateNotStaged: "No update package uploaded yet.",
    pushUserUpdate: "Update app",
    pushUserUpdatePending: "Sending…",
    pushUserUpdateNoPackage: "Upload an update package first.",
    pushUserUpdateSent: "Update request sent",
    userUpdateOfferTitle: "App update",
    userUpdateOfferBody:
      "Admin sent version {version}. Installation may take a few minutes; the app will restart.",
    userUpdateOfferInstall: "Update now",
    userUpdateOfferLater: "Later",
    userUpdateApplying: "Downloading and installing update…",
    userUpdateApplyFailed: "Update failed",
    adminPresenceOnline: "Server / admin connection active",
    adminPresenceOffline: "No admin connection — settings may not sync",
    userOnline: "Online",
    userOffline: "Offline",
    userDisconnectedAt: "Last seen (offline)",
    userConnectedAt: "Connected",
    userSlot: "User",
    userSessionPc: "Computer",
    userSessionIp: "IP",
    userSessionDisplayName: "Display name",
    userSessionDisplayNameHelp: "Stored per IP; save empty to clear.",
    announcementSoundOn: "Notification alert sound",
    announcementSoundHelp: "When enabled, a short alert plays when the notification popup opens.",
    popupStyleHeading: "Notification popup color",
    popupStyleHelp: "When saved, user popups use this color scheme.",
    popupStyleWhite: "White",
    popupStyleAmber: "Amber",
    popupStyleOrange: "Orange",
    popupStyleCyan: "Cyan",
    popupStyleRose: "Rose",
    popupStyleGreen: "Green",
    reminderLimitReached: "You can add up to 7 reminders.",
    reminderPastTime: "Past dates or times are not allowed.",
    userServerSetupTitle: "Server address",
    userServerSetupHint:
      "On first launch the app scans the LAN for the server (TCP 4000). If not found, enter the Admin PC’s local IP (e.g. 192.168.1.10). Settings are stored in your user profile.",
    userServerDiscovering: "Searching the local network for the server…",
    userServerUrlPlaceholder: "192.168.1.10 or http://192.168.1.10:4000",
    userServerSave: "Save",
    userServerUseLocalhost: "Server on this PC (localhost)",
    userServerEditUrl: "Change server address",
    userServerPasswordTitle: "Setup password",
    userServerPasswordHint: "Enter the admin setup password to set or change the server address.",
    userServerPasswordPlaceholder: "Password",
    userServerPasswordContinue: "Continue",
    userServerPasswordWrong: "Incorrect password.",
    userServerInvalidUrl: "Enter a valid address.",
    announcementTitleRequired: "Please enter a title for the notification.",
    announcementMessageRequired: "Please enter a message for the notification."
  }
};

function hasValidApiUrl(url) {
  return typeof url === "string" && /^https?:\/\//i.test(url.trim());
}

function normalizeUserServerUrl(input) {
  let s = String(input ?? "").trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  try {
    const u = new URL(s);
    if (!u.hostname) return "";
    const port = u.port || "4000";
    return `http://${u.hostname}:${port}`;
  } catch {
    return "";
  }
}

/** Birlesik kurulumda Yonetici (Admin) rol sifresi ile ayni (combined-installer.nsi) */
const USER_SERVER_SETUP_PASSWORD = "173946";

function App() {
  const [apiUrl, setApiUrl] = useState(DEFAULT_API_URL);
  const [runtimeReady, setRuntimeReady] = useState(false);
  const [language, setLanguage] = useState(localStorage.getItem("kobi_language") || "tr");
  const [theme, setTheme] = useState(localStorage.getItem("kobi_theme") || "light");
  const [showUiSettings, setShowUiSettings] = useState(false);
  const [showInfoModal, setShowInfoModal] = useState(false);
  const [appInfo, setAppInfo] = useState({ name: "KobiTools", version: "1.4.9" });
  /** Admin penceresi: tray ile ayni logo (sunucu logoUrl burada kullanilmaz) */
  const [adminTrayLogoDataUrl, setAdminTrayLogoDataUrl] = useState("");
  /** Admin kayit sonrasi toast: success | error */
  const [adminSaveToast, setAdminSaveToast] = useState(null);
  const adminSaveToastTimerRef = useRef(null);

  function showAdminSaveResult(ok) {
    if (adminSaveToastTimerRef.current) {
      clearTimeout(adminSaveToastTimerRef.current);
      adminSaveToastTimerRef.current = null;
    }
    setAdminSaveToast({ type: ok ? "success" : "error", msg: null });
    adminSaveToastTimerRef.current = setTimeout(() => {
      setAdminSaveToast(null);
      adminSaveToastTimerRef.current = null;
    }, 2500);
  }

  function showAdminToast(msg, ok = true) {
    if (adminSaveToastTimerRef.current) {
      clearTimeout(adminSaveToastTimerRef.current);
      adminSaveToastTimerRef.current = null;
    }
    setAdminSaveToast({ type: ok ? "success" : "error", msg });
    adminSaveToastTimerRef.current = setTimeout(() => {
      setAdminSaveToast(null);
      adminSaveToastTimerRef.current = null;
    }, 3000);
  }
  const t = i18n[language] || i18n.tr;
  const [settings, setSettings] = useState({
    title: "KobiTools",
    logoUrl: "",
    firmsIntro: "",
    firmsTitle: "",
    mealInfo: "",
    mealProgramJson: "",
    announcementSoundEnabled: true,
    announcementPopupStyle: "white",
    userTickerText: "",
    userTickerColor: "blue",
    userPanelOrder: [...USER_PANEL_KEYS]
  });
  const [rates, setRates] = useState({ updatedAt: null, pairs: [] });
  const [rateSettings, setRateSettings] = useState({
    pair1: { from: "USD", to: "TRY" },
    pair2: { from: "EUR", to: "TRY" },
    availableCurrencies: ["TRY", "USD", "EUR"],
    rateDataSource: null
  });
  const [rateForm, setRateForm] = useState({
    source1: "USD",
    target1: "TRY",
    source2: "EUR",
    target2: "TRY"
  });
  const [announcements, setAnnouncements] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [quickApps, setQuickApps] = useState({ title: "Uygulamalar", slotCount: 6, items: [] });
  const [quickAppsForm, setQuickAppsForm] = useState({
    title: "Uygulamalar",
    slotCount: 6,
    slots: Array.from({ length: 6 }, () => ({ label: "", url: "", logoUrl: "" }))
  });
  const quickAppLogoPickSlotRef = useRef(null);
  const quickAppLogoFileInputRef = useRef(null);
  const [adminVehicleDrafts, setAdminVehicleDrafts] = useState({});
  const [popup, setPopup] = useState(null);
  const [error, setError] = useState("");
  /** Paketlenmis KobiTools-User.exe: Admin makinesi adresi gerekir */
  const [isPackagedUserMode, setIsPackagedUserMode] = useState(false);
  const [needsServerUrl, setNeedsServerUrl] = useState(false);
  const [showServerUrlPanel, setShowServerUrlPanel] = useState(false);
  const [serverUrlDraft, setServerUrlDraft] = useState("");
  const [serverUrlPanelUnlocked, setServerUrlPanelUnlocked] = useState(false);
  const [serverUrlPasswordDraft, setServerUrlPasswordDraft] = useState("");
  const [serverUrlPasswordError, setServerUrlPasswordError] = useState("");
  const [lanDiscoveryActive, setLanDiscoveryActive] = useState(false);
  const [newAnnouncement, setNewAnnouncement] = useState({
    title: "",
    message: "",
    popupSeconds: 6,
    publishTime: "09:00"
  });
  const [editAnnouncement, setEditAnnouncement] = useState(null);
  const [settingsForm, setSettingsForm] = useState({
    title: "KobiTools",
    logoUrl: "",
    firmsIntro: "",
    firmsTitle: "",
    mealInfo: "",
    mealProgramJson: "",
    announcementSoundEnabled: true,
    announcementPopupStyle: "white",
    userTickerText: "",
    userTickerColor: "blue",
    userPanelOrder: [...USER_PANEL_KEYS]
  });
  const [newVehicle, setNewVehicle] = useState({
    plate: "",
    imageUrl: "",
    km: "",
    fuel: "",
    fuelLpg: "",
    fuelTypes: [],
    inspectionDate: ""
  });
  const [companies, setCompanies] = useState([]);
  const [companyDrafts, setCompanyDrafts] = useState({});
  const [newCompany, setNewCompany] = useState({ name: "", color: "#2563eb", description: "" });
  const [adminTab, setAdminTab] = useState("general");
  /** Admin Genel: yemek metni düzenleme modu */
  const [mealSectionEditing, setMealSectionEditing] = useState(false);
  const [mealJsonUploadError, setMealJsonUploadError] = useState("");
  const mealJsonFileInputRef = useRef(null);
  /** Gün değişince kullanıcı menüsü güncellensin */
  const [mealClock, setMealClock] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  /** Admin: sunucuya bagli kullanici oturumlari (socket ile guncellenir) */
  const [userSessions, setUserSessions] = useState([]);
  /** Admin: IP -> gorunen ad taslagi (sunucu + duzenleme) */
  const [userIpLabelByIp, setUserIpLabelByIp] = useState({});
  const userIpLabelEditRef = useRef(null);
  /** Kullanici: bu bilgisayara ozel hatirlatmalar (Electron yerel dosya veya tarayici localStorage) */
  const [userReminders, setUserReminders] = useState([]);
  const [reminderDraft, setReminderDraft] = useState({ note: "", date: "", time: "" });
  const [reminderFormError, setReminderFormError] = useState("");
  /** Tarayici (Electron disi): zaman gelince ortada goster */
  const [browserReminderNote, setBrowserReminderNote] = useState(null);
  const browserReminderQueueRef = useRef([]);
  /** KobiTools-User.exe paket: bildirim penceresi/ses ana surecte (gizli pencerede de calisir) */
  const [announcementPopupFromMain, setAnnouncementPopupFromMain] = useState(false);
  const announcementPopupFromMainRef = useRef(false);
  useEffect(() => {
    announcementPopupFromMainRef.current = announcementPopupFromMain;
  }, [announcementPopupFromMain]);
  const vehicleImageFileRef = useRef(null);
  const vehicleImagePickTargetRef = useRef(null);
  /** Admin: aktif socket referansi (show-user-window icin) */
  const adminSocketRef = useRef(null);
  /** Kullanici: guncelleme durumu bildirimi */
  const userSocketRef = useRef(null);
  /** Admin: ekran goruntusü bekleyen socket ID'leri */
  const [screenshotPendingIds, setScreenshotPendingIds] = useState(new Set());
  const [socketAppKeys, setSocketAppKeys] = useState(null);
  const [userUpdateMeta, setUserUpdateMeta] = useState({ available: false, version: "" });
  const [updatePushPendingIds, setUpdatePushPendingIds] = useState(new Set());
  const [pendingUserUpdate, setPendingUserUpdate] = useState(null);
  const [userUpdateApplying, setUserUpdateApplying] = useState(false);
  const [adminServerOnline, setAdminServerOnline] = useState(false);
  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const adminHeaders = useMemo(
    () => ({
      headers: { "x-admin-app-key": socketAppKeys?.admin ?? ADMIN_APP_KEY }
    }),
    [socketAppKeys]
  );

  useEffect(() => {
    if (!IS_ADMIN_APP) return undefined;
    setUserIpLabelByIp((prev) => {
      const next = { ...prev };
      for (const u of userSessions) {
        const ip = String(u.clientIp || "").trim();
        if (!ip) continue;
        if (userIpLabelEditRef.current !== ip) next[ip] = u.label || "";
      }
      return next;
    });
  }, [userSessions]);

  useEffect(() => {
    if (IS_ADMIN_APP) return undefined;
    const id = setInterval(() => setMealClock((c) => c + 1), 60000);
    return () => clearInterval(id);
  }, []);

  const displayedUserMealText = useMemo(
    () => getMealDisplayForToday(settings.mealProgramJson, settings.mealInfo),
    [settings.mealProgramJson, settings.mealInfo, mealClock]
  );

  const mealDisplayCells = useMemo(
    () => getMealProgramYemekCellsForToday(settings.mealProgramJson),
    [settings.mealProgramJson, mealClock]
  );

  function getSettingsPayload() {
    return {
      title: String(settingsForm.title ?? "").trim().slice(0, WINDOW_TITLE_MAX),
      logoUrl: settingsForm.logoUrl,
      firmsIntro: settingsForm.firmsIntro,
      firmsTitle: settingsForm.firmsTitle ?? "",
      mealInfo: `${settingsForm.mealInfo ?? ""}`.trim().slice(0, MEAL_INFO_MAX),
      mealProgramJson: String(settingsForm.mealProgramJson ?? "").slice(0, MEAL_PROGRAM_JSON_MAX),
      announcementSoundEnabled: settingsForm.announcementSoundEnabled !== false,
      announcementPopupStyle: normalizePopupStyleClient(settingsForm.announcementPopupStyle),
      userTickerText: String(settingsForm.userTickerText ?? "")
        .trim()
        .slice(0, USER_TICKER_MAX),
      userTickerColor: normalizeUserTickerColorClient(settingsForm.userTickerColor),
      userPanelOrder: normalizeUserPanelOrderClient(settingsForm.userPanelOrder)
    };
  }

  function mergeClientSettingsFromApi(data, payload) {
    return {
      title: String(data.title ?? "KobiTools").trim().slice(0, WINDOW_TITLE_MAX) || "KobiTools",
      logoUrl: data.logoUrl ?? "",
      firmsIntro: data.firmsIntro ?? "",
      firmsTitle: String((data.firmsTitle ?? payload.firmsTitle) ?? "").slice(0, 120),
      mealInfo: String(data.mealInfo ?? payload?.mealInfo ?? "").slice(0, MEAL_INFO_MAX),
      mealProgramJson: String(data.mealProgramJson ?? payload?.mealProgramJson ?? "").slice(0, MEAL_PROGRAM_JSON_MAX),
      announcementSoundEnabled: data.announcementSoundEnabled !== false,
      announcementPopupStyle: normalizePopupStyleClient(
        data.announcementPopupStyle ?? payload?.announcementPopupStyle ?? "white"
      ),
      userTickerText: String(data.userTickerText ?? payload?.userTickerText ?? "").slice(0, USER_TICKER_MAX),
      userTickerColor: normalizeUserTickerColorClient(data.userTickerColor ?? payload?.userTickerColor),
      userPanelOrder: normalizeUserPanelOrderClient(
        payload?.userPanelOrder !== undefined && payload?.userPanelOrder !== null
          ? payload.userPanelOrder
          : data.userPanelOrder
      )
    };
  }

  const applySettingsMerge = useCallback((next) => {
    setSettings(next);
    setSettingsForm((prev) => ({
      ...prev,
      ...next
    }));
  }, []);

  const loadPublicData = useCallback(async () => {
    if (!hasValidApiUrl(apiUrl)) return;
    const base = apiUrl.replace(/\/$/, "");
    const [ratesRes, rateSettingsRes, annRes, vehRes, settingsRes, quickAppsRes] = await Promise.all([
      axios.get(`${base}/public/rates`, AXIOS_REQ_CFG),
      axios.get(`${base}/public/rate-settings`, AXIOS_REQ_CFG),
      axios.get(`${base}/public/announcements`, AXIOS_REQ_CFG),
      axios.get(`${base}/public/vehicles`, AXIOS_REQ_CFG),
      axios.get(`${base}/public/settings`, AXIOS_REQ_CFG),
      axios.get(`${base}/public/quick-apps`, AXIOS_REQ_CFG).catch(() => ({ data: null }))
    ]);
    setRates(ratesRes.data);
    setRateSettings(rateSettingsRes.data);
    setRateForm({
      source1: rateSettingsRes.data.pair1?.from || "USD",
      target1: rateSettingsRes.data.pair1?.to || "TRY",
      source2: rateSettingsRes.data.pair2?.from || "EUR",
      target2: rateSettingsRes.data.pair2?.to || "TRY"
    });
    setAnnouncements(annRes.data);
    setVehicles(vehRes.data);
    const qaPayload = quickAppsRes?.data || {};
    const qaNext = {
      title: String(qaPayload.title ?? "Uygulamalar").trim().slice(0, 80) || "Uygulamalar",
      slotCount: normalizeQuickAppsSlotCountClient(qaPayload.slotCount),
      items: Array.isArray(qaPayload.items) ? qaPayload.items : []
    };
    setQuickApps(qaNext);
    if (IS_ADMIN_APP) {
      setQuickAppsForm({
        title: qaNext.title,
        slotCount: qaNext.slotCount,
        slots: slotsDraftFromQuickAppsPayload(qaNext)
      });
    }
    setAdminVehicleDrafts(
      Object.fromEntries(
        vehRes.data.map((v) => [
          v.id,
          {
            plate: `${v.plate ?? ""}`,
            imageUrl: `${v.imageUrl ?? ""}`,
            km: `${v.km ?? ""}`,
            fuel: `${v.fuel ?? ""}`,
            fuelLpg: `${v.fuelLpg ?? ""}`,
            fuelTypes: Array.isArray(v.fuelTypes) ? v.fuelTypes : [],
            inspectionDate: `${v.inspectionDate ?? ""}`.trim().slice(0, 10)
          }
        ])
      )
    );
    const s = settingsRes.data || {};
    const mergedSettings = {
      title: String(s.title ?? "KobiTools").trim().slice(0, WINDOW_TITLE_MAX) || "KobiTools",
      logoUrl: s.logoUrl ?? "",
      firmsIntro: s.firmsIntro ?? "",
      // Eski server cevabinda firmsTitle yoksa mevcut degeri koru.
      firmsTitle:
        s.firmsTitle !== undefined && s.firmsTitle !== null
          ? String(s.firmsTitle).slice(0, 120)
          : String(settings.firmsTitle ?? "").slice(0, 120),
      announcementSoundEnabled: s.announcementSoundEnabled !== false,
      announcementPopupStyle: normalizePopupStyleClient(s.announcementPopupStyle),
      mealInfo:
        s.mealInfo !== undefined && s.mealInfo !== null
          ? String(s.mealInfo).slice(0, MEAL_INFO_MAX)
          : String(settings.mealInfo ?? "").slice(0, MEAL_INFO_MAX),
      mealProgramJson:
        s.mealProgramJson !== undefined && s.mealProgramJson !== null
          ? String(s.mealProgramJson).slice(0, MEAL_PROGRAM_JSON_MAX)
          : String(settings.mealProgramJson ?? "").slice(0, MEAL_PROGRAM_JSON_MAX),
      userTickerText:
        s.userTickerText !== undefined && s.userTickerText !== null
          ? String(s.userTickerText).slice(0, USER_TICKER_MAX)
          : String(settings.userTickerText ?? "").slice(0, USER_TICKER_MAX),
      userTickerColor: normalizeUserTickerColorClient(s.userTickerColor ?? settings.userTickerColor),
      userPanelOrder: normalizeUserPanelOrderClient(s.userPanelOrder ?? settings.userPanelOrder)
    };
    applySettingsMerge(mergedSettings);
    try {
      const companiesRes = await axios.get(`${base}/public/companies`, AXIOS_REQ_CFG);
      const list = Array.isArray(companiesRes.data) ? companiesRes.data : [];
      setCompanies(list);
      setCompanyDrafts(
        Object.fromEntries(
          list.map((c) => [
            c.id,
            {
              name: `${c.name ?? ""}`.slice(0, MINI_NOTE_NAME_MAX),
              color: `${c.color ?? "#2563eb"}`,
              description: `${c.description ?? ""}`,
              order: Number.isFinite(Number(c.order)) ? Number(c.order) : 0
            }
          ])
        )
      );
    } catch {
      setCompanies([]);
      setCompanyDrafts({});
    }
    if (IS_ADMIN_APP) {
      try {
        const usRes = await axios.get(`${base}/admin/user-sessions`, { ...adminHeaders, ...AXIOS_REQ_CFG });
        setUserSessions(Array.isArray(usRes.data) ? usRes.data : []);
      } catch {
        setUserSessions([]);
      }
      try {
        const uuRes = await axios.get(`${base}/admin/user-update`, { ...adminHeaders, ...AXIOS_REQ_CFG });
        setUserUpdateMeta(uuRes.data && typeof uuRes.data === "object" ? uuRes.data : { available: false, version: "" });
      } catch {
        setUserUpdateMeta({ available: false, version: "" });
      }
    }
  }, [apiUrl, adminHeaders, applySettingsMerge]);

  function resetServerUrlPanelAccess() {
    setServerUrlPanelUnlocked(false);
    setServerUrlPasswordDraft("");
    setServerUrlPasswordError("");
  }

  function openServerUrlPanelForEdit() {
    setServerUrlDraft(hasValidApiUrl(apiUrl) ? apiUrl : "");
    resetServerUrlPanelAccess();
    setShowServerUrlPanel(true);
  }

  function closeServerUrlPanel() {
    setShowServerUrlPanel(false);
    resetServerUrlPanelAccess();
    if (hasValidApiUrl(apiUrl)) setNeedsServerUrl(false);
  }

  function handleServerUrlPasswordSubmit(e) {
    e?.preventDefault?.();
    if (serverUrlPasswordDraft === USER_SERVER_SETUP_PASSWORD) {
      setServerUrlPanelUnlocked(true);
      setServerUrlPasswordError("");
      setServerUrlPasswordDraft("");
      return;
    }
    setServerUrlPasswordError(t.userServerPasswordWrong);
  }

  async function handleSaveServerUrl() {
    if (!serverUrlPanelUnlocked) {
      setServerUrlPasswordError(t.userServerPasswordWrong);
      return;
    }
    const normalized = normalizeUserServerUrl(serverUrlDraft);
    if (!normalized) {
      setError(t.userServerInvalidUrl);
      return;
    }
    try {
      const api = typeof window !== "undefined" ? window.desktopApi : undefined;
      if (!api?.saveKobiConfig) {
        setError(t.connectionError);
        return;
      }
      const r = await api.saveKobiConfig({ apiUrl: normalized });
      if (!r?.ok) throw new Error(r?.error || "save failed");
      setApiUrl(normalized);
      setNeedsServerUrl(false);
      closeServerUrlPanel();
      setError("");
    } catch (e) {
      setError(String(e?.message || e));
    }
  }

  async function handleUseLocalhostServer() {
    if (!serverUrlPanelUnlocked) {
      setServerUrlPasswordError(t.userServerPasswordWrong);
      return;
    }
    const lo = "http://127.0.0.1:4000";
    try {
      const api = typeof window !== "undefined" ? window.desktopApi : undefined;
      if (!api?.saveKobiConfig) {
        setError(t.connectionError);
        return;
      }
      const r = await api.saveKobiConfig({ apiUrl: lo });
      if (!r?.ok) throw new Error(r?.error || "save failed");
      setApiUrl(lo);
      setNeedsServerUrl(false);
      closeServerUrlPanel();
      setError("");
    } catch (e) {
      setError(String(e?.message || e));
    }
  }

  async function handleManualRefresh() {
    if (!hasValidApiUrl(apiUrl)) return;
    setRefreshing(true);
    try {
      await loadPublicData();
      setError("");
    } catch {
      setError(t.connectionError);
    } finally {
      setRefreshing(false);
    }
  }

  function reminderDateMin() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  async function saveRemindersList(next) {
    const normalized = normalizeClientReminders(Array.isArray(next) ? next : []);
    const api = typeof window !== "undefined" ? window.desktopApi : undefined;
    if (api?.saveUserReminders) {
      try {
        const r = await api.saveUserReminders(normalized);
        if (r?.ok && Array.isArray(r.reminders)) setUserReminders(normalizeClientReminders(r.reminders));
        else setUserReminders(normalized);
      } catch {
        setUserReminders(normalized);
      }
      return;
    }
    try {
      localStorage.setItem("kobi_user_reminders_v1", JSON.stringify(normalized));
    } catch {
      // ignored
    }
    setUserReminders(normalized);
  }

  function addUserReminder(e) {
    e.preventDefault();
    setReminderFormError("");
    if (userReminders.length >= USER_REMINDERS_MAX) {
      setReminderFormError(t.reminderLimitReached);
      return;
    }
    const note = reminderDraft.note.trim().slice(0, REMINDER_NOTE_MAX);
    const date = reminderDraft.date.trim();
    const time = reminderDraft.time.trim();
    if (!note || !date || !time) return;
    const atMs = new Date(`${date}T${time}:00`).getTime();
    if (!Number.isFinite(atMs)) return;
    if (atMs <= Date.now()) {
      setReminderFormError(t.reminderPastTime);
      return;
    }
    const id = `r_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const next = normalizeClientReminders([...userReminders, { id, note, atMs }]);
    setReminderDraft({ note: "", date: "", time: "" });
    saveRemindersList(next);
  }

  function removeUserReminder(id) {
    const next = userReminders.filter((r) => r.id !== id);
    saveRemindersList(next);
  }

  async function addAnnouncement(e) {
    e.preventDefault();
    if (!String(newAnnouncement.title ?? "").trim()) {
      setPopup({ title: t.announcements, message: t.announcementTitleRequired, kind: "system" });
      setTimeout(() => setPopup(null), 4000);
      return;
    }
    if (!String(newAnnouncement.message ?? "").trim()) {
      setPopup({ title: t.announcements, message: t.announcementMessageRequired, kind: "system" });
      setTimeout(() => setPopup(null), 4000);
      return;
    }
    const pt = String(newAnnouncement.publishTime ?? "09:00").trim();
    if (!/^(\d{1,2}):(\d{2})$/.test(pt)) {
      setPopup({ title: t.announcements, message: t.publishTimeInvalid, kind: "system" });
      return;
    }
    try {
      const body = {
        title: newAnnouncement.title,
        message: newAnnouncement.message,
        popupSeconds: newAnnouncement.popupSeconds ?? 6,
        publishTime: pt
      };
      await axios.post(`${apiUrl.replace(/\/$/, "")}/admin/announcements`, body, adminHeaders);
      setNewAnnouncement({ title: "", message: "", popupSeconds: 6, publishTime: "09:00" });
      showAdminSaveResult(true);
    } catch (err) {
      if (err?.response?.status === 400 && err?.response?.data?.message) {
        setPopup({ title: t.announcements, message: String(err.response.data.message), kind: "system" });
        setTimeout(() => setPopup(null), 5000);
      }
      showAdminSaveResult(false);
    }
  }

  async function saveAnnouncementSoundSettings() {
    try {
      const payload = getSettingsPayload();
      const { data } = await axios.put(`${apiUrl.replace(/\/$/, "")}/admin/settings`, payload, adminHeaders);
      const next = mergeClientSettingsFromApi(data, payload);
      applySettingsMerge(next);
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function saveWindowTitleSettings(e) {
    e.preventDefault();
    try {
      const payload = {
        title: String(settingsForm.title ?? "").trim().slice(0, WINDOW_TITLE_MAX),
        logoUrl: settingsForm.logoUrl
      };
      const { data } = await axios.put(`${apiUrl.replace(/\/$/, "")}/admin/settings`, payload, adminHeaders);
      const next = mergeClientSettingsFromApi(data, { ...getSettingsPayload(), ...payload });
      applySettingsMerge(next);
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function saveUserTickerSettings(e) {
    e.preventDefault();
    try {
      const payload = getSettingsPayload();
      const { data } = await axios.put(`${apiUrl.replace(/\/$/, "")}/admin/settings`, payload, adminHeaders);
      const next = mergeClientSettingsFromApi(data, payload);
      applySettingsMerge(next);
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function saveUserPanelOrder(e) {
    e.preventDefault();
    const order = normalizeUserPanelOrderClient(settingsForm.userPanelOrder);
    try {
      const payload = { userPanelOrder: order };
      const { data } = await axios.put(`${apiUrl.replace(/\/$/, "")}/admin/settings`, payload, adminHeaders);
      const saved = normalizeUserPanelOrderClient(data?.userPanelOrder);
      const orderOk = saved.join("|") === order.join("|");
      const serverKeys = Array.isArray(data?.userPanelOrderKeys)
        ? data.userPanelOrderKeys.map((k) => String(k).toLowerCase())
        : null;
      const next = mergeClientSettingsFromApi(data, payload);
      applySettingsMerge(next);
      if (orderOk) {
        showAdminSaveResult(true);
      } else {
        const oldApi = serverKeys && !serverKeys.includes("quickapps");
        showAdminToast(oldApi ? t.panelOrderOldServer : t.panelOrderMismatch, false);
        console.warn("[KobiTools] Panel sırası uyuşmuyor", { wanted: order, saved, serverKeys });
      }
    } catch (err) {
      console.error("[KobiTools] saveUserPanelOrder", err?.response?.status, err?.response?.data || err?.message);
      showAdminSaveResult(false);
    }
  }

  async function saveMealSection() {
    try {
      const payload = getSettingsPayload();
      const { data } = await axios.put(`${apiUrl.replace(/\/$/, "")}/admin/settings`, payload, adminHeaders);
      const next = mergeClientSettingsFromApi(data, payload);
      applySettingsMerge(next);
      setMealSectionEditing(false);
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  function cancelMealEdit() {
    setMealJsonUploadError("");
    setSettingsForm((p) => ({
      ...p,
      mealInfo: settings.mealInfo ?? "",
      mealProgramJson: settings.mealProgramJson ?? ""
    }));
    setMealSectionEditing(false);
  }

  function handleMealJsonFileChange(e) {
    setMealJsonUploadError("");
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result ?? "");
        const obj = JSON.parse(text);
        if (String(obj.program ?? "") !== "YemekListe" || !isValidMealProgramShape(obj)) {
          setMealJsonUploadError(t.mealJsonInvalid);
          return;
        }
        setSettingsForm((p) => ({
          ...p,
          mealProgramJson: text.slice(0, MEAL_PROGRAM_JSON_MAX)
        }));
      } catch {
        setMealJsonUploadError(t.mealJsonInvalid);
      }
    };
    reader.onerror = () => setMealJsonUploadError(t.mealJsonInvalid);
    reader.readAsText(file, "UTF-8");
    e.target.value = "";
  }

  async function saveFirmsSectionIntro(e) {
    e.preventDefault();
    try {
      const payload = getSettingsPayload();
      const { data } = await axios.put(`${apiUrl.replace(/\/$/, "")}/admin/settings`, payload, adminHeaders);
      const next = mergeClientSettingsFromApi(data, payload);
      applySettingsMerge(next);
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function saveMiniNoteTitle() {
    const optimisticTitle = String(settingsForm.firmsTitle ?? "").slice(0, 120);
    setSettings((prev) => ({ ...prev, firmsTitle: optimisticTitle }));
    setSettingsForm((prev) => ({ ...prev, firmsTitle: optimisticTitle }));
    try {
      const payload = getSettingsPayload();
      const { data } = await axios.put(`${apiUrl.replace(/\/$/, "")}/admin/settings`, payload, adminHeaders);
      const next = mergeClientSettingsFromApi(data, payload);
      applySettingsMerge(next);
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function saveUserIpLabel(ip) {
    const key = String(ip || "").trim();
    if (!key || !hasValidApiUrl(apiUrl)) return;
    try {
      const label = String(userIpLabelByIp[key] ?? "").trim().slice(0, USER_IP_LABEL_MAX);
      await axios.put(
        `${apiUrl.replace(/\/$/, "")}/admin/user-ip-label`,
        { ip: key, label },
        { ...adminHeaders, ...AXIOS_REQ_CFG }
      );
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function saveRateSettings(e) {
    e.preventDefault();
    try {
      const payload = {
        pair1: { from: rateForm.source1, to: rateForm.target1 },
        pair2: { from: rateForm.source2, to: rateForm.target2 }
      };
      const { data } = await axios.put(`${apiUrl.replace(/\/$/, "")}/admin/rate-settings`, payload, adminHeaders);
      setRateSettings(data);
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function updateAnnouncement(id, payload) {
    await axios.put(`${apiUrl.replace(/\/$/, "")}/admin/announcements/${id}`, payload, adminHeaders);
  }

  async function removeAnnouncement(id) {
    try {
      await axios.delete(`${apiUrl.replace(/\/$/, "")}/admin/announcements/${id}`, adminHeaders);
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function saveVehicle(id) {
    const draft = adminVehicleDrafts[id];
    if (!draft) {
      showAdminSaveResult(false);
      return;
    }
    try {
      await axios.put(
        `${apiUrl.replace(/\/$/, "")}/admin/vehicles/${id}`,
        {
          plate: draft.plate,
          imageUrl: draft.imageUrl,
          km: draft.km,
          fuel: draft.fuel,
          fuelLpg: draft.fuelLpg ?? "",
          fuelTypes: draft.fuelTypes,
          inspectionDate: draft.inspectionDate ?? ""
        },
        adminHeaders
      );
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function removeVehicle(id) {
    const numId = Number(id);
    if (!Number.isFinite(numId)) {
      showAdminSaveResult(false);
      return;
    }
    try {
      await axios.delete(`${apiUrl.replace(/\/$/, "")}/admin/vehicles/${encodeURIComponent(String(numId))}`, adminHeaders);
      setVehicles((prev) => prev.filter((v) => Number(v.id) !== numId));
      setAdminVehicleDrafts((prev) => {
        const next = { ...prev };
        delete next[numId];
        return next;
      });
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  function setQuickAppsSlotCount(nextCount) {
    const count = normalizeQuickAppsSlotCountClient(nextCount);
    setQuickAppsForm((prev) => {
      const nextSlots = Array.from({ length: count }, (_, i) => {
        const existing = prev.slots?.[i];
        return existing
          ? { label: existing.label ?? "", url: existing.url ?? "", logoUrl: existing.logoUrl ?? "" }
          : { label: "", url: "", logoUrl: "" };
      });
      return { ...prev, slotCount: count, slots: nextSlots };
    });
  }

  function updateQuickAppsSlot(slotIndex, patch) {
    setQuickAppsForm((prev) => {
      const slots = [...(prev.slots || [])];
      while (slots.length < prev.slotCount) {
        slots.push({ label: "", url: "", logoUrl: "" });
      }
      slots[slotIndex] = { ...(slots[slotIndex] || {}), ...patch };
      return { ...prev, slots };
    });
  }

  function clearQuickAppsSlot(slotIndex) {
    updateQuickAppsSlot(slotIndex, { label: "", url: "", logoUrl: "" });
  }

  function handleQuickAppLogoFileChange(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    const slotIndex = quickAppLogoPickSlotRef.current;
    quickAppLogoPickSlotRef.current = null;
    if (!file || slotIndex === null || slotIndex === undefined) return;
    shrinkImageFileToDataUrl(file, QUICK_APP_IMG_MAX, QUICK_APP_IMG_MAX)
      .then((dataUrl) => updateQuickAppsSlot(slotIndex, { logoUrl: dataUrl }))
      .catch(() => {});
  }

  function pickQuickAppLogo(slotIndex) {
    if (typeof window !== "undefined" && window.desktopApi?.pickVehicleImage) {
      window.desktopApi
        .pickVehicleImage()
        .then((r) => {
          if (r?.canceled || !r?.dataUrl) return;
          updateQuickAppsSlot(slotIndex, { logoUrl: r.dataUrl });
        })
        .catch(() => {});
      return;
    }
    quickAppLogoPickSlotRef.current = slotIndex;
    quickAppLogoFileInputRef.current?.click();
  }

  async function saveQuickApps() {
    const slotCount = normalizeQuickAppsSlotCountClient(quickAppsForm.slotCount);
    const title = String(quickAppsForm.title ?? "").trim().slice(0, 80) || "Uygulamalar";
    const items = (quickAppsForm.slots || [])
      .slice(0, slotCount)
      .map((slot, index) => ({
        slot: index,
        label: String(slot?.label ?? "").trim().slice(0, 40),
        url: String(slot?.url ?? "").trim(),
        logoUrl: String(slot?.logoUrl ?? "").trim()
      }))
      .filter((s) => s.url || s.logoUrl)
      .map((s, i) => ({
        id: Date.now() + i,
        ...s
      }));
    try {
      const { data } = await axios.put(
        `${apiUrl.replace(/\/$/, "")}/admin/quick-apps`,
        { title, slotCount, items },
        adminHeaders
      );
      const qaNext = {
        title: String(data?.title ?? title).trim().slice(0, 80) || title,
        slotCount: normalizeQuickAppsSlotCountClient(data?.slotCount ?? slotCount),
        items: Array.isArray(data?.items) ? data.items : items
      };
      setQuickApps(qaNext);
      setQuickAppsForm({
        title: qaNext.title,
        slotCount: qaNext.slotCount,
        slots: slotsDraftFromQuickAppsPayload(qaNext)
      });
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  function handleVehicleImageFileChange(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    const target = vehicleImagePickTargetRef.current;
    vehicleImagePickTargetRef.current = null;
    if (!file || !target) return;
    shrinkImageFileToDataUrl(file)
      .then((dataUrl) => {
        if (target.type === "new") setNewVehicle((p) => ({ ...p, imageUrl: dataUrl }));
        else
          setAdminVehicleDrafts((prev) => ({
            ...prev,
            [target.id]: { ...(prev[target.id] || {}), imageUrl: dataUrl }
          }));
      })
      .catch(() => {});
  }

  async function pickVehicleImage(target) {
    if (typeof window !== "undefined" && window.desktopApi?.pickVehicleImage) {
      try {
        const r = await window.desktopApi.pickVehicleImage();
        if (r?.canceled) return;
        if (r?.dataUrl) {
          if (target.type === "new") setNewVehicle((p) => ({ ...p, imageUrl: r.dataUrl }));
          else
            setAdminVehicleDrafts((prev) => ({
              ...prev,
              [target.id]: { ...(prev[target.id] || {}), imageUrl: r.dataUrl }
            }));
        }
      } catch {
        // ignored
      }
      return;
    }
    vehicleImagePickTargetRef.current = target;
    vehicleImageFileRef.current?.click();
  }

  async function addCompany(e) {
    e.preventDefault();
    if (!newCompany.name?.trim()) return;
    try {
      await axios.post(
        `${apiUrl.replace(/\/$/, "")}/admin/companies`,
        {
          name: newCompany.name.trim().slice(0, MINI_NOTE_NAME_MAX),
          color: newCompany.color,
          description: newCompany.description
        },
        adminHeaders
      );
      setNewCompany({ name: "", color: "#2563eb", description: "" });
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function saveCompany(id) {
    const d = companyDrafts[id];
    if (!d) {
      showAdminSaveResult(false);
      return;
    }
    try {
      await axios.put(
        `${apiUrl.replace(/\/$/, "")}/admin/companies/${id}`,
        {
          name: `${d.name ?? ""}`.trim().slice(0, MINI_NOTE_NAME_MAX),
          color: d.color,
          description: d.description,
          order: d.order
        },
        adminHeaders
      );
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function removeCompany(id) {
    try {
      await axios.delete(`${apiUrl.replace(/\/$/, "")}/admin/companies/${id}`, adminHeaders);
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  async function addVehicle(e) {
    e.preventDefault();
    if (vehicles.length >= 4) {
      setError(t.vehicleLimitReached);
      showAdminSaveResult(false);
      return;
    }
    try {
      await axios.post(
        `${apiUrl.replace(/\/$/, "")}/admin/vehicles`,
        {
          plate: newVehicle.plate,
          imageUrl: newVehicle.imageUrl,
          km: Number(newVehicle.km || 0),
          fuel: Number(newVehicle.fuel || 0),
          fuelLpg: Number(newVehicle.fuelLpg || 0),
          fuelTypes: newVehicle.fuelTypes,
          inspectionDate: newVehicle.inspectionDate || ""
        },
        adminHeaders
      );
      setNewVehicle({ plate: "", imageUrl: "", km: "", fuel: "", fuelLpg: "", fuelTypes: [], inspectionDate: "" });
      showAdminSaveResult(true);
    } catch {
      showAdminSaveResult(false);
    }
  }

  function parseFuelPercent(value) {
    const num = Number.parseFloat(`${value || ""}`.replace("%", "").replace(",", ".").trim());
    return Number.isFinite(num) ? num : null;
  }

  function isLowFuel(value) {
    const n = parseFuelPercent(value);
    return n !== null && n < 15;
  }

  function handleFuelTypeChange(vehicleId, type, checked) {
    setAdminVehicleDrafts((prev) => {
      const current = prev[vehicleId] || { fuelTypes: [] };
      const set = new Set(current.fuelTypes || []);
      if (checked) set.add(type);
      else set.delete(type);
      let next = [...set];
      if (next.includes("Mazot")) {
        next = ["Mazot"];
      } else {
        next = next.filter((x) => x !== "Mazot");
      }
      return {
        ...prev,
        [vehicleId]: { ...current, fuelTypes: next }
      };
    });
  }

  function handleFuelInput(vehicleId, value) {
    const numeric = value.replace(/[^\d]/g, "").slice(0, 3);
    setAdminVehicleDrafts((prev) => ({ ...prev, [vehicleId]: { ...(prev[vehicleId] || {}), fuel: numeric } }));
  }

  function handleNewFuelInput(value) {
    const numeric = value.replace(/[^\d]/g, "").slice(0, 3);
    setNewVehicle((prev) => ({ ...prev, fuel: numeric }));
  }

  function handleNewFuelTypeChange(type, checked) {
    setNewVehicle((prev) => {
      const set = new Set(prev.fuelTypes || []);
      if (checked) set.add(type);
      else set.delete(type);
      let next = [...set];
      if (next.includes("Mazot")) next = ["Mazot"];
      else next = next.filter((x) => x !== "Mazot");
      return { ...prev, fuelTypes: next };
    });
  }

  function formatDateTime(value) {
    if (!value) return "-";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "-";
    const locale = language === "en" ? "en-GB" : "tr-TR";
    return `${date.toLocaleDateString(locale)} ${date.toLocaleTimeString(locale, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    })}`;
  }

  /** Hatırlatma listesinde buton üstü: en fazla 10 karakter, fazlası ... */
  function formatReminderChipLabel(note) {
    const s = String(note ?? "").trim();
    if (s.length <= 10) return s;
    return `${s.slice(0, 10)}...`;
  }

  useEffect(() => {
    async function initRuntime() {
      let url = DEFAULT_API_URL;
      let fromMain = false;
      let packagedUser = false;
      let cfg = null;
      try {
        if (typeof window !== "undefined" && window.desktopApi?.getNotificationMode) {
          packagedUser = Boolean(await window.desktopApi.getNotificationMode());
          fromMain = packagedUser;
          setIsPackagedUserMode(packagedUser);
        }
        if (typeof window !== "undefined" && window.desktopApi?.getRuntimeConfig) {
          cfg = await window.desktopApi.getRuntimeConfig();
          if (cfg?._error) {
            console.warn("kobi-config.json okunamadı:", cfg._error);
          }
          const cfgApi =
            cfg?.apiUrl && typeof cfg.apiUrl === "string" ? String(cfg.apiUrl).trim() : "";
          if (cfgApi) {
            url = cfgApi.replace(/\/$/, "");
          } else if (packagedUser && APP_VARIANT === "user") {
            setNeedsServerUrl(true);
            setShowServerUrlPanel(true);
            url = "";
          }
        }
      } catch {
        // Electron dışı veya hata: varsayılan URL
      }
      announcementPopupFromMainRef.current = fromMain;
      setAnnouncementPopupFromMain(fromMain);
      const keys = {
        user: USER_APP_KEY,
        admin: ADMIN_APP_KEY
      };
      if (cfg?.userAppKey && typeof cfg.userAppKey === "string" && String(cfg.userAppKey).trim()) {
        keys.user = String(cfg.userAppKey).trim();
      }
      if (cfg?.adminAppKey && typeof cfg.adminAppKey === "string" && String(cfg.adminAppKey).trim()) {
        keys.admin = String(cfg.adminAppKey).trim();
      }
      setSocketAppKeys(keys);
      setApiUrl(url);
      setRuntimeReady(true);
    }
    initRuntime();
  }, []);

  useEffect(() => {
    if (!runtimeReady) return;
    if (!hasValidApiUrl(apiUrl)) return;
    setError("");
    loadPublicData().catch(() => setError(t.connectionError));
  }, [runtimeReady, apiUrl, loadPublicData, t.connectionError]);

  /** Sunucu kapalıyken hafif kontrol: ~40 sn’de bir küçük istek (sadece hata varken çalışır) */
  useEffect(() => {
    if (!runtimeReady || !error) return;
    if (!hasValidApiUrl(apiUrl)) return;
    const base = apiUrl.replace(/\/$/, "");
    const id = setInterval(() => {
      axios
        .get(`${base}/public/settings`, { timeout: 2800 })
        .then(() => loadPublicData())
        .then(() => setError(""))
        .catch(() => {});
    }, 40000);
    return () => clearInterval(id);
  }, [runtimeReady, apiUrl, error, loadPublicData]);

  /** Sunucudaki rates.updatedAt (ozellikle 10/12/14 guncellemesi) socket kacirsa bile senkron kalsin */
  useEffect(() => {
    if (!runtimeReady) return;
    if (!hasValidApiUrl(apiUrl)) return;
    const base = apiUrl.replace(/\/$/, "");
    const id = setInterval(() => {
      axios
        .get(`${base}/public/rates`, { timeout: 8000 })
        .then((res) => setRates(res.data))
        .catch(() => {});
    }, 60_000);
    return () => clearInterval(id);
  }, [runtimeReady, apiUrl]);

  /** Kullanici panel sirasi: socket kacirilirsa /public/settings ile senkron */
  useEffect(() => {
    if (!runtimeReady || IS_ADMIN_APP) return;
    if (!hasValidApiUrl(apiUrl)) return;
    const base = apiUrl.replace(/\/$/, "");
    const id = setInterval(() => {
      axios
        .get(`${base}/public/settings`, { timeout: 8000 })
        .then((res) => {
          const remoteOrder = res.data?.userPanelOrder;
          if (!Array.isArray(remoteOrder)) return;
          const normalized = normalizeUserPanelOrderClient(remoteOrder);
          setSettings((prev) => {
            const local = normalizeUserPanelOrderClient(prev.userPanelOrder);
            if (local.join("|") === normalized.join("|")) return prev;
            return { ...prev, userPanelOrder: normalized };
          });
        })
        .catch(() => {});
    }, 30_000);
    return () => clearInterval(id);
  }, [runtimeReady, apiUrl, IS_ADMIN_APP]);

  useEffect(() => {
    if (!runtimeReady) return;
    if (!socketAppKeys) return;
    if (!hasValidApiUrl(apiUrl)) return;
    const base = apiUrl.replace(/\/$/, "");
    const socket = io(base, {
      transports: ["polling", "websocket"],
      upgrade: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1500,
      reconnectionDelayMax: 10000,
      timeout: 20000,
      auth: {
        clientType: IS_ADMIN_APP ? "admin" : "user",
        appKey: IS_ADMIN_APP ? socketAppKeys.admin : socketAppKeys.user,
        ...(IS_USER_PREVIEW ? { silent: true } : {})
      }
    });
    if (IS_ADMIN_APP) {
      adminSocketRef.current = socket;
    } else {
      userSocketRef.current = socket;
    }

    function onConnect() {
      setError("");
      loadPublicData().catch(() => setError(t.connectionError));
      if (!IS_ADMIN_APP) {
        Promise.resolve(typeof window !== "undefined" ? window.desktopApi?.getClientMachineInfo?.() : null)
          .then((info) => {
            const hostname = info && typeof info.hostname === "string" ? info.hostname : "";
            socket.emit("client:meta", { hostname });
          })
          .catch(() => {
            socket.emit("client:meta", { hostname: "" });
          });
      }
    }
    function onDisconnect() {
      setError(t.connectionError);
    }
    function onConnectError() {
      setError(t.connectionError);
    }

    function onRatesUpdate(nextRates) {
      setRates(nextRates);
    }

    function onRateSettingsUpdate(nextRateSettings) {
      setRateSettings(nextRateSettings);
      if (IS_ADMIN_APP) {
        setRateForm({
          source1: nextRateSettings.pair1?.from || "USD",
          target1: nextRateSettings.pair1?.to || "TRY",
          source2: nextRateSettings.pair2?.from || "EUR",
          target2: nextRateSettings.pair2?.to || "TRY"
        });
      }
    }

    function onAnnouncementNew(item) {
      setAnnouncements((prev) => {
        const idx = prev.findIndex((a) => a.id === item.id);
        if (idx === -1) return [item, ...prev];
        const next = [...prev];
        next[idx] = { ...next[idx], ...item };
        return next;
      });
      /** Paketlenmis User: popup/ses zaten Electron ana surecinde */
      if (announcementPopupFromMainRef.current) {
        return;
      }
      const sec = Number(item?.popupSeconds);
      const ms = Number.isFinite(sec) ? Math.max(2, Math.min(3600, Math.floor(sec))) * 1000 : 6000;
      /** Sadece KobiTools-User.exe: sistem popup. Admin + onizleme penceresi React ile (cift popup onlenir). */
      const useNativePopup =
        typeof window !== "undefined" &&
        window.desktopApi?.showAnnouncementPopup &&
        APP_VARIANT === "user";
      if (useNativePopup) {
        setPopup(null);
        window.desktopApi
          .showAnnouncementPopup({
            title: String(item?.title ?? ""),
            message: String(item?.message ?? ""),
            durationMs: ms,
            theme: themeRef.current === "dark" ? "dark" : "light",
            soundEnabled: settingsRef.current?.announcementSoundEnabled !== false,
            popupStyle: normalizePopupStyleClient(
              item?.popupStyle ?? settingsRef.current?.announcementPopupStyle
            )
          })
          .catch((err) => {
            console.warn("Anlik bildirim (native popup) acilamadi:", err?.message || err);
          });
      } else {
        setPopup({
          ...item,
          kind: "announcement",
          popupStyle: normalizePopupStyleClient(item?.popupStyle ?? settingsRef.current?.announcementPopupStyle)
        });
        setTimeout(() => setPopup(null), ms);
      }
    }

    function onVehiclesUpdate(nextVehicles) {
      setVehicles(nextVehicles);
      setAdminVehicleDrafts(
        Object.fromEntries(
          nextVehicles.map((v) => [
            v.id,
            {
              plate: `${v.plate ?? ""}`,
              imageUrl: `${v.imageUrl ?? ""}`,
              km: `${v.km ?? ""}`,
              fuel: `${v.fuel ?? ""}`,
              fuelLpg: `${v.fuelLpg ?? ""}`,
              fuelTypes: Array.isArray(v.fuelTypes) ? v.fuelTypes : [],
              inspectionDate: `${v.inspectionDate ?? ""}`.trim().slice(0, 10)
            }
          ])
        )
      );
    }

    function onAnnouncementsListUpdate(nextAnnouncements) {
      setAnnouncements(nextAnnouncements);
    }

    function onSettingsUpdateSocket(nextSettings) {
      setSettings((prev) => {
        const next = {
          title:
            String(nextSettings?.title ?? "KobiTools").trim().slice(0, WINDOW_TITLE_MAX) || "KobiTools",
          logoUrl: nextSettings?.logoUrl ?? "",
          firmsIntro: nextSettings?.firmsIntro ?? "",
          firmsTitle:
            nextSettings?.firmsTitle !== undefined && nextSettings?.firmsTitle !== null
              ? String(nextSettings.firmsTitle).slice(0, 120)
              : String(prev.firmsTitle ?? "").slice(0, 120),
          mealInfo:
            nextSettings?.mealInfo !== undefined && nextSettings?.mealInfo !== null
              ? String(nextSettings.mealInfo).slice(0, MEAL_INFO_MAX)
              : String(prev.mealInfo ?? "").slice(0, MEAL_INFO_MAX),
          mealProgramJson:
            nextSettings?.mealProgramJson !== undefined && nextSettings?.mealProgramJson !== null
              ? String(nextSettings.mealProgramJson).slice(0, MEAL_PROGRAM_JSON_MAX)
              : String(prev.mealProgramJson ?? "").slice(0, MEAL_PROGRAM_JSON_MAX),
          announcementSoundEnabled:
            nextSettings?.announcementSoundEnabled !== undefined && nextSettings?.announcementSoundEnabled !== null
              ? Boolean(nextSettings.announcementSoundEnabled)
              : prev.announcementSoundEnabled !== false,
          announcementPopupStyle: normalizePopupStyleClient(
            nextSettings?.announcementPopupStyle !== undefined && nextSettings?.announcementPopupStyle !== null
              ? nextSettings.announcementPopupStyle
              : prev.announcementPopupStyle
          ),
          userTickerText:
            nextSettings?.userTickerText !== undefined && nextSettings?.userTickerText !== null
              ? String(nextSettings.userTickerText).slice(0, USER_TICKER_MAX)
              : String(prev.userTickerText ?? "").slice(0, USER_TICKER_MAX),
          userTickerColor: normalizeUserTickerColorClient(
            nextSettings?.userTickerColor !== undefined && nextSettings?.userTickerColor !== null
              ? nextSettings.userTickerColor
              : prev.userTickerColor
          ),
          userPanelOrder: Array.isArray(nextSettings?.userPanelOrder)
            ? normalizeUserPanelOrderClient(nextSettings.userPanelOrder)
            : normalizeUserPanelOrderClient(prev.userPanelOrder)
        };
        setSettingsForm((p) => ({
          ...p,
          ...next
        }));
        return next;
      });
    }

    function onQuickAppsUpdateSocket(nextPayload) {
      const qaNext = {
        title: String(nextPayload?.title ?? "Uygulamalar").trim().slice(0, 80) || "Uygulamalar",
        slotCount: normalizeQuickAppsSlotCountClient(nextPayload?.slotCount),
        items: Array.isArray(nextPayload?.items) ? nextPayload.items : []
      };
      setQuickApps(qaNext);
      if (IS_ADMIN_APP) {
        setQuickAppsForm({
          title: qaNext.title,
          slotCount: qaNext.slotCount,
          slots: slotsDraftFromQuickAppsPayload(qaNext)
        });
      }
    }

    function onCompaniesUpdateSocket(nextCompanies) {
      const list = Array.isArray(nextCompanies) ? nextCompanies : [];
      setCompanies(list);
      setCompanyDrafts(
        Object.fromEntries(
          list.map((c) => [
            c.id,
            {
              name: `${c.name ?? ""}`.slice(0, MINI_NOTE_NAME_MAX),
              color: `${c.color ?? "#2563eb"}`,
              description: `${c.description ?? ""}`,
              order: Number.isFinite(Number(c.order)) ? Number(c.order) : 0
            }
          ])
        )
      );
    }

    function onUserSessionsUpdate(list) {
      if (!IS_ADMIN_APP) return;
      setUserSessions(Array.isArray(list) ? list : []);
    }

    function onAdminPresence(payload) {
      if (IS_ADMIN_APP) return;
      setAdminServerOnline(Boolean(payload?.online));
    }

    function onUserAppUpdate(payload) {
      if (IS_ADMIN_APP || IS_USER_PREVIEW) return;
      if (!payload || typeof payload !== "object") return;
      setPendingUserUpdate(payload);
    }

    function onAdminUserUpdateStatus(payload) {
      if (!IS_ADMIN_APP) return;
      const sid = payload?.socketId;
      if (sid) {
        setUpdatePushPendingIds((prev) => {
          const next = new Set(prev);
          next.delete(sid);
          return next;
        });
      }
      if (payload?.ok && payload?.phase === "installing") {
        showAdminToast(t.pushUserUpdateSent, true);
      } else if (payload?.ok === false) {
        showAdminToast(t.userUpdateApplyFailed, false);
      }
    }

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onConnectError);
    socket.on("rates:update", onRatesUpdate);
    socket.on("rate-settings:update", onRateSettingsUpdate);
    socket.on("announcement:new", onAnnouncementNew);
    socket.on("vehicles:update", onVehiclesUpdate);
    socket.on("announcements:update", onAnnouncementsListUpdate);
    socket.on("settings:update", onSettingsUpdateSocket);
    socket.on("companies:update", onCompaniesUpdateSocket);
    socket.on("quick-apps:update", onQuickAppsUpdateSocket);
    socket.on("user-sessions:update", onUserSessionsUpdate);
    socket.on("server:admin-presence", onAdminPresence);

    function onShowWindow() {
      window.desktopApi?.showMainWindow?.();
    }

    async function onTakeScreenshot(payload) {
      const adminSocketId = payload?.adminSocketId;
      if (!adminSocketId) return;
      try {
        const dataUrl = await window.desktopApi?.takeScreenshot?.();
        if (dataUrl) {
          socket.emit("user:screenshot-data", { adminSocketId, dataUrl });
        } else {
          socket.emit("user:screenshot-error", { adminSocketId });
        }
      } catch {
        socket.emit("user:screenshot-error", { adminSocketId });
      }
    }

    async function onScreenshotResult(payload) {
      if (!IS_ADMIN_APP) return;
      const sid = payload?.socketId;
      setScreenshotPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(sid);
        return next;
      });
      if (payload?.error) {
        showAdminToast(t.screenshotFailed, false);
      } else if (payload?.dataUrl) {
        const result = await window.desktopApi?.saveScreenshotToDesktop?.(payload.dataUrl);
        showAdminToast(result?.ok ? t.screenshotSaved : t.screenshotFailed, result?.ok);
      }
    }

    if (!IS_ADMIN_APP) {
      socket.on("user:show-window", onShowWindow);
      socket.on("user:take-screenshot", onTakeScreenshot);
      socket.on("user:app-update", onUserAppUpdate);
    }
    if (IS_ADMIN_APP) {
      socket.on("admin:screenshot-result", onScreenshotResult);
      socket.on("admin:user-update-status", onAdminUserUpdateStatus);
    }

    return () => {
      if (IS_ADMIN_APP) {
        adminSocketRef.current = null;
      } else {
        userSocketRef.current = null;
      }
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onConnectError);
      socket.off("rates:update", onRatesUpdate);
      socket.off("rate-settings:update", onRateSettingsUpdate);
      socket.off("announcement:new", onAnnouncementNew);
      socket.off("vehicles:update", onVehiclesUpdate);
      socket.off("announcements:update", onAnnouncementsListUpdate);
      socket.off("settings:update", onSettingsUpdateSocket);
      socket.off("companies:update", onCompaniesUpdateSocket);
      socket.off("quick-apps:update", onQuickAppsUpdateSocket);
      socket.off("user-sessions:update", onUserSessionsUpdate);
      socket.off("server:admin-presence", onAdminPresence);
      if (!IS_ADMIN_APP) {
        socket.off("user:show-window", onShowWindow);
        socket.off("user:take-screenshot", onTakeScreenshot);
        socket.off("user:app-update", onUserAppUpdate);
      }
      if (IS_ADMIN_APP) {
        socket.off("admin:screenshot-result", onScreenshotResult);
        socket.off("admin:user-update-status", onAdminUserUpdateStatus);
      }
      socket.disconnect();
    };
  }, [runtimeReady, apiUrl, socketAppKeys, loadPublicData, t.connectionError]);

  async function stageUserUpdatePackage() {
    const r = await window.desktopApi?.stageUserUpdateInstaller?.();
    if (r?.cancelled) return;
    if (r?.ok && r.meta) {
      setUserUpdateMeta(r.meta);
      showAdminToast(
        r.meta.version
          ? t.userUpdateStaged.replace("{version}", String(r.meta.version))
          : t.saveSuccess,
        true
      );
    } else {
      showAdminToast(t.saveFailed, false);
    }
  }

  function pushUserUpdateToSession(u) {
    if (!userUpdateMeta?.available) {
      showAdminToast(t.pushUserUpdateNoPackage, false);
      return;
    }
    if (!u?.id || !u.online) return;
    setUpdatePushPendingIds((prev) => new Set([...prev, u.id]));
    adminSocketRef.current?.emit("admin:push-user-update", { socketId: u.id });
    setTimeout(() => {
      setUpdatePushPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(u.id);
        return next;
      });
    }, 15000);
    showAdminToast(t.pushUserUpdateSent, true);
  }

  async function acceptPendingUserUpdate() {
    if (!pendingUserUpdate || userUpdateApplying) return;
    const adminSocketId = pendingUserUpdate.adminSocketId;
    const version = pendingUserUpdate.version;
    const emitStatus = (phase, message, ok) => {
      if (userSocketRef.current && adminSocketId) {
        userSocketRef.current.emit("user:app-update-status", {
          adminSocketId,
          phase,
          message,
          ok,
          version
        });
      }
    };
    if (!window.desktopApi?.applyRemoteUserUpdate) {
      showAdminToast?.(t.userUpdateApplyFailed, false);
      return;
    }
    setUserUpdateApplying(true);
    emitStatus("downloading", t.userUpdateApplying, true);
    try {
      const result = await window.desktopApi.applyRemoteUserUpdate({
        downloadUrl: pendingUserUpdate.downloadUrl,
        version
      });
      if (result?.ok) {
        emitStatus("installing", t.userUpdateApplying, true);
        setPendingUserUpdate(null);
      } else {
        emitStatus("error", t.userUpdateApplyFailed, false);
        setUserUpdateApplying(false);
      }
    } catch {
      emitStatus("error", t.userUpdateApplyFailed, false);
      setUserUpdateApplying(false);
    }
  }

  useEffect(() => {
    return () => {
      if (adminSaveToastTimerRef.current) clearTimeout(adminSaveToastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("kobi_language", language);
  }, [language]);

  useEffect(() => {
    localStorage.setItem("kobi_theme", theme);
    document.body.classList.remove("theme-light", "theme-dark");
    document.body.classList.add(theme === "dark" ? "theme-dark" : "theme-light");
    window.desktopApi?.setPopupTheme?.(theme);
    if (IS_ADMIN_APP) {
      window.desktopApi?.setPreviewTheme?.(theme);
    }
  }, [theme]);

  useEffect(() => {
    if (IS_USER_PREVIEW) {
      const unsub = window.desktopApi?.onThemeUpdate?.((t) => setTheme(t));
      return () => unsub?.();
    }
  }, []);

  useEffect(() => {
    const unsubscribe = window.desktopApi?.onOpenSettings?.(() => setShowUiSettings(true));
    return () => unsubscribe?.();
  }, []);

  useEffect(() => {
    if (!IS_ADMIN_APP) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const url = await window.desktopApi?.getTrayLogoDataUrl?.();
        if (!cancelled && typeof url === "string" && url) setAdminTrayLogoDataUrl(url);
      } catch {
        // ignored
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = window.desktopApi?.onOpenInfo?.(async () => {
      try {
        const info = await window.desktopApi?.getAppInfo?.();
        if (info) setAppInfo(info);
      } catch {
        // ignored
      }
      setShowInfoModal(true);
    });
    return () => unsubscribe?.();
  }, []);

  useEffect(() => {
    const unsubscribe = window.desktopApi?.onAlreadyRunning?.(() => {
      setPopup({ title: t.alreadyRunningTitle, message: t.alreadyRunningMessage, kind: "system" });
      setTimeout(() => setPopup(null), 4000);
    });
    return () => unsubscribe?.();
  }, [t.alreadyRunningMessage, t.alreadyRunningTitle]);

  useEffect(() => {
    if (IS_ADMIN_APP || IS_USER_PREVIEW) return undefined;
    const unsubDiscovery = window.desktopApi?.onLanDiscovery?.((payload) => {
      if (payload?.status === "started") setLanDiscoveryActive(true);
      if (payload?.status === "done") {
        setLanDiscoveryActive(false);
        if (!payload?.found) {
          setNeedsServerUrl(true);
          setShowServerUrlPanel(true);
          setServerUrlPanelUnlocked(false);
          setServerUrlPasswordDraft("");
          setServerUrlPasswordError("");
        }
      }
    });
    const unsubConfig = window.desktopApi?.onKobiConfigUpdated?.(async () => {
      try {
        const cfg = await window.desktopApi?.getRuntimeConfig?.();
        const cfgApi =
          cfg?.apiUrl && typeof cfg.apiUrl === "string" ? String(cfg.apiUrl).trim().replace(/\/$/, "") : "";
        if (!cfgApi) return;
        setApiUrl(cfgApi);
        setNeedsServerUrl(false);
        setShowServerUrlPanel(false);
        setServerUrlPanelUnlocked(false);
        setServerUrlPasswordDraft("");
        setServerUrlPasswordError("");
        setError("");
      } catch {
        // ignored
      }
    });
    return () => {
      unsubDiscovery?.();
      unsubConfig?.();
    };
  }, []);

  // User hatırlatma özelliği kaldırıldı.

  function renderReminderPanel() {
    return (
      <article className="card panel-card reminder-panel">
        <h3 className="user-panel-section-heading">
          {t.remindersHeading}
          <span className="heading-sub-note">{t.remindersPersonal}</span>
        </h3>
        <p className="muted reminder-slot-count">
          {userReminders.length}/{USER_REMINDERS_MAX}
        </p>
        <form className="reminder-add-form" onSubmit={addUserReminder}>
          <label className="small-label">{t.reminderNote}</label>
          <input
            className="mini-input"
            maxLength={REMINDER_NOTE_MAX}
            placeholder={t.reminderNotePlaceholder}
            value={reminderDraft.note}
            onChange={(e) => {
              setReminderFormError("");
              setReminderDraft((p) => ({ ...p, note: e.target.value.slice(0, REMINDER_NOTE_MAX) }));
            }}
          />
          <span className="muted reminder-char-count">
            {reminderDraft.note.length}/{REMINDER_NOTE_MAX} {t.reminderChars}
          </span>
          <div className="reminder-datetime-row">
            <div className="reminder-datetime-field">
              <label className="small-label">{t.reminderDate}</label>
              <input
                type="date"
                className="mini-input"
                min={reminderDateMin()}
                value={reminderDraft.date}
                onChange={(e) => {
                  setReminderFormError("");
                  setReminderDraft((p) => ({ ...p, date: e.target.value }));
                }}
              />
            </div>
            <div className="reminder-datetime-field">
              <label className="small-label">{t.reminderTime}</label>
              <div className="reminder-time-selects">
                <select
                  className="mini-input reminder-time-select"
                  value={reminderDraft.time ? String(Number(reminderDraft.time.split(":")[0])) : ""}
                  onChange={(e) => {
                    setReminderFormError("");
                    const h = e.target.value.padStart(2, "0");
                    const m = (reminderDraft.time.split(":")[1] ?? "00").padStart(2, "0");
                    setReminderDraft((p) => ({ ...p, time: `${h}:${m}` }));
                  }}
                >
                  <option value="" disabled>{t.reminderHourPlaceholder}</option>
                  {Array.from({ length: 24 }, (_, i) => (
                    <option key={i} value={String(i)}>{String(i).padStart(2, "0")}</option>
                  ))}
                </select>
                <span className="reminder-time-colon">:</span>
                <select
                  className="mini-input reminder-time-select"
                  value={reminderDraft.time ? (reminderDraft.time.split(":")[1] ?? "00") : ""}
                  onChange={(e) => {
                    setReminderFormError("");
                    const h = (reminderDraft.time.split(":")[0] ?? "00").padStart(2, "0");
                    const m = e.target.value.padStart(2, "0");
                    setReminderDraft((p) => ({ ...p, time: `${h}:${m}` }));
                  }}
                >
                  <option value="" disabled>{t.reminderMinPlaceholder}</option>
                  {[0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55].map((m) => (
                    <option key={m} value={String(m).padStart(2, "0")}>{String(m).padStart(2, "0")}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>
          {reminderFormError ? <p className="reminder-form-error">{reminderFormError}</p> : null}
          <button
            type="submit"
            className="mini-btn reminder-add-btn"
            disabled={userReminders.length >= USER_REMINDERS_MAX}
          >
            {t.addReminder}
          </button>
        </form>
        {userReminders.length === 0 ? (
          <p className="muted">{t.noRemindersYet}</p>
        ) : (
          <ul className="reminder-list">
            {userReminders.map((r) => {
              const raw = String(r.note ?? "").trim();
              const noteInsideFrame = raw.length > 0 && raw.length <= 10;
              return (
                <li key={r.id} className="reminder-list-item">
                  <div className="reminder-chip">
                    {!noteInsideFrame ? (
                      <span className="reminder-chip-label">{formatReminderChipLabel(r.note)}</span>
                    ) : null}
                    <div className="reminder-chip-frame">
                      {noteInsideFrame ? (
                        <span className="reminder-chip-note-inline">{raw}</span>
                      ) : null}
                      <span className="muted reminder-chip-when">
                        {t.reminderWhen}: {formatDateTime(new Date(r.atMs).toISOString())}
                      </span>
                      <button
                        type="button"
                        className="mini-btn btn-danger reminder-chip-delete"
                        onClick={() => removeUserReminder(r.id)}
                      >
                        {t.delete}
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </article>
    );
  }

  function panelLabelForKey(key) {
    switch (key) {
      case "rates":
        return t.rates;
      case "meal":
        return t.mealSectionHeading;
      case "firms":
        return String(settings.firmsTitle ?? "").trim() || t.firms;
      case "vehicles":
        return t.companyVehicles;
      case "quickapps":
        return (
          String(quickAppsForm.title ?? quickApps.title ?? "").trim() || t.adminTabQuickApps
        );
      default:
        return key;
    }
  }

  function moveUserPanelOrder(key, dir) {
    const current = normalizeUserPanelOrderClient(settingsForm.userPanelOrder);
    const idx = current.indexOf(key);
    if (idx === -1) return;
    const swapIdx = dir === "up" ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= current.length) return;
    const next = [...current];
    [next[idx], next[swapIdx]] = [next[swapIdx], next[idx]];
    setSettingsForm((prev) => ({ ...prev, userPanelOrder: next }));
    setSettings((prev) => ({ ...prev, userPanelOrder: next }));
  }

  function renderRatesPanel() {
    return (
      <article className="card panel-card user-rates-panel">
        <div className="user-rates-panel-head">
          <h3 className="user-panel-section-heading">{t.rates}</h3>
          <small className="updated-line user-rates-head-updated">
            {t.lastUpdated}: {formatDateTime(rates?.updatedAt)}
          </small>
        </div>
        <div className="user-rate-lines">
          <p>{rates?.pairs?.[0]?.from}/{rates?.pairs?.[0]?.to}: {rates?.pairs?.[0]?.value}</p>
          <p>{rates?.pairs?.[1]?.from}/{rates?.pairs?.[1]?.to}: {rates?.pairs?.[1]?.value}</p>
        </div>
      </article>
    );
  }

  function renderMealPanel() {
    return (
      <article className="card panel-card user-meal-panel" aria-label={t.mealSectionHeading}>
        <h3 className="user-panel-section-heading">{t.mealSectionHeading}</h3>
        <div className="user-meal-lines">
          {mealDisplayCells && mealDisplayCells.length > 0 ? (
            <MealYemekGrid cells={mealDisplayCells} />
          ) : String(displayedUserMealText ?? "").trim() ? (
            <p className="user-meal-text">{String(displayedUserMealText).trim()}</p>
          ) : (
            <p className="muted">—</p>
          )}
        </div>
      </article>
    );
  }

  function renderFirmsPanel() {
    return (
      <article className="card panel-card firms-panel">
        {(() => {
          const fh = String(settings.firmsTitle ?? "").trim() || t.firms;
          const intro = (settings.firmsIntro || "").trim();
          return (
            <div className="firms-block-head">
              <h3 className="firms-custom-title">{fh}</h3>
              {intro ? <p className="firms-intro-text">{settings.firmsIntro}</p> : null}
            </div>
          );
        })()}
        <div className="firms-row">
          {[...companies]
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
            .map((c) => {
              const tip = (c.description || "").trim() || c.name || "";
              return (
                <div
                  key={c.id}
                  className="firm-chip"
                  style={{
                    borderColor: c.color || "#2563eb",
                    color: c.color || "#2563eb",
                    background: `${c.color || "#2563eb"}14`
                  }}
                  title={tip}
                >
                  <span className="firm-chip-name">{c.name}</span>
                </div>
              );
            })}
        </div>
        {companies.length === 0 ? <p className="muted">{t.noFirmsYet}</p> : null}
      </article>
    );
  }

  function renderQuickAppsPanel() {
    const slotCount = normalizeQuickAppsSlotCountClient(quickApps.slotCount);
    const title = String(quickApps.title ?? "").trim() || t.quickAppsSectionHeading;
    const slots = buildQuickAppSlotList(quickApps.items, slotCount);
    const gridClass =
      slotCount === 9 ? "quick-apps-grid quick-apps-grid--9" : "quick-apps-grid quick-apps-grid--6";
    return (
      <article className="card panel-card user-quick-apps-panel">
        <h3>{title}</h3>
        <div className={gridClass} role="list">
          {slots.map((item, index) => {
            const hasLink = Boolean(String(item?.url ?? "").trim());
            const hasLogo = Boolean(String(item?.logoUrl ?? "").trim());
            if (!hasLink && !hasLogo) {
              return (
                <div key={`qa-empty-${index}`} className="quick-app-tile quick-app-tile-empty" aria-hidden />
              );
            }
            const label = String(item?.label ?? "").trim() || t.quickAppsEmptySlot;
            return (
              <button
                key={`qa-${index}-${item?.id ?? index}`}
                type="button"
                className="quick-app-tile"
                role="listitem"
                title={hasLink ? item.url : label}
                disabled={!hasLink}
                onClick={() => openQuickAppLink(item?.url)}
              >
                {hasLogo ? (
                  <img src={item.logoUrl} alt={label} className="quick-app-logo" />
                ) : (
                  <span className="quick-app-fallback-label">{label}</span>
                )}
              </button>
            );
          })}
        </div>
      </article>
    );
  }

  function renderVehiclesPanel() {
    return (
      <article className="card panel-card vehicle-panel">
        <h3>{t.companyVehicles}</h3>
        <div className="vehicle-list">
          {vehicles.map((v) => (
            <div key={v.id} className="vehicle">
              <img src={v.imageUrl} alt={String(v.plate ?? "").toUpperCase()} />
              <div>
                <strong>{String(v.plate ?? "").toUpperCase()}</strong>
                {v.inspectionDate ? (
                  <p
                    className={
                      isVehicleInspectionDueThisMonth(v.inspectionDate)
                        ? "vehicle-inspection-due"
                        : "muted"
                    }
                  >
                    {t.vehicleInspection}: {formatVehicleInspectionDate(v.inspectionDate, language)}
                  </p>
                ) : null}
                <p>{t.km}: {v.km}</p>
                <div className="vehicle-dual-fuel">
                  {(() => {
                    const selectedTypes = Array.isArray(v.fuelTypes) ? v.fuelTypes : [];
                    const hasGasoline = selectedTypes.includes("Benzin");
                    const hasLpg = selectedTypes.includes("LPG");
                    const typeLabel = {
                      Benzin: t.gasoline,
                      LPG: t.lpg,
                      Mazot: t.diesel
                    };
                    const badges = hasGasoline && hasLpg
                      ? [
                          { label: t.gasoline, value: v.fuel ?? 0 },
                          { label: t.lpg, value: v.fuelLpg ?? 0 }
                        ]
                      : selectedTypes.length > 0
                        ? selectedTypes.map((ft) => ({
                            label: typeLabel[ft] || ft,
                            value: v.fuel ?? 0
                          }))
                        : [{ label: t.fuel, value: v.fuel ?? 0 }];
                    return badges.map((b, idx) => (
                      <span key={`${b.label}-${idx}`} className={`vehicle-fuel-badge ${isLowFuel(b.value) ? "fuel-low" : ""}`}>
                        <span className="vehicle-fuel-type-label">{b.label}</span>
                        <span className="vehicle-fuel-pct">{b.value}%</span>
                      </span>
                    ));
                  })()}
                </div>
                <small className="updated-line">
                  {t.lastUpdated}: {formatDateTime(v.updatedAt)}
                </small>
              </div>
            </div>
          ))}
        </div>
      </article>
    );
  }

  const headerUsesUserBranding = !IS_ADMIN_APP;
  const headerTitle = headerUsesUserBranding ? settings.title || "KobiTools" : "KobiTools";
  /** Sunucu logoUrl bos ise yerel marka (public/kobi-brand.png) */
  const defaultBrandLogo = `${import.meta.env.BASE_URL}kobi-brand.png`;
  const headerLogoSrc = headerUsesUserBranding
    ? settings.logoUrl?.trim() || defaultBrandLogo
    : adminTrayLogoDataUrl || defaultBrandLogo;

  return (
    <main className={`page ${IS_ADMIN_APP ? "admin-page" : "user-page"}`}>
      <header className="topbar card">
        {!IS_ADMIN_APP ? (
          <>
            <div className="app-title-wrap">
              {headerLogoSrc ? (
                <img className="app-logo" src={headerLogoSrc} alt="" />
              ) : (
                <div className="app-logo fallback-logo">K</div>
              )}
              <div className="app-title-text">
                <strong className="user-topbar-title">{headerTitle}</strong>
                <span className="muted user-topbar-version">({t.noLogin})</span>
              </div>
            </div>
            <div className="topbar-actions">
              {isPackagedUserMode ? (
                <button
                  type="button"
                  className="mini-btn user-server-edit-btn"
                  onClick={openServerUrlPanelForEdit}
                  title={t.userServerEditUrl}
                >
                  IP
                </button>
              ) : null}
              <button
                type="button"
                className="refresh-btn"
                onClick={handleManualRefresh}
                disabled={refreshing || !hasValidApiUrl(apiUrl)}
                title={t.refresh}
                aria-label={t.refresh}
              >
                {refreshing ? t.refreshing : t.refresh}
              </button>
              {window.desktopApi && (
                <button
                  type="button"
                  className="tray-minimize-btn"
                  onClick={() => window.desktopApi.hideWindow()}
                  title={t.minimizeToTray}
                  aria-label={t.minimizeToTray}
                >
                  ✕
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="app-title-wrap">
              {headerLogoSrc ? (
                <img className="app-logo" src={headerLogoSrc} alt="" />
              ) : (
                <div className={`app-logo fallback-logo ${IS_ADMIN_APP ? "fallback-logo-tray" : ""}`}>K</div>
              )}
              <div>
                <strong>{headerTitle}</strong> <span className="muted">({t.adminMode})</span>
              </div>
            </div>
            <button
              type="button"
              className="refresh-btn"
              onClick={handleManualRefresh}
              disabled={refreshing}
              title={t.refresh}
              aria-label={t.refresh}
            >
              {refreshing ? t.refreshing : t.refresh}
            </button>
          </>
        )}
      </header>
      {!IS_ADMIN_APP && error ? (
        <p className="user-connection-msg user-connection-msg-below-bar" role="alert">
          <span className="user-connection-msg-text">{error}</span>
          {isPackagedUserMode ? (
            <button
              type="button"
              className="mini-btn user-server-edit-inline"
              onClick={openServerUrlPanelForEdit}
            >
              {t.userServerEditUrl}
            </button>
          ) : null}
        </p>
      ) : null}
      {IS_ADMIN_APP && error ? <p className="error-text">{error}</p> : null}

      {IS_ADMIN_APP && adminSaveToast ? (
        <div className={`admin-save-toast ${adminSaveToast.type}`} role="status" aria-live="polite">
          {adminSaveToast.msg ?? (adminSaveToast.type === "success" ? t.saveSuccess : t.saveFailed)}
        </div>
      ) : null}

      {!IS_ADMIN_APP && !IS_USER_PREVIEW ? (
        <p className={`user-admin-presence ${adminServerOnline ? "is-online" : "is-offline"}`}>
          {adminServerOnline ? t.adminPresenceOnline : t.adminPresenceOffline}
        </p>
      ) : null}

      {!IS_ADMIN_APP &&
      !IS_USER_PREVIEW &&
      isPackagedUserMode &&
      (showServerUrlPanel || needsServerUrl || (lanDiscoveryActive && !hasValidApiUrl(apiUrl))) ? (
        <aside className="overlay user-server-setup-overlay">
          <div className="card settings-modal user-server-setup-modal">
            <h3>{t.userServerSetupTitle}</h3>
            {lanDiscoveryActive && !hasValidApiUrl(apiUrl) ? (
              <p className="muted user-server-discovering">{t.userServerDiscovering}</p>
            ) : !serverUrlPanelUnlocked ? (
              <form className="user-server-password-form" onSubmit={handleServerUrlPasswordSubmit}>
                <p className="muted user-server-setup-hint">{t.userServerPasswordHint}</p>
                <label className="small-label" htmlFor="user-server-password-input">
                  {t.userServerPasswordTitle}
                </label>
                <input
                  id="user-server-password-input"
                  type="password"
                  className="mini-input"
                  autoComplete="off"
                  placeholder={t.userServerPasswordPlaceholder}
                  value={serverUrlPasswordDraft}
                  onChange={(e) => {
                    setServerUrlPasswordDraft(e.target.value);
                    setServerUrlPasswordError("");
                  }}
                />
                {serverUrlPasswordError ? (
                  <p className="user-server-password-error" role="alert">
                    {serverUrlPasswordError}
                  </p>
                ) : null}
                <div className="row user-server-setup-actions">
                  <button type="submit">{t.userServerPasswordContinue}</button>
                  {hasValidApiUrl(apiUrl) ? (
                    <button type="button" className="mini-btn" onClick={closeServerUrlPanel}>
                      {t.close}
                    </button>
                  ) : null}
                </div>
              </form>
            ) : (
              <>
                <p className="muted user-server-setup-hint">{t.userServerSetupHint}</p>
                <label className="small-label" htmlFor="user-server-url-input">
                  {t.userServerSetupTitle}
                </label>
                <input
                  id="user-server-url-input"
                  className="mini-input"
                  placeholder={t.userServerUrlPlaceholder}
                  value={serverUrlDraft}
                  onChange={(e) => setServerUrlDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSaveServerUrl();
                  }}
                />
                <div className="row user-server-setup-actions">
                  <button type="button" onClick={() => void handleSaveServerUrl()}>
                    {t.userServerSave}
                  </button>
                  <button type="button" className="mini-btn" onClick={() => void handleUseLocalhostServer()}>
                    {t.userServerUseLocalhost}
                  </button>
                  {hasValidApiUrl(apiUrl) ? (
                    <button type="button" className="mini-btn" onClick={closeServerUrlPanel}>
                      {t.close}
                    </button>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </aside>
      ) : null}

      {pendingUserUpdate && !IS_ADMIN_APP && !IS_USER_PREVIEW ? (
        <aside className="overlay user-update-overlay">
          <div className="card settings-modal user-update-modal">
            <h3>{t.userUpdateOfferTitle}</h3>
            <p>
              {t.userUpdateOfferBody.replace("{version}", String(pendingUserUpdate.version || "—"))}
            </p>
            <div className="row user-update-modal-actions">
              <button
                type="button"
                onClick={() => void acceptPendingUserUpdate()}
                disabled={userUpdateApplying}
              >
                {userUpdateApplying ? t.userUpdateApplying : t.userUpdateOfferInstall}
              </button>
              <button
                type="button"
                className="mini-btn"
                onClick={() => setPendingUserUpdate(null)}
                disabled={userUpdateApplying}
              >
                {t.userUpdateOfferLater}
              </button>
            </div>
          </div>
        </aside>
      ) : null}

      {!IS_ADMIN_APP ? (
        <div className="user-scroll-dock">
          <section className="panel-stack user-panel-stack-upper">
            {normalizeUserPanelOrderClient(settings.userPanelOrder).map((panelKey) => {
              switch (panelKey) {
                case "rates":
                  return <div key={panelKey}>{renderRatesPanel()}</div>;
                case "meal":
                  return <div key={panelKey}>{renderMealPanel()}</div>;
                case "firms":
                  return <div key={panelKey}>{renderFirmsPanel()}</div>;
                case "vehicles":
                  return <div key={panelKey}>{renderVehiclesPanel()}</div>;
                case "quickapps":
                  return <div key={panelKey}>{renderQuickAppsPanel()}</div>;
                default:
                  return null;
              }
            })}
          </section>
          <div
            className={`card panel-card user-bottom-spacer ${String(settings.userTickerText ?? "").trim() ? "user-bottom-spacer-has-text" : ""}`}
            aria-label={String(settings.userTickerText ?? "").trim() ? t.userTickerSection : undefined}
          >
            {String(settings.userTickerText ?? "").trim() ? (
              <div className="user-ticker-marquee">
                <div
                  className="user-ticker-track"
                  style={{ color: getUserTickerHex(normalizeUserTickerColorClient(settings.userTickerColor)) }}
                >
                  <span className="user-ticker-seg">{String(settings.userTickerText).trim()}</span>
                  <span className="user-ticker-seg" aria-hidden>
                    {String(settings.userTickerText).trim()}
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="admin-shell card">
          <nav className="admin-tabs" aria-label="Admin">
            {[
              { id: "general", label: t.adminTabGeneral },
              { id: "rates", label: t.adminTabRates },
              { id: "companies", label: t.adminTabFirms },
              { id: "announcements", label: t.adminTabNews },
              { id: "vehicles", label: t.adminTabVehicles },
              { id: "other", label: t.adminTabOther },
              { id: "quickapps", label: t.adminTabQuickApps }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={`admin-tab ${adminTab === tab.id ? "admin-tab-active" : ""}`}
                onClick={() => setAdminTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </nav>
          <div className="admin-tab-body">
            {adminTab === "general" && (
              <div className="admin-general-wrap">
                <form className="admin-form" onSubmit={saveWindowTitleSettings}>
                  <div className="admin-general-panel">
                    <h3>{t.settings}</h3>
                    <input
                      placeholder={t.title}
                      maxLength={WINDOW_TITLE_MAX}
                      value={settingsForm.title}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          title: e.target.value.slice(0, WINDOW_TITLE_MAX)
                        })
                      }
                    />
                    <input placeholder={t.logoUrl} value={settingsForm.logoUrl} onChange={(e) => setSettingsForm({ ...settingsForm, logoUrl: e.target.value })} />
                    <button type="submit">{t.save}</button>
                  </div>
                </form>
                <form className="admin-form" onSubmit={saveUserTickerSettings}>
                  <div className="admin-general-panel">
                    <h3 className="admin-subheading">{t.userTickerSection}</h3>
                    <p className="muted">{t.userTickerHelp}</p>
                    <textarea
                      rows={2}
                      maxLength={USER_TICKER_MAX}
                      value={settingsForm.userTickerText ?? ""}
                      onChange={(e) =>
                        setSettingsForm((p) => ({
                          ...p,
                          userTickerText: e.target.value.slice(0, USER_TICKER_MAX)
                        }))
                      }
                      placeholder=""
                      spellCheck={false}
                      aria-label={t.userTickerSection}
                    />
                    <p className="muted user-ticker-count">
                      {(settingsForm.userTickerText ?? "").length}/{USER_TICKER_MAX}
                    </p>
                    <p className="small-label">{t.userTickerColorLabel}</p>
                    <div className="user-ticker-color-pick" role="radiogroup" aria-label={t.userTickerColorLabel}>
                      {USER_TICKER_COLORS.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          title={c.id}
                          className={`user-ticker-swatch ${settingsForm.userTickerColor === c.id ? "user-ticker-swatch-selected" : ""}`}
                          style={{ background: c.hex }}
                          onClick={() => setSettingsForm((p) => ({ ...p, userTickerColor: c.id }))}
                        />
                      ))}
                    </div>
                    <button type="submit">{t.save}</button>
                  </div>
                </form>
                <form className="admin-form" onSubmit={saveUserPanelOrder}>
                  <div className="admin-general-panel">
                    <h3 className="admin-subheading">{t.userPanelOrderHeading}</h3>
                    <p className="muted">{t.userPanelOrderHelp}</p>
                    <div className="admin-panel-order-list">
                      {normalizeUserPanelOrderClient(settingsForm.userPanelOrder).map((panelKey, idx, arr) => (
                        <div key={panelKey} className="admin-panel-order-row">
                          <span className="admin-panel-order-label">{idx + 1}. {panelLabelForKey(panelKey)}</span>
                          <div className="row">
                            <button
                              type="button"
                              className="mini-btn"
                              disabled={idx === 0}
                              onClick={() => moveUserPanelOrder(panelKey, "up")}
                            >
                              {t.moveUp}
                            </button>
                            <button
                              type="button"
                              className="mini-btn"
                              disabled={idx === arr.length - 1}
                              onClick={() => moveUserPanelOrder(panelKey, "down")}
                            >
                              {t.moveDown}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    <button type="submit">{t.save}</button>
                  </div>
                </form>
                <section className="admin-general-panel admin-connected-users" aria-label={t.connectedUsers}>
                  <h3>{t.connectedUsers}</h3>
                  <div className="admin-user-update-block">
                    <h4 className="admin-subheading">{t.userUpdateSection}</h4>
                    <p className="muted">{t.userUpdateStageHelp}</p>
                    {userUpdateMeta?.available ? (
                      <p className="muted admin-user-update-staged">
                        {t.userUpdateStaged.replace("{version}", String(userUpdateMeta.version || "—"))}
                      </p>
                    ) : (
                      <p className="muted">{t.userUpdateNotStaged}</p>
                    )}
                    <button type="button" className="mini-btn" onClick={() => void stageUserUpdatePackage()}>
                      {t.userUpdateStageBtn}
                    </button>
                  </div>
                  <p className="muted user-session-label-section-hint">{t.userSessionDisplayNameHelp}</p>
                  {userSessions.length === 0 ? (
                    <p className="muted">{t.noConnectedUsers}</p>
                  ) : (
                    <ol className="user-session-list">
                      {userSessions.map((u) => {
                        const isOnline = u.online !== false;
                        const ip = String(u.clientIp || "").trim();
                        const custom = String(u.label || "").trim();
                        const title = custom || `${t.userSlot} ${u.order}`;
                        return (
                          <li
                            key={u.id || `${u.order}-${u.since}`}
                            className={isOnline ? "" : "user-session-li-offline"}
                          >
                            <span className="user-session-name" title={title}>
                              {custom || `${t.userSlot} ${u.order}`}
                            </span>
                            <span
                              className={isOnline ? "user-session-online" : "user-session-offline"}
                              title={isOnline ? t.userOnline : t.userOffline}
                            >
                              {isOnline ? t.userOnline : t.userOffline}
                            </span>
                          {u.clientIp ? (
                            <div className="user-session-label-row">
                              <label className="small-label user-session-label-field-label">{t.userSessionDisplayName}</label>
                              <input
                                type="text"
                                className="user-session-label-input"
                                maxLength={USER_IP_LABEL_MAX}
                                value={userIpLabelByIp[ip] ?? ""}
                                placeholder={t.userSlot}
                                onFocus={() => {
                                  userIpLabelEditRef.current = ip;
                                }}
                                onBlur={() => {
                                  userIpLabelEditRef.current = null;
                                }}
                                onChange={(e) =>
                                  setUserIpLabelByIp((p) => ({
                                    ...p,
                                    [ip]: e.target.value.slice(0, USER_IP_LABEL_MAX)
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="mini-btn user-session-label-save"
                                onClick={() => void saveUserIpLabel(ip)}
                              >
                                {t.save}
                              </button>
                            </div>
                          ) : null}
                          {(u.hostname || u.clientIp) ? (
                            <span className="muted user-session-meta">
                              {u.hostname ? (
                                <span className="user-session-meta-item" title={`${t.userSessionPc}: ${u.hostname}`}>
                                  {t.userSessionPc}: {u.hostname}
                                </span>
                              ) : null}
                              {u.hostname && u.clientIp ? <span className="user-session-meta-sep"> · </span> : null}
                              {u.clientIp ? (
                                <span className="user-session-meta-item" title={`${t.userSessionIp}: ${u.clientIp}`}>
                                  {t.userSessionIp}: {u.clientIp}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                          <span className="muted user-session-time">
                            {isOnline
                              ? `${t.userConnectedAt}: ${formatDateTime(u.since)}`
                              : `${t.userDisconnectedAt}: ${formatDateTime(u.disconnectedAt || u.since)}`}
                          </span>
                          {isOnline && (
                            <div className="user-session-actions">
                              <button
                                type="button"
                                className="mini-btn user-session-show-window"
                                onClick={() => {
                                  adminSocketRef.current?.emit("admin:show-user-window", { socketId: u.id });
                                }}
                                title={t.showUserWindow}
                              >
                                {t.showUserWindow}
                              </button>
                              <button
                                type="button"
                                className="mini-btn user-session-screenshot-btn"
                                disabled={screenshotPendingIds.has(u.id)}
                                onClick={() => {
                                  setScreenshotPendingIds((prev) => new Set([...prev, u.id]));
                                  adminSocketRef.current?.emit("admin:request-screenshot", { socketId: u.id });
                                }}
                                title={t.screenshotUser}
                              >
                                {screenshotPendingIds.has(u.id) ? t.screenshotPending : t.screenshotUser}
                              </button>
                              <button
                                type="button"
                                className="mini-btn user-session-update-btn"
                                disabled={!userUpdateMeta?.available || updatePushPendingIds.has(u.id)}
                                onClick={() => pushUserUpdateToSession(u)}
                                title={userUpdateMeta?.available ? t.pushUserUpdate : t.pushUserUpdateNoPackage}
                              >
                                {updatePushPendingIds.has(u.id) ? t.pushUserUpdatePending : t.pushUserUpdate}
                              </button>
                            </div>
                          )}
                        </li>
                        );
                      })}
                    </ol>
                  )}
                </section>
              </div>
            )}

            {adminTab === "rates" && (
              <form className="admin-form" onSubmit={saveRateSettings}>
                <h3>{t.rates}</h3>
                <div className="rate-source-info muted">
                  <p className="rate-source-title">{t.rateDataSourceHeading}</p>
                  <p>{t.rateDataSourceBank}</p>
                  <p>{t.rateDataSourceSchedule}</p>
                </div>
                <label className="small-label">{t.rateSource1}</label>
                <select value={rateForm.source1} onChange={(e) => setRateForm((prev) => ({ ...prev, source1: e.target.value }))}>
                  {(rateSettings.availableCurrencies || []).map((code) => (
                    <option key={code} value={code}>{code}</option>
                  ))}
                </select>
                <label className="small-label">{t.rateTarget1}</label>
                <select value={rateForm.target1} onChange={(e) => setRateForm((prev) => ({ ...prev, target1: e.target.value }))}>
                  {(rateSettings.availableCurrencies || []).map((code) => (
                    <option key={code} value={code}>{code}</option>
                  ))}
                </select>
                <label className="small-label">{t.rateSource2}</label>
                <select value={rateForm.source2} onChange={(e) => setRateForm((prev) => ({ ...prev, source2: e.target.value }))}>
                  {(rateSettings.availableCurrencies || []).map((code) => (
                    <option key={code} value={code}>{code}</option>
                  ))}
                </select>
                <label className="small-label">{t.rateTarget2}</label>
                <select value={rateForm.target2} onChange={(e) => setRateForm((prev) => ({ ...prev, target2: e.target.value }))}>
                  {(rateSettings.availableCurrencies || []).map((code) => (
                    <option key={code} value={code}>{code}</option>
                  ))}
                </select>
                <button type="submit">{t.saveRates}</button>
              </form>
            )}

            {adminTab === "companies" && (
              <div className="admin-form admin-firms-editor">
                <form className="admin-form firm-intro-form" onSubmit={saveFirmsSectionIntro}>
                  <label className="small-label">{t.firmsSectionHeading}</label>
                  <input
                    value={settingsForm.firmsTitle ?? ""}
                    onChange={(e) => setSettingsForm((p) => ({ ...p, firmsTitle: e.target.value.slice(0, 120) }))}
                    maxLength={120}
                  />
                  <p className="muted firms-heading-help">{t.firmsSectionHeadingHelp}</p>
                  <button type="button" className="mini-btn" onClick={saveMiniNoteTitle}>
                    {t.saveMiniNoteTitle}
                  </button>
                  <label className="small-label">{t.firmsSectionIntro}</label>
                  <textarea
                    rows={3}
                    value={settingsForm.firmsIntro ?? ""}
                    onChange={(e) => setSettingsForm((p) => ({ ...p, firmsIntro: e.target.value }))}
                    placeholder={t.firmsSectionIntro}
                  />
                  <button type="submit">{t.saveFirmsIntro}</button>
                </form>
                <form className="admin-form firm-add-form" onSubmit={addCompany}>
                  <label className="small-label">{t.firmName}</label>
                  <input
                    maxLength={MINI_NOTE_NAME_MAX}
                    value={newCompany.name}
                    onChange={(e) =>
                      setNewCompany((p) => ({ ...p, name: e.target.value.slice(0, MINI_NOTE_NAME_MAX) }))
                    }
                  />
                  <label className="small-label">{t.firmColor}</label>
                  <input type="color" value={newCompany.color} onChange={(e) => setNewCompany((p) => ({ ...p, color: e.target.value }))} />
                  <label className="small-label">{t.firmDescription}</label>
                  <textarea rows={2} value={newCompany.description} onChange={(e) => setNewCompany((p) => ({ ...p, description: e.target.value }))} />
                  <button type="submit">{t.addFirm}</button>
                </form>
                {[...companies]
                  .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
                  .map((c) => (
                    <div key={c.id} className="firm-admin-row">
                      <label className="small-label">{t.firmName}</label>
                      <input
                        maxLength={MINI_NOTE_NAME_MAX}
                        value={companyDrafts[c.id]?.name ?? ""}
                        onChange={(e) =>
                          setCompanyDrafts((prev) => ({
                            ...prev,
                            [c.id]: { ...(prev[c.id] || {}), name: e.target.value.slice(0, MINI_NOTE_NAME_MAX) }
                          }))
                        }
                      />
                      <label className="small-label">{t.firmColor}</label>
                      <input
                        type="color"
                        value={companyDrafts[c.id]?.color ?? "#2563eb"}
                        onChange={(e) =>
                          setCompanyDrafts((prev) => ({ ...prev, [c.id]: { ...(prev[c.id] || {}), color: e.target.value } }))
                        }
                      />
                      <label className="small-label">{t.firmDescription}</label>
                      <textarea
                        rows={2}
                        value={companyDrafts[c.id]?.description ?? ""}
                        onChange={(e) =>
                          setCompanyDrafts((prev) => ({ ...prev, [c.id]: { ...(prev[c.id] || {}), description: e.target.value } }))
                        }
                      />
                      <label className="small-label">{t.firmOrder}</label>
                      <input
                        className="mini-input"
                        inputMode="numeric"
                        value={companyDrafts[c.id]?.order ?? 0}
                        onChange={(e) =>
                          setCompanyDrafts((prev) => ({
                            ...prev,
                            [c.id]: { ...(prev[c.id] || {}), order: Number(e.target.value.replace(/\D/g, "")) || 0 }
                          }))
                        }
                      />
                      <div className="row">
                        <button type="button" className="mini-btn" onClick={() => saveCompany(c.id)}>
                          {t.saveFirm}
                        </button>
                        <button type="button" className="mini-btn btn-danger" onClick={() => removeCompany(c.id)}>
                          {t.deleteFirm}
                        </button>
                      </div>
                    </div>
                  ))}
                <p className="muted firms-hint firms-hint-below">{t.firmHint}</p>
              </div>
            )}

            {adminTab === "announcements" && (
              <div className="admin-form">
                <div className="announcement-sound-block">
                  <label className="check-item">
                    <input
                      type="checkbox"
                      checked={settingsForm.announcementSoundEnabled !== false}
                      onChange={(e) =>
                        setSettingsForm((p) => ({ ...p, announcementSoundEnabled: e.target.checked }))
                      }
                    />
                    <span>{t.announcementSoundOn}</span>
                  </label>
                  <p className="muted">{t.announcementSoundHelp}</p>
                  <h3 className="admin-subheading">{t.popupStyleHeading}</h3>
                  <p className="muted">{t.popupStyleHelp}</p>
                  <div className="popup-style-grid" role="radiogroup" aria-label={t.popupStyleHeading}>
                    {ANNOUNCEMENT_POPUP_STYLES.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className={`popup-style-swatch ${settingsForm.announcementPopupStyle === id ? "popup-style-swatch-selected" : ""}`}
                        onClick={() => setSettingsForm((p) => ({ ...p, announcementPopupStyle: id }))}
                      >
                        <span className={`popup-style-swatch-dot popup-style-dot-${id}`} aria-hidden />
                        <span className="popup-style-swatch-text">{getPopupStyleLabel(t, id)}</span>
                      </button>
                    ))}
                  </div>
                  <button type="button" className="mini-btn" onClick={saveAnnouncementSoundSettings}>
                    {t.save}
                  </button>
                </div>
                <form onSubmit={addAnnouncement}>
                  <h3>{t.addAnnouncement}</h3>
                  <input
                    placeholder={t.title}
                    value={newAnnouncement.title}
                    onChange={(e) => setNewAnnouncement({ ...newAnnouncement, title: e.target.value })}
                  />
                  <textarea
                    rows={3}
                    placeholder={t.message}
                    value={newAnnouncement.message}
                    onChange={(e) => setNewAnnouncement({ ...newAnnouncement, message: e.target.value })}
                  />
                  <label className="small-label">{t.publishTimeLabel}</label>
                  <input
                    type="time"
                    value={newAnnouncement.publishTime ?? "09:00"}
                    onChange={(e) => setNewAnnouncement({ ...newAnnouncement, publishTime: e.target.value })}
                  />
                  <p className="muted">{t.publishTimeHelp}</p>
                  <label className="small-label">{t.popupDurationSeconds}</label>
                  <input
                    className="mini-input"
                    inputMode="numeric"
                    value={newAnnouncement.popupSeconds ?? 6}
                    onChange={(e) =>
                      setNewAnnouncement((p) => ({
                        ...p,
                        popupSeconds: Math.max(2, Math.min(3600, Number(e.target.value.replace(/\D/g, "")) || 2))
                      }))
                    }
                  />
                  <button type="submit">{t.save}</button>
                </form>
                <section>
                  <h3>
                    {t.sentNotifications} ({announcements.length}/{MAX_SCHEDULED_NOTIFICATIONS})
                  </h3>
                  {announcements.length === 0 ? (
                    <p className="muted">Henüz duyuru yok.</p>
                  ) : (
                    announcements.map((a) => (
                      <div key={a.id} className="announcement">
                        {editAnnouncement?.id === a.id ? (
                          <>
                            <input
                              value={editAnnouncement.title}
                              onChange={(e) => setEditAnnouncement({ ...editAnnouncement, title: e.target.value })}
                            />
                            <textarea
                              rows={2}
                              value={editAnnouncement.message}
                              onChange={(e) => setEditAnnouncement({ ...editAnnouncement, message: e.target.value })}
                            />
                            <label className="small-label">{t.publishTimeLabel}</label>
                            <input
                              type="time"
                              value={editAnnouncement.publishTime ?? "09:00"}
                              onChange={(e) =>
                                setEditAnnouncement({ ...editAnnouncement, publishTime: e.target.value })
                              }
                            />
                            <label className="small-label">{t.popupDurationSeconds}</label>
                            <input
                              className="mini-input"
                              inputMode="numeric"
                              value={editAnnouncement.popupSeconds ?? 6}
                              onChange={(e) =>
                                setEditAnnouncement({
                                  ...editAnnouncement,
                                  popupSeconds: Math.max(2, Math.min(3600, Number(e.target.value.replace(/\D/g, "")) || 2))
                                })
                              }
                            />
                            <div className="row">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await updateAnnouncement(a.id, {
                                      title: editAnnouncement.title,
                                      message: editAnnouncement.message,
                                      popupSeconds: editAnnouncement.popupSeconds ?? 6,
                                      publishTime: editAnnouncement.publishTime ?? "09:00"
                                    });
                                    setEditAnnouncement(null);
                                    showAdminSaveResult(true);
                                  } catch {
                                    showAdminSaveResult(false);
                                  }
                                }}
                              >
                                {t.update}
                              </button>
                              <button type="button" onClick={() => setEditAnnouncement(null)}>
                                {t.cancel}
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <strong>{a.title}</strong>
                            <p>{a.message}</p>
                            <div className="announcement-schedule muted">
                              <div>
                                {t.publishTimeLabel}: {a.publishTime ?? "09:00"}
                              </div>
                              <div>
                                {t.popupDurationSeconds}: {a.popupSeconds ?? 6}
                              </div>
                            </div>
                            <div className="row">
                              <button
                                type="button"
                                onClick={() =>
                                  setEditAnnouncement({
                                    id: a.id,
                                    title: a.title,
                                    message: a.message,
                                    popupSeconds: a.popupSeconds ?? 6,
                                    publishTime: a.publishTime ?? "09:00"
                                  })
                                }
                              >
                                {t.edit}
                              </button>
                              <button type="button" onClick={() => removeAnnouncement(a.id)}>
                                {t.delete}
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ))
                  )}
                </section>
              </div>
            )}

            {adminTab === "vehicles" && (
              <div className="admin-form">
                <input
                  ref={vehicleImageFileRef}
                  type="file"
                  accept="image/*"
                  className="vehicle-image-file-input"
                  aria-hidden
                  tabIndex={-1}
                  onChange={handleVehicleImageFileChange}
                />
                <div className="vehicle-list admin-vehicle-list">
                  {vehicles.map((v) => {
                    const displayImg = vehicleDisplayImageUrl(adminVehicleDrafts[v.id], v);
                    const inspectionRaw = (adminVehicleDrafts[v.id]?.inspectionDate ?? v.inspectionDate ?? "").trim();
                    const inspectionWarn = inspectionRaw ? isVehicleInspectionDueThisMonth(inspectionRaw) : false;
                    return (
                    <div key={v.id} className="vehicle">
                      {displayImg ? (
                        <img
                          src={displayImg}
                          alt=""
                          className="vehicle-thumb"
                        />
                      ) : (
                        <div className="vehicle-thumb vehicle-thumb-placeholder" aria-hidden />
                      )}
                      <div>
                        <strong>{v.plate}</strong>
                        {inspectionRaw ? (
                          <p className={`vehicle-inspection-summary ${inspectionWarn ? "vehicle-inspection-due" : "muted"}`}>
                            {t.vehicleInspection}: {formatVehicleInspectionDate(inspectionRaw, language)}
                          </p>
                        ) : null}
                        <label className="small-label">{t.plate}</label>
                        <input
                          className="mini-input"
                          value={adminVehicleDrafts[v.id]?.plate ?? ""}
                          onChange={(e) =>
                            setAdminVehicleDrafts((prev) => ({ ...prev, [v.id]: { ...(prev[v.id] || {}), plate: e.target.value } }))
                          }
                        />
                        <label className="small-label">{t.vehicleImage}</label>
                        <div className="vehicle-image-actions">
                          <button type="button" className="mini-btn" onClick={() => pickVehicleImage({ type: "edit", id: v.id })}>
                            {t.vehicleImagePick}
                          </button>
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() =>
                              setAdminVehicleDrafts((prev) => ({
                                ...prev,
                                [v.id]: { ...(prev[v.id] || {}), imageUrl: "" }
                              }))
                            }
                          >
                            {t.vehicleImageClear}
                          </button>
                        </div>
                        <label className="small-label">{t.vehicleImageOptionalUrl}</label>
                        <input
                          className="mini-input"
                          placeholder="https://..."
                          value={displayImg.startsWith("data:") ? "" : displayImg}
                          onChange={(e) =>
                            setAdminVehicleDrafts((prev) => ({
                              ...prev,
                              [v.id]: { ...(prev[v.id] || {}), imageUrl: e.target.value }
                            }))
                          }
                        />
                        <p className="muted vehicle-image-hint">{t.vehicleImageHint}</p>
                        <label className="small-label">{t.km}</label>
                        <input
                          className="mini-input"
                          value={adminVehicleDrafts[v.id]?.km ?? ""}
                          onChange={(e) =>
                            setAdminVehicleDrafts((prev) => ({ ...prev, [v.id]: { ...(prev[v.id] || {}), km: e.target.value } }))
                          }
                        />
                        {(adminVehicleDrafts[v.id]?.fuelTypes || []).includes("Benzin") &&
                         (adminVehicleDrafts[v.id]?.fuelTypes || []).includes("LPG") ? (
                          <div className="dual-fuel-inputs">
                            <div>
                              <label className="small-label">{t.gasoline} %</label>
                              <div className="input-with-suffix">
                                <input
                                  className="mini-input with-suffix"
                                  inputMode="numeric"
                                  value={adminVehicleDrafts[v.id]?.fuel ?? ""}
                                  onChange={(e) => handleFuelInput(v.id, e.target.value)}
                                />
                                <span className="suffix">%</span>
                              </div>
                            </div>
                            <div>
                              <label className="small-label">{t.lpg} %</label>
                              <div className="input-with-suffix">
                                <input
                                  className="mini-input with-suffix"
                                  inputMode="numeric"
                                  value={adminVehicleDrafts[v.id]?.fuelLpg ?? ""}
                                  onChange={(e) =>
                                    setAdminVehicleDrafts((prev) => ({
                                      ...prev,
                                      [v.id]: { ...(prev[v.id] || {}), fuelLpg: e.target.value }
                                    }))
                                  }
                                />
                                <span className="suffix">%</span>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <>
                            <label className="small-label">{t.fuel}</label>
                            <div className="input-with-suffix">
                              <input
                                className="mini-input with-suffix"
                                inputMode="numeric"
                                value={adminVehicleDrafts[v.id]?.fuel ?? ""}
                                onChange={(e) => handleFuelInput(v.id, e.target.value)}
                              />
                              <span className="suffix">%</span>
                            </div>
                          </>
                        )}
                        <label className="small-label">{t.fuelType}</label>
                        <div className="fuel-type-row">
                          <label className="check-item">
                            <input
                              type="checkbox"
                              checked={(adminVehicleDrafts[v.id]?.fuelTypes || []).includes("Benzin")}
                              onChange={(e) => handleFuelTypeChange(v.id, "Benzin", e.target.checked)}
                            />
                            <span>{t.gasoline}</span>
                          </label>
                          <label className="check-item">
                            <input
                              type="checkbox"
                              checked={(adminVehicleDrafts[v.id]?.fuelTypes || []).includes("LPG")}
                              onChange={(e) => handleFuelTypeChange(v.id, "LPG", e.target.checked)}
                            />
                            <span>{t.lpg}</span>
                          </label>
                          <label className="check-item">
                            <input
                              type="checkbox"
                              checked={(adminVehicleDrafts[v.id]?.fuelTypes || []).includes("Mazot")}
                              onChange={(e) => handleFuelTypeChange(v.id, "Mazot", e.target.checked)}
                            />
                            <span>{t.diesel}</span>
                          </label>
                        </div>
                        <label className="small-label">{t.vehicleInspection}</label>
                        <input
                          type="date"
                          className="mini-input"
                          value={adminVehicleDrafts[v.id]?.inspectionDate ?? ""}
                          onChange={(e) =>
                            setAdminVehicleDrafts((prev) => ({
                              ...prev,
                              [v.id]: { ...(prev[v.id] || {}), inspectionDate: e.target.value }
                            }))
                          }
                        />
                        <div className="row">
                          <button type="button" className="mini-btn" onClick={() => saveVehicle(v.id)}>
                            {t.saveVehicle}
                          </button>
                          <button type="button" className="mini-btn btn-danger" onClick={() => removeVehicle(v.id)}>
                            {t.deleteVehicle}
                          </button>
                        </div>
                        <small className="updated-line">
                          {t.lastUpdated}: {formatDateTime(v.updatedAt)}
                        </small>
                      </div>
                    </div>
                    );
                  })}
                </div>
                <form onSubmit={addVehicle}>
                  <h3>{t.addVehicle}</h3>
                  <input
                    placeholder={t.plate}
                    value={newVehicle.plate}
                    onChange={(e) => setNewVehicle((prev) => ({ ...prev, plate: e.target.value }))}
                  />
                  <label className="small-label">{t.vehicleImage}</label>
                  <div className="vehicle-image-actions">
                    <button type="button" className="mini-btn" onClick={() => pickVehicleImage({ type: "new" })}>
                      {t.vehicleImagePick}
                    </button>
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => setNewVehicle((prev) => ({ ...prev, imageUrl: "" }))}
                    >
                      {t.vehicleImageClear}
                    </button>
                  </div>
                  {newVehicle.imageUrl ? (
                    <img src={newVehicle.imageUrl} alt="" className="vehicle-thumb vehicle-thumb-inline" />
                  ) : null}
                  <label className="small-label">{t.vehicleImageOptionalUrl}</label>
                  <input
                    className="mini-input"
                    placeholder="https://..."
                    value={newVehicle.imageUrl.startsWith("data:") ? "" : newVehicle.imageUrl}
                    onChange={(e) => setNewVehicle((prev) => ({ ...prev, imageUrl: e.target.value }))}
                  />
                  <p className="muted vehicle-image-hint">{t.vehicleImageHint}</p>
                  <input
                    className="mini-input"
                    inputMode="numeric"
                    placeholder={t.km}
                    value={newVehicle.km}
                    onChange={(e) => setNewVehicle((prev) => ({ ...prev, km: e.target.value.replace(/[^\d]/g, "") }))}
                  />
                  {(newVehicle.fuelTypes || []).includes("Benzin") && (newVehicle.fuelTypes || []).includes("LPG") ? (
                    <div className="dual-fuel-inputs">
                      <div>
                        <label className="small-label">{t.gasoline} %</label>
                        <div className="input-with-suffix">
                          <input
                            className="mini-input with-suffix"
                            inputMode="numeric"
                            value={newVehicle.fuel}
                            onChange={(e) => handleNewFuelInput(e.target.value)}
                          />
                          <span className="suffix">%</span>
                        </div>
                      </div>
                      <div>
                        <label className="small-label">{t.lpg} %</label>
                        <div className="input-with-suffix">
                          <input
                            className="mini-input with-suffix"
                            inputMode="numeric"
                            value={newVehicle.fuelLpg}
                            onChange={(e) => setNewVehicle((prev) => ({ ...prev, fuelLpg: e.target.value.replace(/[^\d]/g, "").slice(0, 3) }))}
                          />
                          <span className="suffix">%</span>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="input-with-suffix">
                      <input
                        className="mini-input with-suffix"
                        inputMode="numeric"
                        placeholder={t.fuel}
                        value={newVehicle.fuel}
                        onChange={(e) => handleNewFuelInput(e.target.value)}
                      />
                      <span className="suffix">%</span>
                    </div>
                  )}
                  <div className="fuel-type-row">
                    <label className="check-item">
                      <input
                        type="checkbox"
                        checked={(newVehicle.fuelTypes || []).includes("Benzin")}
                        onChange={(e) => handleNewFuelTypeChange("Benzin", e.target.checked)}
                      />
                      <span>{t.gasoline}</span>
                    </label>
                    <label className="check-item">
                      <input
                        type="checkbox"
                        checked={(newVehicle.fuelTypes || []).includes("LPG")}
                        onChange={(e) => handleNewFuelTypeChange("LPG", e.target.checked)}
                      />
                      <span>{t.lpg}</span>
                    </label>
                    <label className="check-item">
                      <input
                        type="checkbox"
                        checked={(newVehicle.fuelTypes || []).includes("Mazot")}
                        onChange={(e) => handleNewFuelTypeChange("Mazot", e.target.checked)}
                      />
                      <span>{t.diesel}</span>
                    </label>
                  </div>
                  <label className="small-label">{t.vehicleInspection}</label>
                  <input
                    type="date"
                    className="mini-input"
                    value={newVehicle.inspectionDate || ""}
                    onChange={(e) => setNewVehicle((prev) => ({ ...prev, inspectionDate: e.target.value }))}
                  />
                  <button type="submit" disabled={vehicles.length >= 4}>
                    {vehicles.length >= 4 ? t.vehicleLimitReached : t.addVehicle}
                  </button>
                </form>
              </div>
            )}

            {adminTab === "quickapps" && (
              <div className="admin-form admin-quick-apps-editor">
                <input
                  ref={quickAppLogoFileInputRef}
                  type="file"
                  accept="image/*"
                  className="admin-meal-json-file"
                  aria-hidden
                  tabIndex={-1}
                  onChange={handleQuickAppLogoFileChange}
                />
                <h3 className="admin-subheading">{t.quickAppsAdminSection}</h3>
                <label className="small-label">{t.quickAppsTitleLabel}</label>
                <input
                  className="admin-quick-apps-panel-title-input"
                  value={quickAppsForm.title ?? ""}
                  maxLength={80}
                  placeholder={t.adminTabQuickApps}
                  onChange={(e) =>
                    setQuickAppsForm((p) => ({ ...p, title: e.target.value.slice(0, 80) }))
                  }
                />
                <p className="muted admin-quick-apps-title-count">
                  {(quickAppsForm.title ?? "").length}/80
                </p>
                <p className="muted">{t.quickAppsTitleHelp}</p>
                <p className="muted admin-quick-apps-title-preview">
                  {t.quickAppsTitlePreview}:{" "}
                  <strong>
                    {String(quickAppsForm.title ?? "").trim() || t.adminTabQuickApps}
                  </strong>
                </p>
                <p className="muted">{t.quickAppsOpenHint}</p>
                <label className="small-label">{t.quickAppsGridSizeLabel}</label>
                <div className="row admin-quick-apps-size-row">
                  <label className="admin-quick-apps-size-opt">
                    <input
                      type="radio"
                      name="quickAppsSlotCount"
                      checked={normalizeQuickAppsSlotCountClient(quickAppsForm.slotCount) === 6}
                      onChange={() => setQuickAppsSlotCount(6)}
                    />
                    {t.quickAppsGrid6}
                  </label>
                  <label className="admin-quick-apps-size-opt">
                    <input
                      type="radio"
                      name="quickAppsSlotCount"
                      checked={normalizeQuickAppsSlotCountClient(quickAppsForm.slotCount) === 9}
                      onChange={() => setQuickAppsSlotCount(9)}
                    />
                    {t.quickAppsGrid9}
                  </label>
                </div>
                <div
                  className={`admin-quick-apps-grid admin-quick-apps-grid--${normalizeQuickAppsSlotCountClient(quickAppsForm.slotCount)}`}
                >
                  {(quickAppsForm.slots || [])
                    .slice(0, normalizeQuickAppsSlotCountClient(quickAppsForm.slotCount))
                    .map((slot, index) => (
                      <div key={`qa-slot-${index}`} className="admin-quick-app-slot card">
                        <p className="admin-quick-app-slot-title">
                          {t.quickAppsSlotLabel} {index + 1}
                        </p>
                        <label className="small-label">{t.quickAppsUrlLabel}</label>
                        <input
                          value={slot.url ?? ""}
                          placeholder="https://"
                          onChange={(e) => updateQuickAppsSlot(index, { url: e.target.value })}
                        />
                        <label className="small-label">{t.firmName}</label>
                        <input
                          value={slot.label ?? ""}
                          maxLength={40}
                          onChange={(e) =>
                            updateQuickAppsSlot(index, { label: e.target.value.slice(0, 40) })
                          }
                        />
                        <label className="small-label">{t.quickAppsLogoLabel}</label>
                        <div className="row admin-quick-app-logo-row">
                          <button type="button" className="mini-btn" onClick={() => pickQuickAppLogo(index)}>
                            {t.quickAppsChooseLogo}
                          </button>
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => clearQuickAppsSlot(index)}
                          >
                            {t.quickAppsClearSlot}
                          </button>
                        </div>
                        {slot.logoUrl ? (
                          <img src={slot.logoUrl} alt="" className="quick-app-admin-preview" />
                        ) : null}
                      </div>
                    ))}
                </div>
                <button type="button" className="mini-btn" onClick={() => void saveQuickApps()}>
                  {t.quickAppsSave}
                </button>
              </div>
            )}

            {adminTab === "other" && (
              <div className="admin-general-wrap">
                <section className="admin-general-panel admin-meal-settings" aria-label={t.mealSectionHeading}>
                  <h3 className="admin-subheading">{t.mealSectionHeading}</h3>
                  {mealSectionEditing ? (
                    <div className="admin-meal-edit">
                      <label className="small-label">{t.mealJsonUploadLabel}</label>
                      <input
                        ref={mealJsonFileInputRef}
                        type="file"
                        accept=".json,application/json"
                        className="admin-meal-json-file"
                        aria-label={t.mealJsonChooseFile}
                        onChange={handleMealJsonFileChange}
                      />
                      {mealJsonUploadError ? <p className="admin-meal-json-error">{mealJsonUploadError}</p> : null}
                      {settingsForm.mealProgramJson?.trim() ? (
                        <p className="muted admin-meal-json-summary">
                          {formatMealJsonSummary(settingsForm.mealProgramJson, t)}
                        </p>
                      ) : (
                        <p className="muted">{t.mealJsonNoFile}</p>
                      )}
                      <button
                        type="button"
                        className="mini-btn"
                        disabled={!settingsForm.mealProgramJson?.trim()}
                        onClick={() => {
                          setMealJsonUploadError("");
                          setSettingsForm((p) => ({ ...p, mealProgramJson: "" }));
                        }}
                      >
                        {t.mealJsonClear}
                      </button>
                      <label className="small-label">{t.mealInfoLabel}</label>
                      <p className="muted admin-meal-fallback-hint">{t.mealInfoFallbackHelp}</p>
                      <textarea
                        rows={3}
                        placeholder={t.mealInfoLabel}
                        value={settingsForm.mealInfo ?? ""}
                        onChange={(e) =>
                          setSettingsForm((p) => ({
                            ...p,
                            mealInfo: e.target.value.slice(0, MEAL_INFO_MAX)
                          }))
                        }
                      />
                      <div className="row admin-meal-actions">
                        <button type="button" className="mini-btn" onClick={() => void saveMealSection()}>
                          {t.save}
                        </button>
                        <button type="button" className="mini-btn" onClick={cancelMealEdit}>
                          {t.cancel}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="admin-meal-view">
                      {settings.mealProgramJson?.trim() ? (
                        <p className="muted admin-meal-json-summary">
                          {formatMealJsonSummary(settings.mealProgramJson, t)}
                        </p>
                      ) : null}
                      {mealDisplayCells && mealDisplayCells.length > 0 ? (
                        <MealYemekGrid cells={mealDisplayCells} />
                      ) : (
                        <p className="admin-meal-readonly">
                          {getMealDisplayForToday(settings.mealProgramJson, settings.mealInfo) || "—"}
                        </p>
                      )}
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => {
                          setMealJsonUploadError("");
                          setSettingsForm((p) => ({
                            ...p,
                            mealInfo: settings.mealInfo ?? "",
                            mealProgramJson: settings.mealProgramJson ?? ""
                          }));
                          setMealSectionEditing(true);
                        }}
                      >
                        {t.edit}
                      </button>
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        </div>
      )}

      {popup &&
      (IS_ADMIN_APP ||
        !window.desktopApi?.showAnnouncementPopup ||
        popup.kind === "system") ? (
        <aside className={`popup popup-announce-${normalizePopupStyleClient(popup.popupStyle)}`}>
          <strong>{popup.title}</strong>
          <p>{popup.message}</p>
        </aside>
      ) : null}

      {showUiSettings && (
        <aside className="overlay">
          <div className="card settings-modal">
            <h3>{t.appSettings}</h3>
            <label className="small-label">{t.theme}</label>
            <select value={theme} onChange={(e) => setTheme(e.target.value)}>
              <option value="light">{t.light}</option>
              <option value="dark">{t.dark}</option>
            </select>
            <label className="small-label">{t.language}</label>
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              <option value="tr">{t.turkish}</option>
              <option value="en">{t.english}</option>
            </select>
            <button type="button" onClick={() => setShowUiSettings(false)}>
              {t.close}
            </button>
          </div>
        </aside>
      )}

      {showInfoModal && (
        <aside className="overlay">
          <div className="card settings-modal info-about-modal">
            <h3>{t.info}</h3>
            <p><strong>{appInfo.name}</strong></p>
            <p>{t.version}: {appInfo.version}</p>
            <p className="info-about-rights">{t.rightsReserved}</p>
            <button type="button" onClick={() => setShowInfoModal(false)}>
              {t.close}
            </button>
          </div>
        </aside>
      )}
    </main>
  );
}

export default App;
