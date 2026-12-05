// The screen glow for `npm run dev`, which has no desktop app to draw it while an agent in Execute uses the computer.
// The dev server starts it with this checkout's Electron while computer use is on (syncOverlayHost in
// src/server/execute/computer.ts):
//   electron scripts/computer-overlay.mjs <active folder> <server's pid>
// and it ends with the server. The desktop app draws the same glow in its main process (desktop/main.mjs).
import path from "node:path";
import { app, BrowserWindow, screen } from "electron";
import { createComputerOverlay } from "../desktop/computer-overlay.mjs";

const [activeDir, parent] = process.argv.slice(-2);

// Its own Electron profile next to the driver, not a folder named after Electron in the user's AppData.
app.setPath("userData", path.join(path.dirname(activeDir), "overlay-electron"));
// No windows between glows is normal here.
app.on("window-all-closed", () => {});

app.whenReady().then(() => {
  app.dock?.hide();
  createComputerOverlay({
    BrowserWindow, screen, activeDir,
    text: (name) => (name ? `${name} is using this computer` : "An agent is using this computer"),
  });
  setInterval(() => {
    try {
      process.kill(Number(parent), 0);
    } catch {
      app.quit();
    }
  }, 2_000);
});
