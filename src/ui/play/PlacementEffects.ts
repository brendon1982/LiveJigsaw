import Phaser from 'phaser';
import { Bounds, type Point, type Size } from '../../domain/geometry';
import type { PuzzlePiece } from '../../domain/Puzzle';
import type { PiecePlacementEffect } from '../../persistence/GameSave';
import { drawEffectImage, traceEffectPath } from './effectImage';

const highlightPadding = 4;
const sparkColors = [0xffc052, 0xff6898, 0x72f8ff, 0xfff4ac];
const celebrationWaveCount = 8;
const celebrationWaveInterval = 100;

type SparkBurstOptions = { count?: number; sizeMultiplier?: number; onComplete?: () => void };

function baseSparkRadius(pieceSize: number) {
  return Math.max(3, pieceSize * 0.065);
}

export function sparkSizeMultiplierFor(pieceSize: number, zoom: number, referencePieceSize: number, referenceZoom: number) {
  const screenRadius = baseSparkRadius(pieceSize) * zoom;
  const referenceScreenRadius = baseSparkRadius(referencePieceSize) * referenceZoom;
  return referenceScreenRadius / screenRadius;
}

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

function celebrationWaves(pieces: readonly PuzzlePiece[], center: Point) {
  const distances = pieces.map(({ target }) => Math.hypot(target.x - center.x, target.y - center.y));
  const nearest = Math.min(...distances);
  const span = Math.max(...distances) - nearest;
  const waves = Array.from({ length: celebrationWaveCount }, () => [] as PuzzlePiece[]);
  pieces.forEach((piece, index) => {
    const progress = span > 0 ? (distances[index] - nearest) / span : 0;
    const wave = Math.round(progress * (waves.length - 1));
    waves[wave].push(piece);
  });
  return waves;
}

export class PlacementEffects {
  private readonly active = new Map<Phaser.GameObjects.GameObject, Phaser.Tweens.Tween>();
  private readonly waveTimers = new Set<Phaser.Time.TimerEvent>();

  constructor(private readonly scene: Phaser.Scene, private readonly boardLayer: Phaser.GameObjects.Layer) {}

  play(effect: PiecePlacementEffect, pieces: readonly PuzzlePiece[], hasJoinedSeams: boolean) {
    const outlines = pieces.map(({ outline }) => outline.points);
    if (effect === 'Classic') {
      if (pieces.length > 1 || hasJoinedSeams) this.playEdgeFade(outlines);
      else this.playSettle(pieces[0].outline, pieces[0].target);
      return;
    }

    const { width, height } = pieces[0].cell.bounds;
    const pieceSize = Math.min(width, height);
    if (effect === 'Spark Burst') this.playSparkBurst(outlines, pieceSize);
    else this.playNeonRipple(outlines, pieceSize);
  }

  playCelebration(
    effect: PiecePlacementEffect, pieces: readonly PuzzlePiece[], size: Size, onComplete: () => void, sparkSizeMultiplier: number,
  ) {
    const { width, height } = size;
    const frame = new Bounds(0, 0, width, height);
    const cell = pieces[0].cell.bounds;
    const pieceSize = Math.min(cell.width, cell.height);
    const waves = celebrationWaves(pieces, frame.center);
    const sparksPerPiece = Phaser.Math.Clamp(Math.floor(240 / pieces.length), 2, 24);
    const waveSparks = { count: sparksPerPiece, sizeMultiplier: sparkSizeMultiplier };
    let remaining = waves.filter((wave) => wave.length > 0).length;
    const finishWave = () => {
      remaining -= 1;
      if (remaining === 0) this.playArtworkBorder(effect, frame, pieceSize, sparkSizeMultiplier, onComplete);
    };
    for (const [index, wave] of waves.entries()) {
      if (wave.length === 0) continue;
      const timer = this.scene.time.delayedCall(index * celebrationWaveInterval, () => {
        this.waveTimers.delete(timer);
        this.playCelebrationWave(effect, wave, pieceSize, waveSparks, finishWave);
      });
      this.waveTimers.add(timer);
    }
  }

  destroy() {
    for (const timer of this.waveTimers) timer.remove();
    this.waveTimers.clear();
    for (const [object, tween] of this.active) {
      tween.remove();
      object.destroy();
    }
    this.active.clear();
  }

  private playCelebrationWave(
    effect: PiecePlacementEffect, pieces: readonly PuzzlePiece[], pieceSize: number,
    sparks: Omit<SparkBurstOptions, 'onComplete'>, onComplete: () => void,
  ) {
    if (effect === 'Neon Ripple') {
      this.playNeonRipple(pieces.map(({ outline }) => outline.points), pieceSize, onComplete);
      return;
    }

    let remaining = pieces.length;
    const finishPiece = () => {
      remaining -= 1;
      if (remaining === 0) onComplete();
    };
    const pieceSparks = { ...sparks, onComplete: finishPiece };
    for (const { target, outline } of pieces) {
      if (effect === 'Classic') this.playSettle(outline, target, finishPiece);
      else this.playSparkBurst([outline.points], pieceSize, pieceSparks);
    }
  }

  private playArtworkBorder(
    effect: PiecePlacementEffect, frame: Bounds, pieceSize: number, sparkSizeMultiplier: number, onComplete: () => void,
  ) {
    const { width, height } = frame;
    const points = [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
    if (effect === 'Classic') {
      const expansion = 1 + 0.12 * pieceSize / Math.max(width, height);
      this.playSettle({ frame, points }, frame.center, onComplete, expansion, 1);
    } else if (effect === 'Spark Burst') {
      this.playSparkBurst([points], pieceSize, { count: 72, sizeMultiplier: sparkSizeMultiplier, onComplete });
    } else {
      this.playNeonRipple([points], pieceSize, onComplete);
    }
  }

  private playSettle(
    { frame, points }: Pick<PuzzlePiece['outline'], 'frame' | 'points'>,
    target: Point, onComplete?: () => void, expansion = 1.12, resolution?: number,
  ) {
    const pulse = drawEffectImage(this.scene, frame, highlightPadding, target, (context) => {
      drawPlacementHighlight(context, [points]);
    }, resolution).setName('Placement settle highlight');
    const settledScale = pulse.scale;
    pulse.setScale(settledScale * expansion);
    this.animate({
      targets: pulse,
      scale: { value: settledScale, duration: 190, ease: 'Back.Out' },
      alpha: { value: 0, duration: 340, ease: 'Sine.In' },
    }, onComplete);
  }

  private playEdgeFade(outlines: readonly (readonly Point[])[]) {
    const bounds = Bounds.around(outlines.flat());
    const highlight = drawEffectImage(this.scene, bounds, highlightPadding, bounds.center, (context) => {
      drawPlacementHighlight(context, outlines);
    }).setName('Placement edge highlight');
    this.animate({ targets: highlight, alpha: 0, duration: 380, ease: 'Sine.In' });
  }

  private playSparkBurst(
    outlines: readonly (readonly Point[])[], pieceSize: number,
    { count = Math.min(72, 24 * outlines.length), sizeMultiplier = 1, onComplete }: SparkBurstOptions = {},
  ) {
    const segments = outlines.flatMap(cutSegments).filter(({ length }) => length > 0);
    if (segments.length === 0) {
      onComplete?.();
      return;
    }
    const perimeter = segments.reduce((sum, { length }) => sum + length, 0);
    const sparkRadius = baseSparkRadius(pieceSize) * sizeMultiplier;
    const sparkReach = Math.max(12, pieceSize * 0.28);
    let segmentIndex = 0;
    let segmentStart = 0;
    for (let index = 0; index < count; index += 1) {
      // Jitter the position within each slice of the perimeter so the sparks don't all cluster.
      const distance = perimeter * (index + Math.random()) / count;
      while (segmentIndex < segments.length - 1 && distance >= segmentStart + segments[segmentIndex].length) {
        segmentStart += segments[segmentIndex].length;
        segmentIndex += 1;
      }
      const { start, dx, dy, length, outward } = segments[segmentIndex];
      const along = (distance - segmentStart) / length;
      this.playSpark({ x: start.x + dx * along, y: start.y + dy * along }, outward, sparkRadius, sparkReach,
        sparkColors[index % sparkColors.length], index === count - 1 ? onComplete : undefined);
    }
  }

  private playSpark(origin: Point, outward: Point, sparkRadius: number, sparkReach: number, color: number, onComplete?: () => void) {
    const size = sparkRadius * (0.65 + Math.random() * 0.5);
    const reach = sparkReach * (0.5 + Math.random());
    const rotation = Math.random() * 2 * Math.PI;
    const spin = (Math.random() < 0.5 ? -1 : 1) * (0.6 + Math.random() * 2);
    const spark = this.scene.add.graphics(origin).setName('Placement spark burst').setRotation(rotation);
    drawSpark(spark, size, color);
    this.animate({
      targets: spark, x: origin.x + outward.x * reach, y: origin.y + outward.y * reach,
      rotation: { value: rotation + spin, ease: 'Linear' },
      alpha: { value: 0, ease: 'Cubic.In' }, duration: 470, ease: 'Cubic.Out',
    }, onComplete);
  }

  private playNeonRipple(outlines: readonly (readonly Point[])[], pieceSize: number, onComplete?: () => void) {
    const contours = outlines.map((points) => ({
      points, offsets: rippleOffsets(points), path: points.map((point) => new Phaser.Math.Vector2(point)),
    }));
    const reach = Math.min(20, pieceSize * 0.16);
    const rings = [
      { color: 0x54f9ff, core: 0xe2ffff, distance: reach, duration: 450 },
      { color: 0xe56aff, core: 0xffe2fc, distance: reach * 0.55, duration: 560 },
    ];
    for (const [index, { color, core, distance, duration }] of rings.entries()) {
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
      }, index === rings.length - 1 ? onComplete : undefined);
    }
  }

  private animate(
    animation: Phaser.Types.Tweens.TweenBuilderConfig & { targets: Phaser.GameObjects.GameObject }, onComplete?: () => void,
  ) {
    const object = animation.targets;
    this.boardLayer.add(object);
    const tween = this.scene.tweens.add({
      ...animation,
      onComplete: () => {
        this.active.delete(object);
        object.destroy();
        onComplete?.();
      },
    });
    this.active.set(object, tween);
  }
}
