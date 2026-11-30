import Phaser from 'phaser';
import { gameSave } from '../../persistence';
import { piecePlacementEffects, trayPositions, type TrayPosition } from '../../persistence/GameSave';
import { makeButton, makeButtonLabel, makeOptionTile, type UIScene } from '../components/button';
import { activePuzzleFilter, puzzleFilters, selectPuzzleFilter } from './puzzleFilter';
import { pickerControlDepth, showPickerDialog } from '../dialogs/puzzleOptions';
import { makeScrollableDialogBody, wrapDialogText } from '../dialogs/scrollableDialogBody';
import { activeTheme, metadataTextStyle, selectTheme, styleWithTheme, themes } from '../components/theme';
import { openMusicPlayer } from '../music/MusicPlayerScene';

type SettingsCallbacks = {
  onClose?: () => void;
  onTrayPositionChange?: (position: TrayPosition) => void;
  onAllowLoosePiecesOnBoardChange?: (allow: boolean) => void;
};

export function openSettings(owner: UIScene, callbacks: SettingsCallbacks = {}) {
  owner.input.enabled = false;
  owner.scene.launch(SettingsScene.key, { owner, ...callbacks });
  owner.scene.bringToTop(SettingsScene.key);
}

export class SettingsScene extends Phaser.Scene {
  static readonly key = 'Settings';
  declare rexUI: UIScene['rexUI'];

  constructor() {
    super(SettingsScene.key);
  }

  create({ owner, ...callbacks }: { owner: UIScene } & SettingsCallbacks) {
    let openPlayerOnShutdown = false;
    const close = () => this.scene.stop();
    owner.events.once(Phaser.Scenes.Events.SHUTDOWN, close);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.sys.settings.data = {};
      owner.events.off(Phaser.Scenes.Events.SHUTDOWN, close);
      if (openPlayerOnShutdown && openMusicPlayer(owner, callbacks.onClose)) return;
      owner.input.enabled = true;
      if (owner.sys.isActive()) callbacks.onClose?.();
    });

    this.showMenu(() => this.showGameSettings(callbacks, close), () => {
      openPlayerOnShutdown = true;
      close();
    }, close);
  }

  private showMenu(openGameSettings: () => void, openPlayer: () => void, close: () => void) {
    let next = close;
    const content = this.rexUI.add.sizer({ orientation: 'y', space: { item: 8 } });
    const addAction = (label: string, action: () => void) => {
      const button = makeButton(this, 0, 0, label, (pointer) => {
        if (pointer.wasCanceled || !scroll.containsTap(pointer)) return;
        next = action;
        dialog.modalClose();
      }, 0, 10).setDepth(pickerControlDepth, true);
      content.add(button, { expand: true });
    };
    addAction('Game settings', openGameSettings);
    addAction('Music player', openPlayer);
    addAction('Return to game', close);
    const desktopGame = window.desktopGame;
    if (desktopGame) addAction('Exit game', () => desktopGame.requestQuit());
    const scroll = makeScrollableDialogBody(this, content, pickerControlDepth, false);
    const dialog = showPickerDialog(this, 'Menu', scroll.body, [], () => next(), {
      responsive: scroll.responsiveLayout(240),
    });
  }

  private showGameSettings({ onTrayPositionChange, onAllowLoosePiecesOnBoardChange }: SettingsCallbacks, close: () => void) {
    const headingStyle = { fontFamily: 'system-ui', fontSize: '17px', fontStyle: 'bold' };
    const themeHeading = this.add.text(0, 0, 'Color theme', headingStyle);
    const filterHeading = this.add.text(0, 0, 'Puzzle filter', headingStyle);
    const trayHeading = this.add.text(0, 0, 'Puzzle tray', headingStyle);
    const loosePiecesHeading = this.add.text(0, 0, 'Allow loose pieces on board', headingStyle);
    const placementEffectHeading = this.add.text(0, 0, 'Piece placement effect', headingStyle);
    const soundsHeading = this.add.text(0, 0, 'Game sounds', headingStyle);
    const selectionUpdates: (() => void)[] = [];
    const refreshSelections = () => { for (const update of selectionUpdates) update(); };
    const choice = (label: string, width: number, select: () => void, selected: () => boolean) => {
      const tile = makeOptionTile(this, {
        label, width, height: 54, depth: pickerControlDepth, dragThreshold: 10,
        onClick: (pointer) => {
          if (!scroll.containsTap(pointer)) return;
          select();
          refreshSelections();
        },
      });
      const update = () => tile.setSelected(selected());
      selectionUpdates.push(update);
      update();
      return tile.button;
    };
    const wrappingChoices = () => this.rexUI.add.fixWidthSizer({ space: { item: 8, line: 8 } });
    const themeChoices = wrappingChoices();
    const themeNames = Object.keys(themes) as (keyof typeof themes)[];
    for (const theme of themeNames) {
      themeChoices.add(choice(theme, 70, () => selectTheme(theme), () => activeTheme === theme));
    }
    const filterChoice = (filter: keyof typeof puzzleFilters, width: number) =>
      choice(puzzleFilters[filter], width, () => selectPuzzleFilter(filter), () => activePuzzleFilter === filter);
    const clearFilter = makeButtonLabel(this, 'Clear filter', 122, 54, false, 10).setDepth(pickerControlDepth);
    this.rexUI.add.click(clearFilter, { threshold: 10 }).on('click', (_button: unknown, _object: unknown, pointer: Phaser.Input.Pointer) => {
      if (pointer.wasCanceled || !scroll.containsTap(pointer)) return;
      selectPuzzleFilter(undefined);
      refreshSelections();
    });
    clearFilter.input!.cursor = 'pointer';
    const filterChoices = wrappingChoices().add(filterChoice('grayscale', 168)).add(filterChoice('sepia', 122))
      .add(filterChoice('faded', 168)).add(clearFilter);
    const trayChoices = wrappingChoices();
    for (const position of trayPositions) {
      trayChoices.add(choice(position, 94, () => {
        gameSave.updateSettings({ trayPosition: position });
        onTrayPositionChange?.(position);
      }, () => (gameSave.settings.trayPosition ?? 'Auto') === position));
    }
    const loosePiecesChoices = wrappingChoices();
    for (const allow of [true, false]) {
      loosePiecesChoices.add(choice(allow ? 'Yes' : 'No', 145, () => {
        gameSave.updateSettings({ allowLoosePiecesOnBoard: allow });
        onAllowLoosePiecesOnBoardChange?.(allow);
      }, () => gameSave.settings.allowLoosePiecesOnBoard === allow));
    }
    const placementEffectChoices = wrappingChoices();
    for (const effect of piecePlacementEffects) {
      placementEffectChoices.add(choice(effect, 145, () => gameSave.updateSettings({ piecePlacementEffect: effect }),
        () => gameSave.settings.piecePlacementEffect === effect));
    }
    const soundChoices = wrappingChoices();
    for (const enabled of [true, false]) {
      soundChoices.add(choice(enabled ? 'On' : 'Off', 94, () => {
        gameSave.updateSettings({ gameSounds: { ...gameSave.settings.gameSounds, enabled } });
      }, () => gameSave.settings.gameSounds.enabled === enabled));
    }
    const soundControls = this.rexUI.add.sizer({ orientation: 'y', space: { item: 6 } })
      .add(soundChoices, { expand: true })
      .add(this.makeGameSoundVolume((pointer) => scroll.containsTap(pointer)), { expand: true });
    const content = this.rexUI.add.sizer({ orientation: 'y', space: { item: 8 } });
    const sections = [
      [themeHeading, themeChoices], [filterHeading, filterChoices],
      [trayHeading, trayChoices], [loosePiecesHeading, loosePiecesChoices],
      [placementEffectHeading, placementEffectChoices], [soundsHeading, soundControls],
    ] as const;
    for (const [heading, choices] of sections) {
      heading.setDepth(pickerControlDepth);
      styleWithTheme(heading, (colors) => heading.setColor(colors.mutedText));
      content.add(heading, { align: 'left' })
        .add(choices, { align: 'left', padding: { bottom: heading === soundsHeading ? 0 : 6 } });
    }
    const scroll = makeScrollableDialogBody(this, content, pickerControlDepth);
    showPickerDialog(this, 'Game settings', scroll.body, [makeButtonLabel(this, 'Done', 96, 54, true)], close, {
      responsive: scroll.responsiveLayout(314, (width) => {
        for (const [heading, choices] of sections) {
          wrapDialogText(heading, width);
          choices.setMinWidth(width);
        }
      }),
    });
  }

  private makeGameSoundVolume(canStart: (pointer: Phaser.Input.Pointer) => boolean) {
    const thumbSize = 26;
    const initialVolume = gameSave.settings.gameSounds.volume;
    const label = this.add.text(0, 0, '', metadataTextStyle).setDepth(pickerControlDepth);
    const showVolume = (volume: number) => label.setText(`Volume: ${Math.round(volume * 100)}%`);
    const track = this.rexUI.add.roundRectangle(0, 0, 1, 1, 6).setDepth(pickerControlDepth);
    const thumb = this.rexUI.add.roundRectangle(0, 0, thumbSize, thumbSize, thumbSize / 2).setDepth(pickerControlDepth);
    const slider = this.rexUI.add.slider({
      orientation: 'x', height: 44, space: { top: 16, bottom: 16 }, track, thumb,
      input: 'none', value: initialVolume, valuechangeCallback: showVolume,
    }).setName('Game sounds volume').setDepth(pickerControlDepth);
    showVolume(initialVolume);
    styleWithTheme(slider, (colors) => {
      label.setColor(colors.mutedText);
      track.setFillStyle(colors.scrollbarTrack);
      thumb.setFillStyle(colors.primaryButton);
    });

    const moveThumb = (pointer: Phaser.Input.Pointer) => {
      const { x } = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
      const { left, width } = slider.getBounds();
      const volume = (x - left - thumbSize / 2) / Math.max(1, width - thumbSize);
      slider.setValue(Math.round(volume * 100) / 100);
    };
    let activePointer: Phaser.Input.Pointer | undefined;
    slider.setInteractive({ draggable: true, cursor: 'ew-resize' })
      .on('pointerdown', (pointer: Phaser.Input.Pointer, _x: number, _y: number, event: Phaser.Types.Input.EventData) => {
        if (activePointer || (!pointer.wasTouch && pointer.button !== 0) || !canStart(pointer)) return;
        event.stopPropagation();
        activePointer = pointer;
        moveThumb(pointer);
      })
      .on('drag', (pointer: Phaser.Input.Pointer) => {
        if (pointer === activePointer) moveThumb(pointer);
      })
      .on('dragend', (pointer: Phaser.Input.Pointer) => {
        if (pointer !== activePointer) return;
        activePointer = undefined;
        const gameSounds = gameSave.settings.gameSounds;
        if (pointer.wasCanceled) slider.setValue(gameSounds.volume);
        else if (slider.value !== gameSounds.volume) {
          gameSave.updateSettings({ gameSounds: { ...gameSounds, volume: slider.value } });
        }
      });
    return this.rexUI.add.sizer({ orientation: 'y' }).add(label, { align: 'left' }).add(slider, { expand: true });
  }
}
