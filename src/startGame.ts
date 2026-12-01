import Phaser from 'phaser';
import RexUIPlugin from 'phaser4-rex-plugins/templates/ui/ui-plugin.js';
import { gameSave } from './persistence';
import { puzzleSources } from './puzzles/catalog';
import { LandingScene } from './ui/browse/LandingScene';
import { MusicPlayerScene } from './ui/music/MusicPlayerScene';
import { PlayInfoScene } from './ui/play/PlayInfoScene';
import { PlayPuzzleScene } from './ui/play/PlayPuzzleScene';
import { SelectPuzzleScene } from './ui/browse/SelectPuzzleScene';
import { SettingsScene } from './ui/settings/SettingsScene';
import { onThemeChange, palette } from './ui/components/theme';
import { setDesktopClosingTheme } from './ui/desktop/desktopClosing';

const gameRoot = document.querySelector<HTMLElement>('#game')!;
const startupLoading = document.getElementById('startup-loading');
const [seed] = crypto.getRandomValues(new Uint32Array(1));

const game = new Phaser.Game({
  type: Phaser.WEBGL,
  parent: gameRoot,
  seed: [String(seed)],
  width: '100%',
  height: '100%',
  roundPixels: true,
  backgroundColor: palette.background,
  render: { powerPreference: 'high-performance' },
  scale: { mode: Phaser.Scale.RESIZE },
  input: { activePointers: 2 },
  disableContextMenu: true,
  callbacks: { postBoot: (game) => { game.loop.setFPSLimit(gameSave.settings.frameRateLimit); } },
  plugins: { scene: [{ key: 'rexUI', plugin: RexUIPlugin, mapping: 'rexUI' }] },
  scene: [LandingScene, SelectPuzzleScene, PlayPuzzleScene, SettingsScene, PlayInfoScene, MusicPlayerScene,
    ...puzzleSources.map(({ scene }) => scene)],
});

function dismissStartupLoading() {
  if (!game.scene.isActive(LandingScene.key)) return;

  startupLoading?.remove();
  game.events.off(Phaser.Core.Events.POST_RENDER, dismissStartupLoading);
}

if (startupLoading) game.events.on(Phaser.Core.Events.POST_RENDER, dismissStartupLoading);
if (window.desktopGame) setDesktopClosingTheme(palette);

game.events.once(Phaser.Core.Events.DESTROY, onThemeChange((colors) => {
  game.config.backgroundColor.setFromRGB(Phaser.Display.Color.IntegerToRGB(colors.background));
  if (window.desktopGame) setDesktopClosingTheme(colors);
}));