import { BrowserSaveStorage } from './browserGameSave';
import { DesktopSaveStorage, type ReportSaveWarning } from './desktopGameSave';
import { GameSave } from './GameSave';

export let gameSave: GameSave;

export async function initializeGameSave(reportWarning: ReportSaveWarning) {
  const storage = window.desktopSave || window.location.protocol === 'app:'
    ? await DesktopSaveStorage.open(window.desktopSave, reportWarning)
    : new BrowserSaveStorage();
  gameSave = new GameSave(storage);
}
