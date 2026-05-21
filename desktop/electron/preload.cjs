const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopApi", {
  toggleAlwaysOnTop: () => ipcRenderer.invoke("toggle-always-on-top"),
  hideWindow: () => ipcRenderer.invoke("hide-window"),
  showMainWindow: () => ipcRenderer.invoke("show-main-window"),
  quitApp: () => ipcRenderer.invoke("quit-app"),
  getAppInfo: () => ipcRenderer.invoke("get-app-info"),
  /** Admin ust cubuk: tray ile ayni logo (PNG data URL) */
  getTrayLogoDataUrl: () => ipcRenderer.invoke("get-tray-logo-data-url"),
  /** Admin araç: bilgisayardan resim, küçültülmüş JPEG data URL */
  pickVehicleImage: () => ipcRenderer.invoke("pick-vehicle-image"),
  /** Anlik bildirim: gorev cubugunda yok, sag alt, gizli ana pencerede bile */
  showAnnouncementPopup: (payload) => ipcRenderer.invoke("show-announcement-popup", payload),
  /** Windows/macOS bilgisayar adi (bagli kullanicilar listesi icin) */
  getClientMachineInfo: () => {
    try {
      const os = require("os");
      return { hostname: String(os.hostname() || "").trim().slice(0, 120) };
    } catch {
      return { hostname: "" };
    }
  },
  /** KobiTools-User.exe: popup/ses ana surecte (pencere gizliyken de) */
  getNotificationMode: () => ipcRenderer.invoke("get-notification-mode"),
  setPopupTheme: (theme) => ipcRenderer.send("user-popup-theme", theme),
  setPreviewTheme: (theme) => ipcRenderer.send("admin-set-preview-theme", theme),
  onThemeUpdate: (callback) => {
    const handler = (_e, theme) => callback(theme);
    ipcRenderer.on("preview-theme-update", handler);
    return () => ipcRenderer.removeListener("preview-theme-update", handler);
  },
  getRuntimeConfig: () => ipcRenderer.invoke("get-runtime-config"),
  /** Paketlenmis User: kobi-config (AppData) yazar */
  saveKobiConfig: (payload) => ipcRenderer.invoke("save-kobi-config", payload),
  onLanDiscovery: (callback) => {
    const handler = (_e, payload) => callback(payload);
    ipcRenderer.on("kobi-lan-discovery", handler);
    return () => ipcRenderer.removeListener("kobi-lan-discovery", handler);
  },
  onKobiConfigUpdated: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("kobi-config-updated", handler);
    return () => ipcRenderer.removeListener("kobi-config-updated", handler);
  },
  onOpenSettings: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("open-settings", handler);
    return () => ipcRenderer.removeListener("open-settings", handler);
  },
  onOpenInfo: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("open-info", handler);
    return () => ipcRenderer.removeListener("open-info", handler);
  },
  onAlreadyRunning: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("already-running", handler);
    return () => ipcRenderer.removeListener("already-running", handler);
  },
  takeScreenshot: () => ipcRenderer.invoke("take-screenshot"),
  saveScreenshotToDesktop: (dataUrl) => ipcRenderer.invoke("save-screenshot-to-desktop", dataUrl),
  /** Admin: kullanici kurulum EXE yukle (kobisave/updates) */
  stageUserUpdateInstaller: () => ipcRenderer.invoke("stage-user-update-installer"),
  /** Kullanici: uzaktan gelen guncellemeyi indirip sessiz kur */
  applyRemoteUserUpdate: (payload) => ipcRenderer.invoke("apply-remote-user-update", payload),
  /** Kullanici: bu bilgisayara ozel hatirlatmalar (ana surec + yerel dosya) */
  getUserReminders: () => ipcRenderer.invoke("get-user-reminders"),
  saveUserReminders: (list) => ipcRenderer.invoke("save-user-reminders", list),
  onUserRemindersUpdated: (callback) => {
    const handler = (_e, list) => callback(list);
    ipcRenderer.on("user-reminders-updated", handler);
    return () => ipcRenderer.removeListener("user-reminders-updated", handler);
  }
});
