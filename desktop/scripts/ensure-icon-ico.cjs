"use strict";
/** build/icon.png → build/icon.ico (NSIS / eski electron-builder için) */
const fs = require("fs/promises");
const path = require("path");
const { pathToFileURL } = require("url");

(async () => {
  const root = path.join(__dirname, "..");
  const pngToIcoEntry = path.join(root, "node_modules", "png-to-ico", "index.js");
  const pngToIco = (await import(pathToFileURL(pngToIcoEntry).href)).default;
  const pngPath = path.join(root, "build", "icon.png");
  const icoPath = path.join(root, "build", "icon.ico");
  const buf = await pngToIco(pngPath);
  await fs.writeFile(icoPath, buf);
  console.log("OK:", icoPath);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
