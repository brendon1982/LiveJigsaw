declare global {
  interface Window {
    desktopGame?: {
      requestQuit(): void;
      onClosing(callback: () => void): void;
    };
  }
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