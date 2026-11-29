import { initializeGameSave } from './persistence';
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

void initializeGameSave(showSaveWarning).then(() => import('./startGame'));
