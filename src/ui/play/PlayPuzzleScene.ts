import Phaser from 'phaser';
import type RexUIPlugin from 'phaser4-rex-plugins/templates/ui/ui-plugin.js';
import { challengeModes } from '../../domain/challengeModes';
import { PuzzlePlay, type PuzzlePlaySnapshot } from '../../domain/PuzzlePlay';
import { createPuzzle } from '../../domain/puzzleSizes';
import { gameSave } from '../../persistence';
import type { PuzzleSetup } from '../../persistence/GameSave';
import { LivePuzzleCapture } from '../../rendering/LivePuzzleCapture';
import type { PuzzleSource } from '../../puzzles/PuzzleSource';
import { puzzleSizeForSameShape } from '../../puzzles/puzzleSizeChoices';
import { addPressFeedback } from '../components/button';
import { openPlayInfo, showChallengeRules } from './PlayInfoScene';
import { playWorkspace } from './playLayout';
import { makeDetailsArtwork, showPuzzleDetails } from '../dialogs/puzzleDetailsDialog';
import { headerControlGap, headerInset, makeBackButton, makeSettingsButton, puzzleSpacing } from '../components/puzzleHeader';
import { PuzzleBoardView } from './PuzzleBoardView';
import { showPuzzleLoading } from './puzzleLoading';
import { fitLabel } from '../browse/PuzzlePickerCard';
import { SelectPuzzleScene } from '../browse/SelectPuzzleScene';
import { musicTrackChanged, MusicPlayerScene, openMusicPlayer } from '../music/MusicPlayerScene';
import { openSettings } from '../settings/SettingsScene';
import { metadataTextStyle, palette, styleWithTheme } from '../components/theme';
import { makeUnderlinedText } from '../components/underlinedText';
import { preloadPuzzleRewardPieces } from '../components/puzzleRewardPieces';
import { showPuzzleRewardSummary } from './puzzleRewardSummary';
import piecePickupOgg from './assets/piece-pickup.ogg?no-inline';
import piecePickupMp3 from './assets/piece-pickup.mp3?no-inline';
import pieceDropOgg from './assets/piece-drop.ogg?no-inline';
import pieceDropMp3 from './assets/piece-drop.mp3?no-inline';
import pieceRotatedOgg from './assets/piece-rotated.ogg?no-inline';
import pieceRotatedMp3 from './assets/piece-rotated.mp3?no-inline';
import piecePlacedOgg from './assets/piece-placed.ogg?no-inline';
import piecePlacedMp3 from './assets/piece-placed.mp3?no-inline';
import pieceDetachedOgg from './assets/piece-detached.ogg?no-inline';
import pieceDetachedMp3 from './assets/piece-detached.mp3?no-inline';
import pieceJoinedOgg from './assets/piece-joined.ogg?no-inline';
import pieceJoinedMp3 from './assets/piece-joined.mp3?no-inline';
import coinPickupOgg from './assets/coin-pickup.ogg?no-inline';
import coinPickupMp3 from './assets/coin-pickup.mp3?no-inline';
import puzzleCompletedOgg from './assets/puzzle-completed.ogg?no-inline';
import puzzleCompletedMp3 from './assets/puzzle-completed.mp3?no-inline';

export type PuzzleSelection = {
  source: PuzzleSource;
  setup: PuzzleSetup;
  snapshot?: PuzzlePlaySnapshot;
};

// Target base-cell area in screen pixels squared, matching the previous short rectangles.
const trayPieceArea = 76.8 * 96;
const celebrationMusicFadeDuration = 350;
const celebrationParticleReferenceCount = 40;
const puzzleSounds = {
  'piece-pickup': [piecePickupOgg, piecePickupMp3],
  'piece-drop': [pieceDropOgg, pieceDropMp3],
  'piece-rotated': [pieceRotatedOgg, pieceRotatedMp3],
  'piece-placed': [piecePlacedOgg, piecePlacedMp3],
  'piece-detached': [pieceDetachedOgg, pieceDetachedMp3],
  'piece-joined': [pieceJoinedOgg, pieceJoinedMp3],
  'coin-pickup': [coinPickupOgg, coinPickupMp3],
  'puzzle-completed': [puzzleCompletedOgg, puzzleCompletedMp3],
};

export class PlayPuzzleScene extends Phaser.Scene {
  static readonly key = 'PlayPuzzle';
  declare rexUI: RexUIPlugin;

  constructor() {
    super(PlayPuzzleScene.key);
  }

  preload() {
    preloadPuzzleRewardPieces(this);
    for (const [key, urls] of Object.entries(puzzleSounds)) {
      if (!this.cache.audio.exists(key)) this.load.audio(key, urls);
    }
  }

  create({ source, setup, snapshot }: PuzzleSelection) {
    const { size, connectorStyle, animationSpeed, seed, challengeMode, pieceRotation } = setup;
    const puzzle = createPuzzle(size, connectorStyle, seed, challengeMode, pieceRotation);
    const play = new PuzzlePlay(puzzle);
    if (snapshot && !play.restore(snapshot)) throw new Error('Invalid puzzle snapshot');
    const capture = new LivePuzzleCapture(this, source, {
      ...puzzle.board.size, seed: puzzle.seed, animationSpeed,
    });
    let board: PuzzleBoardView | undefined;
    let loading: ReturnType<typeof showPuzzleLoading> | undefined = showPuzzleLoading(this);
    let rewardSummary: ReturnType<typeof showPuzzleRewardSummary> | undefined;

    // Explicit scene data prevents Phaser from replaying the filters supplied by Landing.
    const backButton = makeBackButton(this, () => this.scene.start(SelectPuzzleScene.key, {}));
    const settings = makeSettingsButton(this, () => {
      board?.cancelInteraction();
      openSettings(this, {
        onTrayPositionChange: (position) => board?.setTrayPosition(position),
        onAllowLoosePiecesOnBoardChange: (allow) => board?.setAllowLoosePiecesOnBoard(allow),
      });
    });
    const title = this.add.text(0, 0, source.title, {
      fontFamily: 'system-ui', fontSize: '20px', fontStyle: 'bold',
    }).setOrigin(0, 0.5);
    const progress = this.add.text(0, 0, '', metadataTextStyle).setOrigin(0, 0.5);
    const makeHeaderLink = (name: string, open: () => void) => {
      const separator = this.add.text(0, 0, '· ', metadataTextStyle).setOrigin(0, 0.5).setName('Header separator');
      styleWithTheme(separator, (colors) => separator.setColor(colors.mutedText));
      const link = makeUnderlinedText(this, '', metadataTextStyle).setName(name).setOrigin(0, 0.5);
      this.rexUI.add.click(link, { threshold: 10, clickInterval: 0 })
        .on('click', (_button: unknown, _object: unknown, pointer: Phaser.Input.Pointer) => {
          if (pointer.wasCanceled) return;
          board?.cancelInteraction();
          open();
        });
      link.input!.cursor = 'pointer';
      let pressed = false;
      const restyle = (colors: typeof palette) => link.setColor(pressed ? colors.text : colors.mutedText);
      styleWithTheme(link, restyle);
      addPressFeedback(link, (value) => { pressed = value; restyle(palette); }, 10);
      return { link, separator };
    };
    const challengeLabel = challengeMode === 'none' ? '' : challengeModes[challengeMode].label;
    const challenge = challengeMode === 'none' ? undefined : makeHeaderLink('Challenge rules', () => {
      openPlayInfo(this, (scene, close) => showChallengeRules(scene, challengeMode, close));
    });
    const artistName = source.attribution?.name?.trim();
    const artist = artistName ? makeHeaderLink('Artwork details', () => {
      openPlayInfo(this, (scene, close) => showPuzzleDetails(scene, source, progress.text, makeDetailsArtwork(scene, source), close));
    }) : undefined;
    const music = this.scene.get(MusicPlayerScene.key) as MusicPlayerScene;
    const song = makeHeaderLink('Open music player', () => openMusicPlayer(this));
    styleWithTheme(title, (colors) => {
      title.setColor(colors.text);
      progress.setColor(colors.mutedText);
    });
    const pieceCount = puzzle.pieces.length;
    let headerBottom = 0;
    const workspace = () => playWorkspace(this.scale.gameSize, headerBottom);
    const layoutHeader = () => {
      const { width } = this.scale.gameSize;
      const narrow = width < 620;
      settings.layout(width);

      const titleX = narrow ? headerInset : backButton.x + backButton.width + puzzleSpacing;
      const textRight = narrow ? width - headerInset : settings.button.x - puzzleSpacing;
      fitLabel(title, source.title, textRight - titleX);
      const fontSize = narrow ? 14 : 15;
      progress.setFontSize(fontSize);
      for (const item of [challenge, artist, song]) {
        item?.link.setFontSize(fontSize);
        item?.separator.setFontSize(fontSize);
      }
      const textHeight = title.height + progress.height;
      const buttonHeight = Math.max(backButton.height, settings.button.height);
      const rowHeight = Math.max(buttonHeight, textHeight);
      const textTop = narrow ? puzzleSpacing + buttonHeight + headerControlGap
        : puzzleSpacing + (rowHeight - textHeight) / 2;
      const progressY = textTop + title.height + progress.height / 2;
      title.setPosition(titleX, textTop + title.height / 2);
      progress.setPosition(titleX, progressY);
      let linkX = progress.x + progress.width + headerControlGap;
      const songTitle = music.currentTrack.track.title;
      const availableLinksWidth = textRight - linkX;
      fitLabel(song.link, songTitle, availableLinksWidth * (challenge || artist ? 0.54 : 1) - song.separator.width);
      const creditsRight = textRight - song.link.width - song.separator.width - headerControlGap;
      const placeLink = ({ link, separator }: typeof song, text: string, right: number) => {
        fitLabel(link, text, right - linkX - separator.width);
        const visible = link.text !== '';
        separator.setVisible(visible).setPosition(linkX, progressY);
        link.setVisible(visible).setPosition(linkX + separator.width, progressY);
        if (visible) linkX += separator.width + link.width + headerControlGap;
      };
      if (challenge) {
        const artistSpace = artist ? 48 : 0;
        placeLink(challenge, challengeLabel, creditsRight - artistSpace);
      }
      if (artist && artistName) placeLink(artist, artistName, creditsRight);
      placeLink(song, songTitle, textRight);
      headerBottom = narrow ? textTop + textHeight : puzzleSpacing + rowHeight;
      loading?.layout(workspace());
      rewardSummary?.layout(workspace());
    };
    this.scale.on(Phaser.Scale.Events.RESIZE, layoutHeader);
    music.events.on(musicTrackChanged, layoutHeader);
    const updateProgress = () => {
      progress.setText(`${puzzle.placedCount} of ${pieceCount} placed`);
      layoutHeader();
    };
    const saveProgress = () => gameSave.saveProgress(source.scene.key, { setup, ...play.snapshot() });
    let celebrationCue: Phaser.Sound.BaseSound | undefined;
    const releaseCelebrationCue = () => {
      if (!celebrationCue) return;
      this.sound.remove(celebrationCue);
      celebrationCue = undefined;
      music.fadeMusicVolumeFactor(1, celebrationMusicFadeDuration);
    };
    const prepareCelebrationCue = () => {
      const { enabled, volume } = gameSave.settings.gameSounds;
      const key = 'puzzle-completed';
      if (!enabled || volume <= 0 || this.sound.locked || !this.cache.audio.exists(key)) return;
      celebrationCue = this.sound.add(key, { volume });
      celebrationCue.once(Phaser.Sound.Events.COMPLETE, releaseCelebrationCue);
      music.fadeMusicVolumeFactor(0.5, celebrationMusicFadeDuration);
    };
    const startCelebrationCue = () => {
      const { enabled, volume } = gameSave.settings.gameSounds;
      if (enabled && volume > 0 && celebrationCue?.play({ volume })) return;
      releaseCelebrationCue();
    };
    const onPlacement = () => {
      this.playGameSound('piece-placed');
      updateProgress();
      if (puzzle.isComplete) {
        const { size: _size, ...completedSetup } = setup;
        const newRewards = gameSave.completeAttempt(source.scene.key, {
          setup: completedSetup, completedAt: new Date().toISOString(),
        });
        prepareCelebrationCue();
        board?.showCompletion(
          (overlay) => {
            startCelebrationCue();
            if (newRewards.length) rewardSummary = showPuzzleRewardSummary(this, overlay, newRewards, workspace());
          },
          () => backButton.setData('primary', true),
          puzzleSizeForSameShape(source, size, celebrationParticleReferenceCount),
        );
      } else {
        saveProgress();
      }
    };
    const onBreakOff = () => {
      this.playGameSound('piece-detached');
      saveProgress();
    };
    const onJoin = () => {
      this.playGameSound('piece-joined');
      saveProgress();
    };
    updateProgress();
    capture.start(() => {
      loading?.destroy();
      loading = undefined;
      const { trayPosition = 'Auto', trayFractions, allowLoosePiecesOnBoard } = gameSave.settings;
      board = new PuzzleBoardView(this, play, capture, trayPieceArea, {
        position: trayPosition,
        fractions: trayFractions,
        onResize: (fractions) => gameSave.updateSettings({ trayFractions: fractions }),
      }, {
        onPickup: () => this.playGameSound('piece-pickup'),
        onDropWithoutSnap: () => this.playGameSound('piece-drop'),
        onRotation: () => {
          this.playGameSound('piece-rotated');
          saveProgress();
        },
        onPlacement, onBreakOff, onJoin, onWorkspaceChange: saveProgress,
        onBoardToolApplied: () => {
          this.playGameSound('coin-pickup');
          saveProgress();
        },
        placementEffect: () => gameSave.settings.piecePlacementEffect,
      }, allowLoosePiecesOnBoard, workspace);
    }, () => loading?.fail());

    if (import.meta.env.DEV) {
      const keyboard = this.input.keyboard;
      const completePuzzle = (event: KeyboardEvent) => {
        if (!this.input.enabled || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey || event.repeat) return;
        event.preventDefault();
        board?.completeForPlaytest();
      };
      keyboard?.on('keydown-F', completePuzzle);
      this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => keyboard?.off('keydown-F', completePuzzle));
    }

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off(Phaser.Scale.Events.RESIZE, layoutHeader);
      music.events.off(musicTrackChanged, layoutHeader);
      releaseCelebrationCue();
      loading?.destroy();
      rewardSummary?.destroy();
      board?.destroy();
      capture.destroy();
    });
  }

  private playGameSound(key: keyof typeof puzzleSounds) {
    const { enabled, volume } = gameSave.settings.gameSounds;
    if (enabled && volume > 0 && this.cache.audio.exists(key)) this.sound.play(key, { volume });
  }
}
