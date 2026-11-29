import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const source = new URL('../public/jigsaws-4-my-wife-icon.svg', import.meta.url);
const windowsIcon = new URL('../desktop/jigsaws-4-my-wife.ico', import.meta.url);
const artwork = new URL('../branding/', import.meta.url);
const windowsSizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];

function encodeWindowsIcon(frames) {
  // ICO stores a directory followed by each PNG at the corresponding offset.
  const directory = Buffer.alloc(6 + 16 * frames.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.length, 4);

  let offset = directory.length;
  for (const [index, { size, png }] of frames.entries()) {
    const entry = 6 + 16 * index;
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  }
  return Buffer.concat([directory, ...frames.map(({ png }) => png)]);
}

const svg = await readFile(source, 'utf8');
const browser = await chromium.launch({ channel: process.env.JIGSAWS_4_MY_WIFE_BROWSER || 'chrome' });
try {
  const page = await browser.newPage();
  await page.setContent(`<style>body { margin: 0; } svg { display: block; width: 100vw; height: 100vh; }</style>${svg}`);

  async function renderIcon(size) {
    await page.setViewportSize({ width: size, height: size });
    return page.screenshot({ omitBackground: true });
  }

  const frames = [];
  for (const size of windowsSizes) frames.push({ size, png: await renderIcon(size) });
  const largeIcon = await renderIcon(1024);
  await mkdir(artwork, { recursive: true });
  await writeFile(new URL('jigsaws-4-my-wife-icon-1024.png', artwork), largeIcon);
  await writeFile(windowsIcon, encodeWindowsIcon(frames));
} finally {
  await browser.close();
}