import type Phaser from 'phaser';
import { Bounds, type Point } from '../domain/geometry';
import type { PuzzlePiece } from '../domain/Puzzle';
import type { PiecePlacementEffect } from '../persistence/GameSave';
import { drawEffectImage, traceEffectPath } from './effectImage';

const highlightPadding = 4;
const sparkColors = [0xffc052, 0xff6898, 0x72f8ff, 0xfff4ac];

function drawSpark(art: Phaser.GameObjects.Graphics, x: number, y: number, size: number, color: number) {
  art.fillStyle(color, 0.28).fillCircle(x, y, size);
  art.fillStyle(color, 1).beginPath();
  art.moveTo(x, y - size).lineTo(x + size * 0.34, y).lineTo(x, y + size)
    .lineTo(x - size * 0.34, y).closePath().fillPath();
  art.fillStyle(0xffffff, 0.95).fillCircle(x, y, size * 0.23);
}

function drawPlacementHighlight(context: CanvasRenderingContext2D, outlines: readonly (readonly Point[])[]) {
  context.beginPath();
  for (const points of outlines) {
    traceEffectPath(context, points);
    context.closePath();
  }
  context.lineWidth = 7;
  context.strokeStyle = 'rgba(66, 36, 16, 0.6)';
  context.stroke();
  context.lineWidth = 4.5;
  context.strokeStyle = '#ffc76b';
  context.stroke();
  context.lineWidth = 2;
  context.strokeStyle = '#fff6dc';
  context.stroke();
}

export class PlacementEffects {
  private readonly active = new Map<Phaser.GameObjects.GameObject, Phaser.Tweens.Tween>();

  constructor(private readonly scene: Phaser.Scene, private readonly boardLayer: Phaser.GameObjects.Layer) {}

  play(effect: PiecePlacementEffect, pieces: readonly PuzzlePiece[], hasJoinedSeams: boolean) {
    const outlines = pieces.map(({ outline }) => outline.points);
    if (effect === 'Classic') {
      if (pieces.length > 1 || hasJoinedSeams) this.playEdgeFade(outlines);
      else this.playSettle(pieces[0]);
      return;
    }

    const bounds = Bounds.around(outlines.flat());
    if (effect === 'Spark Burst') this.playSparkBurst(bounds);
    else this.playNeonRipple(bounds);
  }

  destroy() {
    for (const [object, tween] of this.active) {
      tween.remove();
      object.destroy();
    }
    this.active.clear();
  }

  private playSettle(piece: PuzzlePiece) {
    const { outline, target } = piece;
    const pulse = drawEffectImage(this.scene, outline.frame, highlightPadding, target, (context) => {
      drawPlacementHighlight(context, [outline.points]);
    }).setName('Placement settle highlight');
    const settledScale = pulse.scale;
    pulse.setScale(settledScale * 1.12);
    this.animate({
      targets: pulse,
      scale: { value: settledScale, duration: 190, ease: 'Back.Out' },
      alpha: { value: 0, duration: 340, ease: 'Sine.In' },
    });
  }

  private playEdgeFade(outlines: readonly (readonly Point[])[]) {
    const bounds = Bounds.around(outlines.flat());
    const highlight = drawEffectImage(this.scene, bounds, highlightPadding, bounds.center, (context) => {
      drawPlacementHighlight(context, outlines);
    }).setName('Placement edge highlight');
    this.animate({ targets: highlight, alpha: 0, duration: 380, ease: 'Sine.In' });
  }

  private playSparkBurst(bounds: Bounds) {
    const { x, y } = bounds.center;
    const sparkSize = Math.max(3, Math.min(bounds.width, bounds.height) * 0.085);
    const burst = this.scene.add.graphics({ x, y }).setName('Placement spark burst');
    for (let index = 0; index < 12; index += 1) {
      const angle = index * Math.PI / 6;
      const reach = index % 2 === 0 ? 0.56 : 0.43;
      const size = sparkSize * (index % 2 === 0 ? 1 : 0.65);
      drawSpark(burst, Math.cos(angle) * bounds.width * reach, Math.sin(angle) * bounds.height * reach,
        size, sparkColors[index % sparkColors.length]);
    }
    burst.setScale(0.55);
    this.animate({
      targets: burst, scaleX: 1.65, scaleY: 1.65, angle: 18,
      alpha: { value: 0, ease: 'Cubic.In' }, duration: 470, ease: 'Cubic.Out',
    });
  }

  private playNeonRipple(bounds: Bounds) {
    const { x, y } = bounds.center;
    const width = bounds.width + 14;
    const height = bounds.height + 14;
    const rings = [
      { color: 0x54f9ff, core: 0xe2ffff, scale: 1.75, duration: 450 },
      { color: 0xe56aff, core: 0xffe2fc, scale: 1.4, duration: 560 },
    ];
    for (const { color, core, scale, duration } of rings) {
      const ring = this.scene.add.graphics({ x, y }).setName('Placement neon ripple');
      ring.lineStyle(10, color, 0.18).strokeEllipse(0, 0, width, height);
      ring.lineStyle(5, color, 0.8).strokeEllipse(0, 0, width, height);
      ring.lineStyle(2, core).strokeEllipse(0, 0, width, height);
      ring.setScale(0.55);
      this.animate({
        targets: ring, scaleX: scale, scaleY: scale, duration, ease: 'Cubic.Out',
        alpha: { value: 0, ease: 'Sine.In' },
      });
    }
  }

  private animate(animation: Phaser.Types.Tweens.TweenBuilderConfig & { targets: Phaser.GameObjects.GameObject }) {
    const object = animation.targets;
    this.boardLayer.add(object);
    const tween = this.scene.tweens.add({
      ...animation,
      onComplete: () => {
        this.active.delete(object);
        object.destroy();
      },
    });
    this.active.set(object, tween);
  }
}
