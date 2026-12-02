import Phaser from 'phaser';
import { gameSave } from '../../persistence';
import {
  defaultAllowLoosePiecesOnBoard, defaultGameSounds, defaultMusic, defaultPiecePlacementEffect,
  piecePlacementEffects, type PiecePlacementEffect,
} from '../../persistence/GameSave';
import { LandingScene } from '../browse/LandingScene';
import { makeButton, makeButtonLabel, makeOptionTile, type UIScene } from '../components/button';
import { activeTheme, applyTheme, metadataTextStyle, styleWithTheme, themes, type Theme } from '../components/theme';
import { makeDialogSubheading } from '../dialogs/dialogSubheading';
import { pickerControlDepth as depth, showPickerDialog } from '../dialogs/puzzleOptions';
import { makeScrollableDialogBody, wrapDialogText } from '../dialogs/scrollableDialogBody';
import { MusicPlayerScene } from '../music/MusicPlayerScene';
import { makePlacementEffectPreview } from './placementEffectPreview';

type WizardAction = readonly [label: string, run: () => void];

export class SettingsWizardScene extends Phaser.Scene {
  static readonly key = 'SettingsWizard';
  declare rexUI: UIScene['rexUI'];

  constructor() {
    super(SettingsWizardScene.key);
  }

  create() {
    const saved = gameSave.settings;
    const initialTheme = activeTheme;
    const draft = {
      sounds: saved.gameSounds.enabled, music: saved.music.autoplay,
      loosePieces: saved.allowLoosePiecesOnBoard, theme: initialTheme, effect: saved.piecePlacementEffect,
    };
    const usesDefaults = draft.sounds === defaultGameSounds.enabled && draft.music === defaultMusic.autoplay
      && draft.loosePieces === defaultAllowLoosePiecesOnBoard && draft.theme === 'Forest'
      && draft.effect === defaultPiecePlacementEffect;
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      if (!gameSave.settings.settingsWizardCompleted) applyTheme(initialTheme);
    });

    const finish = (customized: boolean) => {
      if (!customized) applyTheme(initialTheme);
      gameSave.updateSettings({
        ...(customized && {
          gameSounds: { ...saved.gameSounds, enabled: draft.sounds },
          music: { ...saved.music, autoplay: draft.music },
          allowLoosePiecesOnBoard: draft.loosePieces,
          theme: draft.theme,
          piecePlacementEffect: draft.effect,
        }),
        settingsWizardCompleted: true,
      });
      this.scene.launch(MusicPlayerScene.key);
      this.scene.start(LandingScene.key);
    };

    const welcome = () => this.showStep('Welcome', 1, [
      [usesDefaults ? 'Use defaults' : 'Keep settings', () => finish(false)], ['Customize', sound],
    ], (step) => {
      step.text('Set up the game the way you like. You can change any of these choices later in Settings.');
    });
    const sound = () => this.showStep('Sound', 2, [['Back', welcome], ['Next', play]], (step) => {
      const onOff = [[true, 'On'], [false, 'Off']] as const;
      step.choices('Game sounds', onOff, draft.sounds, (enabled) => { draft.sounds = enabled; }, 94);
      step.choices('Background music', onOff, draft.music, (autoplay) => { draft.music = autoplay; }, 94);
      step.text('Turn background music on to start it automatically when you open the game.');
    });
    const play = () => this.showStep('Play settings', 3, [['Back', sound], ['Next', appearance]], (step) => {
      step.choices('Where to assemble pieces', [[false, 'Tray only'], [true, 'Allow loose pieces']], draft.loosePieces,
        (allow) => { draft.loosePieces = allow; }, 186);
      step.text('Tray only returns pieces that miss their spot. Allow loose pieces to set them down and join them on the board.');
    });
    const appearance = () => this.showStep('Look and feel', 4, [['Back', play], ['Finish', () => finish(true)]], (step) => {
      const themeChoices = (Object.keys(themes) as Theme[]).map((theme) => [theme, theme] as const);
      step.choices('Color theme', themeChoices, draft.theme, (theme) => {
        draft.theme = theme;
        applyTheme(theme);
      }, 72);
      const preview = makePlacementEffectPreview(this);
      const selectEffect = (effect: PiecePlacementEffect) => { draft.effect = effect; preview.play(effect); };
      step.choices('Piece placement effect', piecePlacementEffects.map((effect) => [effect, effect] as const),
        draft.effect, selectEffect, 144);
      step.content.add(preview.view, { align: 'center' });
      const replay = makeButton(this, 0, 0, 'Preview effect', (pointer) => {
        if (step.containsTap(pointer)) preview.play(draft.effect);
      }, 144, 10).setDepth(depth, true);
      step.content.add(replay, { align: 'center' });
    });
    welcome();
  }

  private showStep(title: string, number: number, actions: readonly WizardAction[], build: (step: WizardStep) => void) {
    const step = new WizardStep(this);
    step.text(`Step ${number} of 4`);
    build(step);
    const scroll = step.makeScrollable();
    const buttons = actions.map(([label], index) => makeButtonLabel(this, label,
      label.length > 10 ? 136 : 106, 54, index === actions.length - 1));
    showPickerDialog(this, title, scroll.body, buttons, (action) => {
      if (action !== undefined) actions[action][1]();
    }, { closeOnEscape: false, responsive: scroll.responsiveLayout(376, (width) => step.reflow(width)) });
  }
}

class WizardStep {
  readonly content;
  private readonly labels: Phaser.GameObjects.Text[] = [];
  private readonly rows: ReturnType<UIScene['rexUI']['add']['fixWidthSizer']>[] = [];
  private scroll?: ReturnType<typeof makeScrollableDialogBody>;

  constructor(private readonly scene: UIScene) {
    this.content = scene.rexUI.add.sizer({ orientation: 'y', space: { item: 8 } });
  }

  text(text: string) {
    const label = this.scene.add.text(0, 0, text, metadataTextStyle).setDepth(depth);
    styleWithTheme(label, (colors) => label.setColor(colors.mutedText));
    this.addLabel(label);
  }

  choices<T>(heading: string, options: readonly (readonly [T, string])[], selected: T, select: (value: T) => void, width: number) {
    this.addLabel(makeDialogSubheading(this.scene, heading).setDepth(depth));
    const row = this.scene.rexUI.add.fixWidthSizer({ space: { item: 8, line: 8 } });
    const tiles = options.map(([value, label]) => ({ value, ...makeOptionTile(this.scene, {
      name: `${heading}: ${label}`, label, width, height: 54, depth, dragThreshold: 10,
      onClick: (pointer) => {
        if (!this.containsTap(pointer)) return;
        select(value);
        refresh(value);
      },
    }) }));
    const refresh = (value: T) => tiles.forEach((tile) => tile.setSelected(tile.value === value));
    for (const { button } of tiles) row.add(button);
    refresh(selected);
    this.rows.push(row);
    this.content.add(row, { align: 'left', padding: { bottom: 4 } });
  }

  containsTap(pointer: Phaser.Input.Pointer) {
    return !pointer.wasCanceled && this.scroll?.containsTap(pointer);
  }

  makeScrollable() {
    return this.scroll = makeScrollableDialogBody(this.scene, this.content, depth);
  }

  reflow(width: number) {
    for (const label of this.labels) wrapDialogText(label, width);
    for (const row of this.rows) row.setMinWidth(width);
  }

  private addLabel(label: Phaser.GameObjects.Text) {
    this.labels.push(label);
    this.content.add(label, { align: 'left' });
  }
}