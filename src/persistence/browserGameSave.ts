import type { SaveData, SaveStorage } from './GameSave';
import { decodeSave, emptySave, encodeSave, parseSaveJson } from './saveDocument';

const storageKey = 'live-jigsaw.save';
const themeKey = 'live-jigsaw.theme';
const filterKey = 'live-jigsaw.puzzle-filter';

export class BrowserSaveStorage implements SaveStorage {
  private preserveStoredSave = false;

  load(): SaveData {
    try {
      const storage = window.localStorage;
      const stored = storage.getItem(storageKey);
      const original = stored === null ? readLegacySettings(storage) : parseSaveJson(stored);
      const decoded = decodeSave(original);
      if (!decoded) {
        this.preserveStoredSave = stored !== null;
        return emptySave;
      }

      if (decoded.migrated && this.writeDocument(JSON.stringify(decoded.migrated)) && stored === null) {
        this.removeLegacySettings(storage);
      }
      return decoded.data;
    } catch {
      this.preserveStoredSave = true;
      return emptySave;
    }
  }

  save(data: SaveData) {
    this.writeDocument(encodeSave(data));
  }

  private removeLegacySettings(storage: Storage) {
    try {
      storage.removeItem(themeKey);
      storage.removeItem(filterKey);
    } catch {
      // The migrated settings are already in the current save.
    }
  }

  private writeDocument(json: string): boolean {
    if (this.preserveStoredSave) return false;
    try {
      window.localStorage.setItem(storageKey, json);
      return true;
    } catch {
      return false;
    }
  }
}

function readLegacySettings(storage: Storage) {
  const theme = storage.getItem(themeKey) ?? undefined;
  const filter = storage.getItem(filterKey) ?? undefined;
  if (theme !== undefined || filter !== undefined) return { version: 0, theme, filter };
}
