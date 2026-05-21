"use strict";
/**
 * signAndEditExecutable=false kullanıldığında electron-builder EXE ikonunu yazmaz (Electron logosu kalır).
 * png-to-ico + rcedit ile build/icon.png → geçici .ico → EXE (rcedit yalnız .ico kabul eder).
 */
const fs = require("fs/promises");
const fsSync = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== "win32") return;
  const root = path.join(__dirname, "..");
  const rceditEntry = path.join(root, "node_modules", "rcedit", "lib", "index.js");
  const pngToIcoEntry = path.join(root, "node_modules", "png-to-ico", "index.js");
  const { rcedit } = await import(pathToFileURL(rceditEntry).href);
  const pngToIco = (await import(pathToFileURL(pngToIcoEntry).href)).default;

  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  /** Win7 projelerinde build/icon.png eksik olabiliyor; tek kaynak desktop/build/icon.png */
  const iconFromDesktop = path.join(root, "build", "icon.png");
  const iconFromProject = path.join(context.packager.projectDir, "build", "icon.png");
  const iconPng = fsSync.existsSync(iconFromProject) ? iconFromProject : iconFromDesktop;
  const icoBuf = await pngToIco(iconPng);
  const tmpIco = path.join(os.tmpdir(), `kobi-exe-icon-${Date.now()}.ico`);
  await fs.writeFile(tmpIco, icoBuf);
  try {
    await rcedit(exe, { icon: tmpIco });
  } finally {
    await fs.unlink(tmpIco).catch(() => {});
  }
};
