import Phaser from 'phaser';
import { Bounds, type Point } from '../../domain/geometry';
import type { PuzzlePiece } from '../../domain/Puzzle';
import type { PiecePlacementEffect } from '../../persistence/GameSave';
import { drawEffectImage, traceEffectPath } from './effectImage';

const highlightPadding = 4;
const sparkColors = [0xffc052, 0xff6898, 0x72f8ff, 0xfff4ac];

function drawSpark(art: Phaser.GameObjects.Graphics, size: number, color: number) {
  art.fillStyle(color, 0.28).fillCircle(0, 0, size);
  art.fillStyle(color, 1).beginPath();
  art.moveTo(0, -size).lineTo(size * 0.34, 0).lineTo(0, size)
    .lineTo(-size * 0.34, 0).closePath().fillPath();
  art.fillStyle(0xffffff, 0.95).fillCircle(0, 0, size * 0.23);
}

function cutSegments(points: readonly Point[]) {
  return points.map((start, index) => {
    const end = points[(index + 1) % points.length];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    // The cut runs clockwise in board coordinates, so its left normal points outward.
    const outward = length > 0 ? { x: dy / length, y: -dx / length } : { x: 0, y: 0 };
    return { start, dx, dy, length, outward };
  });
}

function rippleOffsets(points: readonly Point[]): Point[] {
  const segments = cutSegments(points);
  return segments.map(({ outward }, index) => {
    const previous = segments[(index + segments.length - 1) % segments.length].outward;
    // Intersect the two offset edges at each corner, limiting sharp spikes on curved cuts.
    const miter = Math.max(0.5, 1 + previous.x * outward.x + previous.y * outward.y);
    return { x: (previous.x + outward.x) / miter, y: (previous.y + outward.y) / miter };
  });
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

    const { width, height } = pieces[0].cell.bounds;
    const pieceSize = Math.min(width, height);
    if (effect === 'Spark Burst') this.playSparkBurst(outlines, pieceSize);
    else this.playNeonRipple(outlines, pieceSize);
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

  private playSparkBurst(outlines: readonly (readonly Point[])[], pieceSize: number) {
    const segments = outlines.flatMap(cutSegments).filter(({ length }) => length > 0);
    if (segments.length === 0) return;
    const perimeter = segments.reduce((sum, { length }) => sum + length, 0);
    const sparkCount = Math.min(72, 24 * outlines.length);
    let segmentIndex = 0;
    let segmentStart = 0;
    for (let index = 0; index < sparkCount; index += 1) {
      // Jitter the position within each slice of the perimeter so the sparks don't all cluster.
      const distance = perimeter * (index + Math.random()) / sparkCount;
      while (segmentIndex < segments.length - 1 && distance >= segmentStart + segments[segmentIndex].length) {
        segmentStart += segments[segmentIndex].length;
        segmentIndex += 1;
      }
      const { start, dx, dy, length, outward } = segments[segmentIndex];
      const along = (distance - segmentStart) / length;
      this.playSpark({ x: start.x + dx * along, y: start.y + dy * along }, outward, pieceSize,
        sparkColors[index % sparkColors.length]);
    }
  }

  private playSpark(origin: Point, outward: Point, pieceSize: number, color: number) {
    const size = Math.max(3, pieceSize * 0.065) * (0.65 + Math.random() * 0.5);
    const reach = Math.max(12, pieceSize * 0.28) * (0.5 + Math.random());
    const rotation = Math.random() * 2 * Math.PI;
    const spin = (Math.random() < 0.5 ? -1 : 1) * (0.6 + Math.random() * 2);
    const spark = this.scene.add.graphics(origin).setName('Placement spark burst').setRotation(rotation);
    drawSpark(spark, size, color);
    this.animate({
      targets: spark, x: origin.x + outward.x * reach, y: origin.y + outward.y * reach,
      rotation: { value: rotation + spin, ease: 'Linear' },
      alpha: { value: 0, ease: 'Cubic.In' }, duration: 470, ease: 'Cubic.Out',
    });
  }

  private playNeonRipple(outlines: readonly (readonly Point[])[], pieceSize: number) {
    const contours = outlines.map((points) => ({
      points, offsets: rippleOffsets(points), path: points.map((point) => new Phaser.Math.Vector2(point)),
    }));
    const reach = Math.min(20, pieceSize * 0.16);
    const rings = [
      { color: 0x54f9ff, core: 0xe2ffff, distance: reach, duration: 450 },
      { color: 0xe56aff, core: 0xffe2fc, distance: reach * 0.55, duration: 560 },
    ];
    for (const { color, core, distance, duration } of rings) {
      const ring = this.scene.add.graphics().setName('Placement neon ripple');
      const drawRing = (offset: number) => {
        ring.clear();
        for (const { points, offsets, path } of contours) {
          for (let index = 0; index < points.length; index += 1) {
            const { x, y } = points[index];
            const direction = offsets[index];
            path[index].set(x + direction.x * offset, y + direction.y * offset);
          }
          ring.lineStyle(10, color, 0.18).strokePoints(path, true);
          ring.lineStyle(5, color, 0.8).strokePoints(path, true);
          ring.lineStyle(2, core).strokePoints(path, true);
        }
      };
      drawRing(0);
      this.animate({
        targets: ring, duration, alpha: 0, ease: 'Sine.In',
        onUpdate: (tween) => drawRing(distance * Phaser.Math.Easing.Cubic.Out(tween.progress)),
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
