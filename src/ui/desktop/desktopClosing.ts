import type { palette } from '../components/theme';

declare global {
  interface Window {
    desktopGame?: {
      requestQuit(): void;
      onClosing(callback: () => void): void;
    };
  }
}

export function setDesktopClosingTheme({ modalBackdrop, surface, border, text }: typeof palette) {
  const { style } = document.documentElement;
  const hex = (color: number) => `#${color.toString(16).padStart(6, '0')}`;
  const backdropChannels = [modalBackdrop >> 16, (modalBackdrop >> 8) & 255, modalBackdrop & 255];
  style.setProperty('--desktop-closing-backdrop', `rgb(${backdropChannels.join(' ')} / 65%)`);
  style.setProperty('--desktop-closing-surface', hex(surface));
  style.setProperty('--desktop-closing-border', hex(border));
  style.setProperty('--desktop-closing-text', text);
}

export function showDesktopClosing() {
  const game = document.getElementById('game');
  if (game) game.inert = true;

  const overlayDelay = 150;
  const slowSaveDelay = 2000;
  window.setTimeout(() => {
    const overlay = document.createElement('div');
    overlay.id = 'desktop-closing';
    const status = document.createElement('div');
    status.setAttribute('role', 'status');
    const spinner = document.createElement('span');
    spinner.className = 'desktop-closing-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    const message = document.createElement('span');
    message.textContent = 'Saving progress…';
    status.append(spinner, message);
    overlay.append(status);
    document.body.append(overlay);

    window.setTimeout(() => {
      message.textContent = 'Still saving. The game will close automatically.';
    }, slowSaveDelay - overlayDelay);
  }, overlayDelay);
}