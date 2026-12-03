import type Phaser from 'phaser';
import type { Bounds } from '../../domain/geometry';
import type { PuzzleRewardId } from '../../domain/puzzleRewards';
import { makePuzzleRewardPiece, puzzleRewardPieces } from '../components/puzzleRewardPieces';
import { palette, styleWithTheme } from '../components/theme';

export function showPuzzleRewardSummary(
  scene: Phaser.Scene, overlay: Phaser.GameObjects.Layer, rewards: readonly PuzzleRewardId[], workspace: Bounds,
) {
  const inset = 12;
  const cellWidth = 70;
  const cellHeight = 58;
  const panel = scene.add.container().setName('New material pieces').setDepth(4);
  overlay.add(panel);
  const background = scene.add.graphics();
  const heading = scene.add.text(0, 0, rewards.length === 1 ? 'New material piece' : 'New material pieces', {
    fontFamily: 'system-ui', fontSize: '16px', fontStyle: 'bold',
  }).setOrigin(0.5, 0);
  panel.add([background, heading]);

  const pieces = rewards.map((id) => {
    const image = makePuzzleRewardPiece(scene, id, 34);
    const label = scene.add.text(0, 0, puzzleRewardPieces[id].name, {
      fontFamily: 'system-ui', fontSize: '13px',
    }).setOrigin(0.5, 0);
    panel.add([image, label]);
    return { image, label };
  });

  let width = 0;
  let height = 0;
  const paint = (colors: typeof palette) => {
    background.clear().fillStyle(colors.surface, 0.97).fillRoundedRect(0, 0, width, height, 10)
      .lineStyle(1, colors.border).strokeRoundedRect(0, 0, width, height, 10);
    heading.setColor(colors.text);
    for (const { label } of pieces) label.setColor(colors.text);
  };
  const layout = ({ x, y, width: availableWidth, height: availableHeight }: Bounds) => {
    const innerWidth = Math.max(1, availableWidth - inset * 4);
    const columns = Math.min(pieces.length, Math.max(1, Math.floor(innerWidth / cellWidth)));
    const rows = Math.ceil(pieces.length / columns);
    width = Math.min(availableWidth - inset * 2, Math.max(heading.width, columns * cellWidth) + inset * 2);
    const piecesTop = inset + heading.height + 6;
    height = piecesTop + rows * cellHeight + 4;
    panel.setPosition(x + (availableWidth - width) / 2, y + Math.max(0, availableHeight - height - inset));
    heading.setPosition(width / 2, inset);
    pieces.forEach(({ image, label }, index) => {
      const row = Math.floor(index / columns);
      const inRow = Math.min(columns, pieces.length - row * columns);
      const center = width / 2 + ((index % columns) - (inRow - 1) / 2) * cellWidth;
      const top = piecesTop + row * cellHeight;
      image.setPosition(center, top + 17);
      label.setPosition(center, top + 36);
    });
    paint(palette);
  };
  layout(workspace);
  styleWithTheme(panel, paint);
  panel.setAlpha(0);
  scene.tweens.add({ targets: panel, alpha: 1, duration: 240, ease: 'Sine.Out' });
  return { layout, destroy: () => panel.destroy() };
}