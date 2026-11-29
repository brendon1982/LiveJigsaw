import type { SaveData, SaveStorage } from './GameSave';
import { decodeSave, emptySave, encodeSave, parseSaveJson } from './saveDocument';

interface DesktopSaveBridge {
  read(): Promise<{ status: 'missing' | 'error' } | { status: 'ok'; json: string }>;
  write(json: string): Promise<void>;
}

declare global {
  interface Window {
    desktopSave?: DesktopSaveBridge;
  }
}

export type ReportSaveWarning = (message?: string) => void;

export class DesktopSaveStorage implements SaveStorage {
  private latestWrite?: Promise<void>;

  private constructor(
    private readonly initialSave: SaveData,
    private readonly reportWarning: ReportSaveWarning,
    private readonly bridge?: DesktopSaveBridge,
  ) {}

  static async open(bridge: DesktopSaveBridge | undefined, reportWarning: ReportSaveWarning) {
    try {
      const result = await bridge?.read();
      if (result?.status === 'missing') return new DesktopSaveStorage(emptySave, reportWarning, bridge);
      if (result?.status === 'ok') {
        const decoded = decodeSave(parseSaveJson(result.json), { requireSections: true });
        if (decoded) {
          const storage = new DesktopSaveStorage(decoded.data, reportWarning, bridge);
          if (decoded.migrated) await storage.write(JSON.stringify(decoded.migrated));
          return storage;
        }
      }
    } catch {
      // Preserve the file when the bridge cannot read or decode it.
    }
    reportWarning('The desktop save could not be loaded. Progress will not be saved in this session.');
    return new DesktopSaveStorage(emptySave, reportWarning);
  }

  load(): SaveData {
    return this.initialSave;
  }

  save(data: SaveData) {
    if (this.bridge) void this.write(encodeSave(data));
  }

  private async write(json: string) {
    if (!this.bridge) return;
    const pending = this.bridge.write(json);
    this.latestWrite = pending;
    try {
      await pending;
      if (this.latestWrite === pending) this.reportWarning();
    } catch {
      if (this.latestWrite === pending) {
        this.reportWarning('Your latest progress could not be saved. Check that the Saves folder is writable and has free space.');
      }
    }
  }
}