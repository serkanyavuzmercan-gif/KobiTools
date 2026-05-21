import fs from "fs";
import path from "path";
import { getKobisaveDir } from "./persist.js";

const UPDATE_SUBDIR = "updates";
const UPDATE_EXE_NAME = "KobiTools-User-Setup.exe";
const UPDATE_META_NAME = "user-update-meta.json";

export function getUserUpdateDir() {
  return path.join(getKobisaveDir(), UPDATE_SUBDIR);
}

export function getUserUpdateExePath() {
  return path.join(getUserUpdateDir(), UPDATE_EXE_NAME);
}

function parseVersionFromName(name) {
  const m = /(\d+\.\d+\.\d+)/.exec(String(name || ""));
  return m ? m[1] : "";
}

export function readUserUpdateMeta() {
  const dir = getUserUpdateDir();
  const exePath = getUserUpdateExePath();
  const metaPath = path.join(dir, UPDATE_META_NAME);
  if (!fs.existsSync(exePath)) {
    return { available: false, version: "", fileName: UPDATE_EXE_NAME, size: 0, stagedAt: null };
  }
  let version = "";
  let stagedAt = null;
  if (fs.existsSync(metaPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      version = String(raw?.version ?? "").trim();
      stagedAt = raw?.stagedAt ?? null;
    } catch {
      // ignored
    }
  }
  if (!version) version = parseVersionFromName(UPDATE_EXE_NAME) || parseVersionFromName(exePath);
  const st = fs.statSync(exePath);
  return {
    available: true,
    version,
    fileName: UPDATE_EXE_NAME,
    size: st.size,
    stagedAt
  };
}

export function writeUserUpdateMeta(version) {
  const dir = getUserUpdateDir();
  fs.mkdirSync(dir, { recursive: true });
  const metaPath = path.join(dir, UPDATE_META_NAME);
  fs.writeFileSync(
    metaPath,
    `${JSON.stringify(
      {
        version: String(version || "").trim(),
        stagedAt: new Date().toISOString()
      },
      null,
      2
    )}\n`,
    "utf8"
  );
}

export function stageUserUpdateFromFile(sourcePath, versionHint) {
  const src = String(sourcePath || "").trim();
  if (!src || !fs.existsSync(src)) {
    return { ok: false, error: "Kaynak dosya bulunamadi" };
  }
  const dir = getUserUpdateDir();
  fs.mkdirSync(dir, { recursive: true });
  const dest = getUserUpdateExePath();
  fs.copyFileSync(src, dest);
  const version =
    String(versionHint || "").trim() ||
    parseVersionFromName(path.basename(src)) ||
    parseVersionFromName(dest);
  writeUserUpdateMeta(version);
  return { ok: true, meta: readUserUpdateMeta() };
}
