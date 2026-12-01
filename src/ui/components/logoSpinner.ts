import Phaser from 'phaser';
import { styleWithTheme } from './theme';

function sampleContour(path: SVGPathElement, viewBox: DOMRect) {
  const length = path.getTotalLength();
  const steps = Math.ceil(length / 2);
  const scale = 64 / viewBox.width;
  const centerX = viewBox.x + viewBox.width / 2;
  const centerY = viewBox.y + viewBox.height / 2;
  return Array.from({ length: steps }, (_, step) => {
    const { x, y } = path.getPointAtLength(length * step / steps);
    return new Phaser.Math.Vector2((x - centerX) * scale, (y - centerY) * scale);
  });
}

function tracePulse(contour: Phaser.Math.Vector2[], progress: number) {
  const start = progress * contour.length;
  const end = start + 0.16 * contour.length;
  const pointAt = (step: number) => contour[step % contour.length];
  const interpolate = (step: number) => {
    const index = Math.floor(step);
    const from = pointAt(index);
    const to = pointAt(index + 1);
    const fraction = step - index;
    return from.clone().lerp(to, fraction);
  };
  const points = [interpolate(start)];
  for (let step = Math.floor(start) + 1; step < end; step++) points.push(pointAt(step));
  points.push(interpolate(end));
  return points;
}

export function makeLogoSpinner(scene: Phaser.Scene) {
  const geometry = document.querySelector<SVGSVGElement>('#logo-spinner-geometry')!;
  const viewBox = geometry.viewBox.baseVal;
  const outline = sampleContour(geometry.querySelector<SVGPathElement>('#logo-spinner-outline')!, viewBox);
  const cutout = sampleContour(geometry.querySelector<SVGPathElement>('#logo-spinner-cutout')!, viewBox);
  const spinner = scene.add.graphics();
  const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let progress = 0;
  let outlineColor: number;
  let pulseColor: number;
  const draw = () => {
    spinner.clear().lineStyle(2, outlineColor).strokePoints(outline, true).strokePoints(cutout, true);
    if (!animate) return;
    const pulse = tracePulse(outline, progress);
    spinner.lineStyle(2, pulseColor).strokePoints(pulse).fillStyle(pulseColor);
    for (const { x, y } of [pulse[0], pulse[pulse.length - 1]]) spinner.fillCircle(x, y, 1);
  };
  styleWithTheme(spinner, ({ border, primaryButton }) => {
    outlineColor = border;
    pulseColor = primaryButton;
    draw();
  });
  const tween = animate ? scene.tweens.addCounter({
    from: 0, to: 1, duration: 1400, repeat: -1,
    onUpdate: (tween) => {
      progress = tween.getValue() ?? 0;
      draw();
    },
  }) : undefined;
  const stop = () => tween?.stop();
  spinner.once('destroy', stop);
  return { spinner, stop };
}