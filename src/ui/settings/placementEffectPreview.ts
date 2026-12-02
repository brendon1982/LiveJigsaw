import Phaser from 'phaser';
import { createPuzzle } from '../../domain/puzzleSizes';
import type { PiecePlacementEffect } from '../../persistence/GameSave';
import type { UIScene } from '../components/button';
import { styleWithTheme } from '../components/theme';
import { pickerControlDepth } from '../dialogs/puzzleOptions';
import { PlacementEffects } from '../play/PlacementEffects';

export function makePlacementEffectPreview(scene: UIScene) {
  const cellSize = 48;
  const size = { width: cellSize * 3, height: cellSize * 3, columns: 3, rows: 3, snapTolerance: 0 };
  const piece = createPuzzle(size, 'classic', 233).pieces[4];
  const outline = piece.outline.points.map((point) => new Phaser.Math.Vector2(point));
  const width = 212;
  const height = 120;
  const background = scene.add.rectangle(0, 0, width, height);
  const art = scene.add.graphics();
  const sample = scene.add.container(-piece.target.x, -piece.target.y, [art]);
  const view = scene.add.container(0, 0, [background, sample]).setSize(width, height)
    .setName('Placement effect preview').setDepth(pickerControlDepth);
  const effects = new PlacementEffects(scene, sample);
  styleWithTheme(view, (colors) => {
    background.setFillStyle(colors.board).setStrokeStyle(1, colors.border);
    art.clear().fillStyle(colors.optionIcon).fillPoints(outline, true)
      .lineStyle(1.5, colors.optionIconOutline).strokePoints(outline, true);
  });
  view.once('destroy', () => effects.destroy());
  return {
    view,
    play(effect: PiecePlacementEffect) {
      effects.destroy();
      effects.play(effect, [piece], false);
    },
  };
}