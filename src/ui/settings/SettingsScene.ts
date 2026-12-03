import Phaser from 'phaser';
import { gameSave } from '../../persistence';
import { frameRateLimits, piecePlacementEffects, trayPositions, type TrayPosition } from '../../persistence/GameSave';
import { makeButton, makeButtonLabel, makeOptionTile, type UIScene } from '../components/button';
import { activePuzzleFilter, puzzleFilters, selectPuzzleFilter } from './puzzleFilter';
import { makeDialogSubheading } from '../dialogs/dialogSubheading';
import { pickerControlDepth, showPickerDialog } from '../dialogs/puzzleOptions';
import { makeScrollableDialogBody, wrapDialogText } from '../dialogs/scrollableDialogBody';
import { activeTheme, metadataTextStyle, selectTheme, styleWithTheme, themes } from '../components/theme';
import { openMusicPlayer } from '../music/MusicPlayerScene';
import { makePlacementEffectPreview } from './placementEffectPreview';

type SettingsCallbacks = {
  onClose?: () => void;
  onTrayPositionChange?: (position: TrayPosition) => void;
  onAllowLoosePiecesOnBoardChange?: (allow: boolean) => void;
};

type SettingsAction = readonly [label: string, run: () => void];
type SettingsSizer = ReturnType<UIScene['rexUI']['add']['sizer' | 'fixWidthSizer']>;
type SettingsSection = readonly [heading: string, controls: SettingsSizer];
type SettingsControls = {
  wrappingChoices: () => ReturnType<UIScene['rexUI']['add']['fixWidthSizer']>;
  choice: (label: string, width: number, select: () => void, selected: () => boolean) => ReturnType<typeof makeOptionTile>['button'];
  containsTap: (pointer: Phaser.Input.Pointer) => boolean;
  refreshSelections: () => void;
  scrollToBottom: () => void;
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

    const openPlayer = () => {
      openPlayerOnShutdown = true;
      close();
    };
    this.showMenu([
      ['Game settings', () => this.showGameSettings(callbacks, close)],
      ['Graphics settings', () => this.showGraphicsSettings(close)],
      ['Sound settings', () => this.showSoundSettings(close)],
      ['Music player', openPlayer],
    ], close);
  }

  private showMenu(actions: readonly SettingsAction[], close: () => void) {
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
    for (const [label, action] of actions) addAction(label, action);
    addAction('Return to game', close);
    const desktopGame = window.desktopGame;
    if (desktopGame) addAction('Exit game', () => desktopGame.requestQuit());
    const scroll = makeScrollableDialogBody(this, content, pickerControlDepth, false);
    const dialog = showPickerDialog(this, 'Menu', scroll.body, [], () => next(), {
      responsive: scroll.responsiveLayout(240),
    });
  }

  private showSettingsDialog(title: string, close: () => void, buildSections: (controls: SettingsControls) => SettingsSection[]) {
    const selectionUpdates: (() => void)[] = [];
    const refreshSelections = () => { for (const update of selectionUpdates) update(); };
    const containsTap = (pointer: Phaser.Input.Pointer) => scroll.containsTap(pointer);
    const choice: SettingsControls['choice'] = (label, width, select, selected) => {
      const tile = makeOptionTile(this, {
        label, width, height: 54, depth: pickerControlDepth, dragThreshold: 10,
        onClick: (pointer) => {
          if (!containsTap(pointer)) return;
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
    const content = this.rexUI.add.sizer({ orientation: 'y', space: { item: 8 } });
    const scrollToBottom = () => scroll.body.scrollToBottom();
    const sections = buildSections({ wrappingChoices, choice, containsTap, refreshSelections, scrollToBottom }).map(([heading, controls]) =>
      [makeDialogSubheading(this, heading).setDepth(pickerControlDepth), controls] as const);
    for (const [index, [heading, controls]] of sections.entries()) {
      content.add(heading, { align: 'left' })
        .add(controls, { align: 'left', padding: { bottom: index === sections.length - 1 ? 0 : 6 } });
    }
    const scroll = makeScrollableDialogBody(this, content, pickerControlDepth);
    showPickerDialog(this, title, scroll.body, [makeButtonLabel(this, 'Done', 96, 54, true)], close, {
      responsive: scroll.responsiveLayout(314, (width) => {
        for (const [heading, controls] of sections) {
          wrapDialogText(heading, width);
          controls.setMinWidth(width);
        }
      }),
    });
  }

  private showGameSettings({ onTrayPositionChange, onAllowLoosePiecesOnBoardChange }: SettingsCallbacks, close: () => void) {
    this.showSettingsDialog('Game settings', close, ({ wrappingChoices, choice, containsTap, refreshSelections, scrollToBottom }) => {
      const filterChoice = (filter: keyof typeof puzzleFilters, width: number) =>
        choice(puzzleFilters[filter], width, () => selectPuzzleFilter(filter), () => activePuzzleFilter === filter);
      const clearFilter = makeButtonLabel(this, 'Clear filter', 122, 54, false, 10).setDepth(pickerControlDepth);
      this.rexUI.add.click(clearFilter, { threshold: 10 }).on('click', (_button: unknown, _object: unknown, pointer: Phaser.Input.Pointer) => {
        if (pointer.wasCanceled || !containsTap(pointer)) return;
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
      const badgeChoices = wrappingChoices();
      for (const show of [true, false]) {
        badgeChoices.add(choice(show ? 'Yes' : 'No', 145, () => {
          gameSave.updateSettings({ showEarnedBadgesOnPuzzleCard: show });
        }, () => gameSave.settings.showEarnedBadgesOnPuzzleCard === show).setName(`show-earned-badges-${show ? 'yes' : 'no'}`));
      }
      const preview = makePlacementEffectPreview(this);
      const placementEffectChoices = wrappingChoices();
      for (const effect of piecePlacementEffects) {
        placementEffectChoices.add(choice(effect, 145, () => {
          gameSave.updateSettings({ piecePlacementEffect: effect });
          scrollToBottom();
          preview.play(effect);
        }, () => gameSave.settings.piecePlacementEffect === effect));
      }
      const placementEffectControls = this.rexUI.add.sizer({ orientation: 'y', space: { item: 8 } })
        .add(placementEffectChoices, { expand: true })
        .add(preview.view, { align: 'center' });
      return [
        ['Puzzle filter', filterChoices], ['Puzzle tray', trayChoices],
        ['Allow loose pieces on board', loosePiecesChoices], ['Show earned badges on puzzle card', badgeChoices],
        ['Piece placement effect', placementEffectControls],
      ];
    });
  }

  private showGraphicsSettings(close: () => void) {
    this.showSettingsDialog('Graphics settings', close, ({ wrappingChoices, choice }) => {
      const themeChoices = wrappingChoices();
      const themeNames = Object.keys(themes) as (keyof typeof themes)[];
      for (const theme of themeNames) {
        themeChoices.add(choice(theme, 70, () => selectTheme(theme), () => activeTheme === theme));
      }
      const frameRateChoices = wrappingChoices();
      for (const limit of frameRateLimits) {
        frameRateChoices.add(choice(limit === 0 ? 'Max' : String(limit), 70, () => {
          if (gameSave.settings.frameRateLimit === limit) return;
          this.game.loop.setFPSLimit(limit);
          gameSave.updateSettings({ frameRateLimit: limit });
        }, () => gameSave.settings.frameRateLimit === limit));
      }
      return [['Color theme', themeChoices], ['Frame rate', frameRateChoices]];
    });
  }

  private showSoundSettings(close: () => void) {
    this.showSettingsDialog('Sound settings', close, ({ wrappingChoices, choice, containsTap }) => {
      const soundChoices = wrappingChoices();
      for (const enabled of [true, false]) {
        soundChoices.add(choice(enabled ? 'On' : 'Off', 94, () => {
          gameSave.updateSettings({ gameSounds: { ...gameSave.settings.gameSounds, enabled } });
        }, () => gameSave.settings.gameSounds.enabled === enabled));
      }
      const soundControls = this.rexUI.add.sizer({ orientation: 'y', space: { item: 6 } })
        .add(soundChoices, { expand: true })
        .add(this.makeGameSoundVolume(containsTap), { expand: true });
      return [['Game sounds', soundControls]];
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
