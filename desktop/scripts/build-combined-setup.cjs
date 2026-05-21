/**
 * KobiTools birlesik kurulum: payload derle, UTF-8 BOM ile NSIS, setup EXE.
 * Cikti: D:\kobitools-build\KobiTools-Setup-<version>.exe
 */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");
const MERCAN = path.resolve(REPO, "..");
const BUILD_ROOT = process.env.KOBITOOLS_BUILD || "D:\\kobitools-build";
const NSI_SRC = path.join(REPO, "build", "combined-installer.nsi");
const NSI_DST = path.join(BUILD_ROOT, "build", "combined-installer.nsi");

function log(msg) {
  console.log(`[build] ${msg}`);
}

function run(cmd, cwd, opts = {}) {
  log(`${cwd}> ${cmd}`);
  try {
    execSync(cmd, { cwd, stdio: "inherit", shell: true, env: process.env, ...opts });
  } catch (e) {
    if (opts.allowRobocopy && process.platform === "win32" && e.status != null && e.status >= 0 && e.status <= 7) {
      return;
    }
    throw e;
  }
}

function writeUtf8Bom(filePath, content) {
  const body = content.replace(/^\uFEFF/, "");
  fs.writeFileSync(filePath, `\uFEFF${body}`, "utf8");
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) throw new Error(`Kaynak yok: ${src}`);
  fs.mkdirSync(dest, { recursive: true });
  run(`robocopy "${src}" "${dest}" /MIR /NFL /NDL /NJH /NJS /nc /ns /np`, REPO, { allowRobocopy: true });
}

function findMakensis() {
  const candidates = [
    process.env.MAKENSIS,
    "makensis",
    "C:\\Program Files (x86)\\NSIS\\makensis.exe",
    "C:\\Program Files\\NSIS\\makensis.exe"
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (c.includes("\\") || c.includes("/")) {
        if (fs.existsSync(c)) return c;
      } else {
        execSync(`where ${c}`, { stdio: "ignore", shell: true });
        return c;
      }
    } catch {
      // devam
    }
  }
  throw new Error("makensis bulunamadi. NSIS kurun veya MAKENSIS ortam degiskenini ayarlayin.");
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  const version = pkg.version || "1.0.0";
  log(`Surum: ${version}`);

  fs.mkdirSync(path.join(BUILD_ROOT, "build"), { recursive: true });
  fs.mkdirSync(path.join(BUILD_ROOT, "updates"), { recursive: true });

  const iconSrc = path.join(REPO, "build", "icon.ico");
  const iconDst = path.join(BUILD_ROOT, "build", "icon.ico");
  if (fs.existsSync(iconSrc)) fs.copyFileSync(iconSrc, iconDst);

  log("Sunucu bundle...");
  run("npm run build:bundle", path.join(MERCAN, "server"));

  log("Desktop User payload...");
  run("npm run dist:dir:user", REPO);

  log("Desktop Admin payload...");
  run("npm run dist:dir:admin", REPO);

  log("Win7 User payload...");
  run("npm run dist:dir", path.join(MERCAN, "desktop-win7-user"));

  log("Win7 Admin payload...");
  run("npm run dist:dir", path.join(MERCAN, "desktop-win7-admin"));

  log("Payload kopyalama...");
  copyDir(path.join(REPO, "dist", "user", "win-unpacked"), path.join(BUILD_ROOT, "payload-user"));
  copyDir(path.join(REPO, "dist", "admin", "win-unpacked"), path.join(BUILD_ROOT, "payload-admin"));
  copyDir(path.join(MERCAN, "desktop-win7-user", "dist", "win-unpacked"), path.join(BUILD_ROOT, "payload-w7user"));
  copyDir(path.join(MERCAN, "desktop-win7-admin", "dist", "win-unpacked"), path.join(BUILD_ROOT, "payload-w7admin"));

  let nsi = fs.readFileSync(NSI_SRC, "utf8");
  nsi = nsi.replace(/!define APP_VERSION "[^"]+"/, `!define APP_VERSION "${version}"`);
  writeUtf8Bom(NSI_DST, nsi);
  log(`NSI (UTF-8 BOM): ${NSI_DST}`);

  const makensis = findMakensis();
  log(`NSIS derleniyor: ${makensis}`);
  run(`"${makensis}" /INPUTCHARSET UTF8 "${NSI_DST}"`, BUILD_ROOT);

  const outExe = path.join(BUILD_ROOT, `KobiTools-Setup-${version}.exe`);
  if (!fs.existsSync(outExe)) {
    throw new Error(`Setup olusmadi: ${outExe}`);
  }
  log(`Tamam: ${outExe}`);

  log("User guncelleme paketi (NSIS user setup)...");
  try {
    run("npm run dist:setup:user", REPO);
    const userSetup = path.join(REPO, "dist", "setup-user", `KobiTools-User Setup ${version}.exe`);
    const updatesDir = path.join(BUILD_ROOT, "updates");
    if (fs.existsSync(userSetup)) {
      fs.copyFileSync(userSetup, path.join(updatesDir, "KobiTools-User-Setup.exe"));
      fs.writeFileSync(
        path.join(updatesDir, "user-update-meta.json"),
        `${JSON.stringify({ version, available: true, updatedAt: new Date().toISOString() }, null, 2)}\n`,
        "utf8"
      );
      log(`Guncelleme paketi: ${path.join(updatesDir, "KobiTools-User-Setup.exe")}`);
    }
  } catch (e) {
    console.warn("[build] User setup paketi atlandi:", e.message || e);
  }
}

main();
