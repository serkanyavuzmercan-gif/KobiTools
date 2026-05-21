/**
 * Geliştirme portlarını (4000, 5173, 5175) dinleyen süreçleri sonlandırır.
 */
const { execSync } = require("child_process");

const PORTS = [4000, 5173, 5175];

function killPortWin(port) {
  try {
    const out = execSync(`netstat -ano | findstr :${port}`, { encoding: "utf8", windowsHide: true });
    const pids = new Set();
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes("LISTENING")) continue;
      const parts = line.trim().split(/\s+/);
      const pid = parts[parts.length - 1];
      if (/^\d+$/.test(pid)) pids.add(pid);
    }
    for (const pid of pids) {
      try {
        execSync(`taskkill /PID ${pid} /F /T`, { stdio: "ignore", windowsHide: true });
        console.log(`[kill-dev-ports] port ${port} -> PID ${pid}`);
      } catch {
        // zaten kapali
      }
    }
  } catch {
    // port bos
  }
}

for (const port of PORTS) {
  killPortWin(port);
}
