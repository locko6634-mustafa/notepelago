// assets/icon.svg → assets/icon.png (512 px). Run after changing the icon: npx electron tools/render-icon.mjs
import { app, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const assets = path.resolve(import.meta.dirname, '..', 'assets');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 512, height: 512, useContentSize: true, frame: false, transparent: true, show: false, webPreferences: { offscreen: true } });
  const svg = fs.readFileSync(path.join(assets, 'icon.svg'), 'utf8');
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<body style="margin:0">${svg}`)}`);
  await new Promise((r) => setTimeout(r, 500));
  const image = await win.webContents.capturePage();
  fs.writeFileSync(path.join(assets, 'icon.png'), image.toPNG());
  app.quit();
});
