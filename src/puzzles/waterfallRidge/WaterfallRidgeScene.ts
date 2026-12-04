import Phaser from 'phaser';
import type { Size } from '../../domain/geometry';
import { puzzleAnimationRates, type PuzzleSourceSceneData } from '../PuzzleSource';
import { ridgeFrameAnchors } from './assets/ridgeFrameAnchors';
import { generateWaterfallRidge } from './ridgeLayout';
import type { RidgeEffectAnchor, RidgeFraming, RidgeLayout } from './ridgeLayout';
import { projectRidge, ridgePointKey } from './ridgeModules';
import type { RidgePlacement } from './ridgeModules';

const atlasUrls = import.meta.glob<string>('./assets/ridge-*.{png,xml}', {
  eager: true, query: '?url&no-inline', import: 'default',
});
export const ridgeAtlasPageKey = (page: number) => `waterfall-ridge-atlas-${page}`;
type RidgeArtwork = Pick<RidgeLayout, 'placements' | 'framing'> & Partial<Pick<RidgeLayout, 'effects'>>;
type FrameAnchor = Readonly<{ page: number; x: number; y: number; width: number; height: number }>;
const frameAnchors: Readonly<Partial<Record<string, FrameAnchor>>> = ridgeFrameAnchors;
type FramedPlacement = Pick<RidgePlacement, 'frame' | 'tint' | 'trimCliffRim'> & {
  anchor: FrameAnchor; x: number; y: number; scale: number; rootLine?: number; effect?: RidgeEffectAnchor;
};
type GlintTrack = { x: number; y: number; distance: number };
type RidgeMotion = (elapsed: number) => void;
const effectSite = (at: Pick<RidgePlacement, 'column' | 'row' | 'elevation' | 'layer'>) =>
  `${ridgePointKey(at)}:${at.elevation}:${at.layer}`;

function buriedRootLine(frame: string) {
  const root = /^crop_(carrot|turnip)_(NE|SE|NW|SW)$/.exec(frame);
  if (!root) return;
  if (root[2].endsWith('W')) return 24;
  return root[1] === 'carrot' ? 28 : 29;
}

function visibleRidgeArtwork({ placements, framing, effects = [] }: RidgeArtwork, viewport: Size) {
  const visible: FramedPlacement[] = [];
  const effectsBySite = new Map(effects.map(effect => [effectSite(effect), effect]));
  for (const placement of placements) {
    const { frame, tint, elevation, scatter, trimCliffRim } = placement;
    const anchor = frameAnchors[frame];
    if (!anchor) throw new Error(`Missing Waterfall Ridge manifest frame: ${frame}`);
    const projected = projectRidge(placement, elevation);
    const x = framing.x + (projected.x + (scatter?.x ?? 0)) * framing.scale;
    const y = framing.y + (projected.y + (scatter?.y ?? 0)) * framing.scale;
    const scale = framing.scale * (scatter?.scale ?? 1);
    const rootLine = buriedRootLine(frame);
    const left = x - anchor.x * scale;
    const top = y - (rootLine ?? anchor.y) * scale;
    const right = left + anchor.width * scale;
    const bottom = top + (rootLine ?? anchor.height) * scale;
    if (right > 0 && bottom > 0 && left < viewport.width && top < viewport.height) {
      visible.push({ frame, tint, anchor, x, y, scale, rootLine, trimCliffRim, effect: effectsBySite.get(effectSite(placement)) });
    }
  }
  return visible;
}

function findGlintTrack(pixels: ImageData, falling: boolean): GlintTrack | undefined {
  const { width, height, data } = pixels;
  const along = falling ? height : width;
  const across = falling ? width : height;
  let best: GlintTrack | undefined;
  let bestScore = 0;
  // Leave a pixel around the highlight and sample only the atlas's opaque water colors.
  const isWater = (x: number, y: number) => {
    const pixel = (y * width + x) * 4;
    if (data[pixel + 3] !== 255) return false;
    const red = data[pixel], green = data[pixel + 1], blue = data[pixel + 2];
    const turquoise = green > 200 && green - red >= 48 && blue - red >= 48;
    const shadedFalls = falling && red <= 120 && green - red >= 39 && blue - red >= 46;
    return turquoise || shadedFalls;
  };
  for (let cross = 2; cross < across - 2; cross += 1) {
    let start = 0;
    for (let step = 0; step <= along; step += 1) {
      const wet = (offset: number) => falling ? isWater(cross + offset, step) : isWater(step, cross + offset);
      if (step < along && wet(-2) && wet(-1) && wet(0) && wet(1) && wet(2)) continue;
      const length = step - start;
      if (length >= 12) {
        const distance = Math.min(length - 8, falling ? 34 : 18);
        const midpoint = (start + step) / 2;
        const score = distance - Math.abs(cross - across / 2) * 0.15 - Math.abs(midpoint - along / 2) * 0.1;
        if (score > bestScore) {
          const origin = midpoint - distance / 2;
          best = falling ? { x: cross + 0.5, y: origin, distance } : { x: origin, y: cross + 0.5, distance };
          bestScore = score;
        }
      }
      start = step + 1;
    }
  }
  return best;
}

function readGlintTracks() {
  const tracks = new Map<string, GlintTrack | undefined>();
  const scratch = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  return (image: Phaser.GameObjects.Image, falling: boolean) => {
    const { name, cutX, cutY, cutWidth, cutHeight } = image.frame;
    if (scratch && !tracks.has(name)) {
      const source = image.texture.getSourceImage(name);
      if (source instanceof HTMLImageElement || source instanceof HTMLCanvasElement) {
        scratch.canvas.width = cutWidth;
        scratch.canvas.height = cutHeight;
        scratch.drawImage(source, cutX, cutY, cutWidth, cutHeight, 0, 0, cutWidth, cutHeight);
        tracks.set(name, findGlintTrack(scratch.getImageData(0, 0, cutWidth, cutHeight), falling));
      }
    }
    return tracks.get(name);
  };
}

export class WaterfallRidgeScene extends Phaser.Scene {
  static readonly key = 'WaterfallRidge';
  private artwork: FramedPlacement[] = [];
  private framing!: RidgeFraming;
  private pages: number[] = [];
  private readonly ownedAtlasKeys = new Set<string>();
  private motions: RidgeMotion[] = [];
  private elapsed = 0;
  private animationRate = 1;

  constructor() {
    super(WaterfallRidgeScene.key);
  }

  init(viewport: PuzzleSourceSceneData) {
    const layout = this.compose(viewport);
    this.elapsed = 0;
    this.animationRate = puzzleAnimationRates[viewport.animationSpeed];
    this.framing = layout.framing;
    this.artwork = visibleRidgeArtwork(layout, viewport);
    this.pages = [...new Set(this.artwork.map(({ anchor }) => anchor.page))];
  }

  protected compose(viewport: PuzzleSourceSceneData): RidgeArtwork {
    return generateWaterfallRidge(viewport, viewport.seed);
  }

  preload() {
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.releaseAtlasPages, this);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.releaseAtlasPages, this);
    for (const page of this.pages) {
      const key = ridgeAtlasPageKey(page);
      if (this.textures.exists(key)) continue;
      const image = atlasUrls[`./assets/ridge-${page}.png`];
      const xml = atlasUrls[`./assets/ridge-${page}.xml`];
      if (!image || !xml) throw new Error(`Missing Waterfall Ridge atlas files for page ${page}`);
      this.load.atlasXML(key, image, xml);
      this.ownedAtlasKeys.add(key);
    }
  }

  create(viewport: PuzzleSourceSceneData) {
    const keys = this.pages.map(ridgeAtlasPageKey);
    // Let the host handle loader failures rather than capturing partial artwork.
    if (keys.some(key => !this.textures.exists(key))) return;
    for (const key of keys) this.textures.get(key).setFilter(Phaser.Textures.FilterMode.LINEAR);
    this.drawRidge(viewport);
  }

  private drawRidge(viewport: Size) {
    this.add.rectangle(0, 0, viewport.width, viewport.height, 0x203e3b).setOrigin(0);
    const glintTrackFor = readGlintTracks();
    for (const placement of this.artwork) {
      const { frame, tint, anchor, x, y, scale, rootLine, trimCliffRim, effect } = placement;
      const texture = this.textures.get(ridgeAtlasPageKey(anchor.page));
      if (!texture.has(frame)) throw new Error(`Missing Waterfall Ridge frame ${frame} in atlas page ${anchor.page}`);
      const image = this.add.image(x, y, texture, frame)
        .setDisplayOrigin(anchor.x, rootLine ?? anchor.y)
        .setScale(scale);
      if (rootLine !== undefined) image.setCrop(0, 0, anchor.width, rootLine);
      else if (trimCliffRim === 'left') image.setCrop(anchor.x, 0, anchor.width - anchor.x, anchor.height);
      else if (trimCliffRim === 'right') image.setCrop(0, 0, anchor.x, anchor.height);
      if (tint !== undefined) image.setTint(tint);
      if (!effect) continue;
      const phase = Phaser.Math.Wrap(effect.column * 17 + effect.row * 31, 0, 37) / 37;
      if (effect.kind === 'leaves') {
        this.addLeafMotion(x, y, phase);
      } else {
        const falling = effect.layer === 'cascade';
        const track = glintTrackFor(image, falling);
        if (track) this.addWaterMotion(placement, track, falling, phase, effect.kind);
      }
    }
    for (const move of this.motions) move(0);
  }

  private addWaterMotion({ anchor, x, y }: FramedPlacement, track: GlintTrack, falling: boolean,
    phase: number, kind: 'water' | 'cascade') {
    const { scale } = this.framing;
    const startX = x + (track.x - anchor.x) * scale;
    const startY = y + (track.y - anchor.y) * scale;
    const glint = this.add.ellipse(startX, startY, falling ? 2 : 6, falling ? 6 : 2, 0xe3fff8)
      .setScale(scale).setName(`ridge-effect-${kind}`);
    const period = kind === 'cascade' ? 900 : 2100;
    this.motions.push(elapsed => {
      const progress = (elapsed / period + phase) % 1;
      const offset = progress * track.distance * scale;
      glint.setPosition(startX + (falling ? 0 : offset), startY + (falling ? offset : 0))
        .setAlpha(Math.sin(progress * Math.PI) * (falling ? 0.45 : 0.38));
    });
  }

  private addLeafMotion(x: number, y: number, phase: number) {
    const { scale } = this.framing;
    const leaf = this.add.ellipse(x, y, 5, 2.5, 0xf9db89).setScale(scale).setName('ridge-effect-leaves');
    this.motions.push(elapsed => {
      const progress = (elapsed / 4200 + phase) % 1;
      const flutter = Math.sin(progress * 4 * Math.PI);
      leaf.setPosition(x + (progress * 38 - 19) * scale, y + (progress * 12 - 14 + flutter * 4) * scale)
        .setRotation(flutter * 0.8).setAlpha(Math.sin(progress * Math.PI) * 0.64);
    });
  }

  update(_time: number, delta: number) {
    this.elapsed += delta * this.animationRate;
    for (const move of this.motions) move(this.elapsed);
  }

  private releaseAtlasPages() {
    this.events.off(Phaser.Scenes.Events.SHUTDOWN, this.releaseAtlasPages, this);
    this.events.off(Phaser.Scenes.Events.DESTROY, this.releaseAtlasPages, this);
    for (const key of this.ownedAtlasKeys) {
      if (this.textures.exists(key)) this.textures.remove(key);
    }
    this.ownedAtlasKeys.clear();
    this.motions = [];
    this.artwork = [];
    this.pages = [];
  }
}