import { initializeGameSave } from './persistence';
import { showDesktopClosing } from './ui/desktop/desktopClosing';
import './style.css';

function showSaveWarning(message?: string) {
  let warning = document.getElementById('desktop-save-warning');
  if (!message) {
    warning?.remove();
    return;
  }
  if (!warning) {
    warning = document.createElement('aside');
    warning.id = 'desktop-save-warning';
    warning.setAttribute('role', 'alert');
    document.body.append(warning);
  }
  warning.textContent = message;
}

if (window.desktopGame) {
  const startupSpinner = document.querySelector<SVGSVGElement>('#startup-loading .logo-spinner')!;
  const closingSpinner = startupSpinner.cloneNode(true) as SVGSVGElement;
  window.desktopGame.onClosing(() => showDesktopClosing(closingSpinner));
}
void initializeGameSave(showSaveWarning).then(async () => {
  const { startGame } = await import('./startGame');
  startGame();
});
