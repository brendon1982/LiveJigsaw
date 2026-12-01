import type Phaser from 'phaser';
import type { Bounds } from '../../domain/geometry';
import { makeLogoSpinner } from '../components/logoSpinner';
import { styleWithTheme } from '../components/theme';

export function showPuzzleLoading(scene: Phaser.Scene) {
  const { spinner, stop } = makeLogoSpinner(scene);
  spinner.setName('Puzzle loading spinner');
  const label = scene.add.text(0, 0, 'Loading puzzle…', { fontFamily: 'system-ui', fontSize: '16px' })
    .setOrigin(0.5).setName('Puzzle load status');
  styleWithTheme(label, (colors) => label.setColor(colors.text));

  return {
    layout({ center: { x, y } }: Bounds) {
      spinner.setPosition(x, y - 16);
      label.setPosition(x, spinner.visible ? y + 30 : y);
    },
    fail() {
      stop();
      spinner.setVisible(false);
      label.setText('Could not load the puzzle.').setY(spinner.y + 16);
    },
    destroy() {
      spinner.destroy();
      label.destroy();
    },
  };
}