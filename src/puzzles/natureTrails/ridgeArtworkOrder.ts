import { ridgeFrameAnchors } from './assets/ridgeFrameAnchors.ts';
import { projectRidge, ridgeGrassFrame, ridgePointKey, ridgeProjection } from './ridgeModules.ts';
import type { RidgeLayer, RidgePlacement, RidgePoint } from './ridgeModules.ts';

const layers: Record<RidgeLayer, number> = {
  underlay: 0, cliff: 1, clearingBed: 2, cascade: 3, terrain: 4, ledge: 5, cliffMoss: 5, slope: 6, bridge: 7, cropBed: 8, prop: 9,
};

export function orderRidgeArtwork(placements: readonly RidgePlacement[]) {
  const mossSite = (art: RidgePlacement, frame: string) => `${ridgePointKey(art)}:${art.elevation}:${frame}`;
  const moss = new Map<string, RidgePlacement>();
  const ordered = placements.filter(art => {
    if (art.layer !== 'cliffMoss') return true;
    moss.set(mossSite(art, art.frame), art);
    return false;
  }).sort((a, b) => Number(b.layer === 'underlay') - Number(a.layer === 'underlay') ||
    artworkDiagonal(a) - artworkDiagonal(b) || layers[a.layer] - layers[b.layer] ||
    a.elevation - b.elevation || propGroundDepth(a) - propGroundDepth(b) ||
    Number(isDoubleLedge(b)) - Number(isDoubleLedge(a)) || a.column - b.column || ledgeSide(a) - ledgeSide(b));
  const ground = drawClearingBackingsBeforeDirt(ordered);
  const scenery = drawSceneryInFrontOfCliffs(drawGrassBeforeScenery(ground));
  if (!moss.size) return scenery;
  return scenery.flatMap(art => {
    const rim = ridgeFrontRim(art);
    const hangingMoss = rim && moss.get(mossSite(art, rim.mossFrame));
    return hangingMoss ? [art, hangingMoss] : [art];
  });
}

function drawClearingBackingsBeforeDirt(ordered: readonly RidgePlacement[]) {
  const backings = new Map<string, RidgePlacement>();
  const supports = new Map<string, RidgePlacement[]>();
  const site = (at: RidgePoint, elevation: number) => `${ridgePointKey(at)}:${elevation}`;
  for (const art of ordered) {
    if (art.layer === 'clearingBed') backings.set(site(art, art.elevation), art);
    if (art.layer === 'cliff') {
      const id = ridgePointKey(art);
      const stack = supports.get(id) ?? [];
      stack.push(art);
      supports.set(id, stack);
    }
  }
  if (!backings.size) return ordered;

  const drawn = new Set<RidgePlacement>();
  const result: RidgePlacement[] = [];
  const draw = (art: RidgePlacement) => {
    if (drawn.has(art)) return;
    drawn.add(art);
    result.push(art);
  };
  for (const art of ordered) {
    if (art.layer === 'terrain' && backings.has(site(art, art.elevation))) {
      // Adjacent diamonds (including their tips) overlap the recessed dirt artwork.
      for (let row = art.row - 1; row <= art.row + 1; row++) {
        for (let column = art.column - 1; column <= art.column + 1; column++) {
          const neighbor = { column, row };
          const backing = backings.get(site(neighbor, art.elevation));
          if (!backing || drawn.has(backing)) continue;
          for (const support of supports.get(ridgePointKey(neighbor)) ?? []) draw(support);
          draw(backing);
        }
      }
    }
    draw(art);
  }
  return result;
}

function drawGrassBeforeScenery(ordered: readonly RidgePlacement[]) {
  const site = (at: RidgePoint, elevation: number) => `${ridgePointKey(at)}:${elevation}`;
  const caps = new Map<string, RidgePlacement>();
  const supports = new Map<string, RidgePlacement[]>();
  for (const art of ordered) {
    if (art.layer === 'terrain' && art.frame === ridgeGrassFrame) caps.set(site(art, art.elevation), art);
    if (art.layer === 'cliff') {
      const id = ridgePointKey(art);
      const stack = supports.get(id) ?? [];
      stack.push(art);
      supports.set(id, stack);
    }
  }

  const drawn = new Set<RidgePlacement>();
  const result: RidgePlacement[] = [];
  const draw = (art: RidgePlacement) => {
    if (drawn.has(art)) return;
    drawn.add(art);
    result.push(art);
  };
  for (const art of ordered) {
    if (art.layer === 'cropBed' || (art.layer === 'prop' && art.scatter)) {
      // A flat neighbor on the same terrace is just ground, not a foreground occluder.
      for (let row = art.row - 1; row <= art.row + 1; row++) {
        for (let column = art.column - 1; column <= art.column + 1; column++) {
          const at = { column, row };
          const cap = caps.get(site(at, art.elevation));
          if (!cap || drawn.has(cap) || !overlapsGrass(art, cap)) continue;
          for (const support of supports.get(ridgePointKey(at)) ?? []) {
            if (support.elevation < cap.elevation) draw(support);
          }
          draw(cap);
        }
      }
    }
    draw(art);
  }
  return result;
}

function overlapsGrass(art: RidgePlacement, grass: RidgePlacement) {
  const bounds = artworkBounds(art);
  if (!bounds) return false;
  const tile = projectRidge(grass, grass.elevation);
  const gapX = Math.max(0, bounds.left - tile.x, tile.x - bounds.right);
  const gapY = Math.max(0, bounds.top - tile.y, tile.y - bounds.bottom);
  const { halfWidth, halfHeight } = ridgeProjection;
  return gapX / halfWidth + gapY / halfHeight <= 1 + 1 / halfHeight;
}

function drawSceneryInFrontOfCliffs(ordered: RidgePlacement[]) {
  const cliffs = ordered.flatMap((art, index) => {
    if (art.layer !== 'ledge') return [];
    const face = /^(?:derived_double_)?cliff_(?:(corner(?:Inner)?)(?:Top)?_|top_)?(?:rock|stone)_(SE|SW)$/.exec(art.frame);
    if (!face || (face[1] && face[2] !== 'SE')) return [];
    const bounds = artworkBounds(art);
    return bounds ? [{ art, index, bounds, shape: face[1], facing: face[2] }] : [];
  });
  if (!cliffs.length) return ordered;

  const delayed = new Map<number, RidgePlacement[]>();
  const lastPropSlot = new Map<number, number>();
  const result: RidgePlacement[] = [];
  for (const [index, art] of ordered.entries()) {
    let slot = index;
    if (art.layer === 'prop') {
      // Keep scenery on each terrace back to front even when a cliff delays one prop.
      slot = Math.max(slot, lastPropSlot.get(art.elevation) ?? index);
      const bounds = artworkBounds(art);
      if (bounds) {
        for (const cliff of cliffs) {
          if (cliff.index <= slot || cliff.art.elevation !== art.elevation) continue;
          if (bounds.left >= cliff.bounds.right || bounds.right <= cliff.bounds.left ||
              bounds.top >= cliff.bounds.bottom || bounds.bottom <= cliff.bounds.top) continue;
          if (isInFrontOfCliff(art, cliff.art, cliff.shape, cliff.facing)) slot = cliff.index;
        }
      }
      lastPropSlot.set(art.elevation, slot);
    }
    if (slot > index) {
      const props = delayed.get(slot) ?? [];
      props.push(art);
      delayed.set(slot, props);
    } else {
      result.push(art, ...(delayed.get(index) ?? []));
    }
  }
  return result;
}

function isInFrontOfCliff(prop: RidgePlacement, cliff: RidgePlacement, shape: string | undefined, facing: string) {
  const { halfWidth, halfHeight } = ridgeProjection;
  const root = projectRidge(prop, prop.elevation);
  const receivingTile = projectRidge(cliff, cliff.elevation);
  const sideways = root.x + (prop.scatter?.x ?? 0) - receivingTile.x;
  // Front cliff feet meet at the back vertex of the receiving tile.
  const run = shape === 'corner' ? -Math.abs(sideways) : shape === 'cornerInner' ? Math.abs(sideways)
    : Math.max(0, facing === 'SE' ? -sideways : sideways);
  const cliffFoot = receivingTile.y - halfHeight + Math.max(-1, Math.min(run / halfWidth, 1)) * halfHeight;
  return root.y + (prop.scatter?.y ?? 0) > cliffFoot;
}

function artworkBounds(art: RidgePlacement) {
  const anchor = ridgeFrameAnchors[art.frame as keyof typeof ridgeFrameAnchors];
  if (!anchor) return;
  const { x, y, scale } = art.scatter ?? { x: 0, y: 0, scale: 1 };
  const center = projectRidge(art, art.elevation);
  const left = center.x + x - anchor.x * scale;
  const top = center.y + y - anchor.y * scale;
  return { left, top, right: left + anchor.width * scale, bottom: top + anchor.height * scale };
}

function artworkDiagonal(art: RidgePlacement) {
  const diagonal = art.column + art.row;
  return art.layer === 'prop' ? Math.round(diagonal + (art.scatter?.y ?? 0) / ridgeProjection.halfHeight) : diagonal;
}

function propGroundDepth(art: RidgePlacement) {
  if (art.layer !== 'prop') return 0;
  const diagonal = art.column + art.row;
  const fence = /^fence_(?:simple|gate)_(NE|NW|SE|SW)$/.exec(art.frame);
  if (fence) {
    // A fence sits halfway between the tile center and its back or front vertex.
    return diagonal + (fence[1] === 'NE' || fence[1] === 'NW' ? -0.5 : 0.5);
  }
  return diagonal + (art.scatter?.y ?? 0) / ridgeProjection.halfHeight;
}

function isDoubleLedge(art: RidgePlacement) {
  return art.layer === 'ledge' && art.frame.startsWith('derived_double_');
}

export function ridgeFrontRim(art: RidgePlacement) {
  if (art.layer !== 'ledge' || art.trimCliffRim) return;
  const rim = /^(derived_double_)?cliff_top_(?:rock|stone)_(SE|SW)$/.exec(art.frame);
  if (!rim) return;
  const facing = rim[2] === 'SE' ? 'SE' : 'SW';
  const mossFrame = `hanging_moss_${facing}`;
  return { facing, mossFrame, doubleHeight: Boolean(rim[1]) } as const;
}

function ledgeSide(art: RidgePlacement) {
  if (art.layer !== 'ledge') return 0;
  if (art.frame.startsWith('cliff_steps')) return 3;
  // Put the front corner cap over the ends of both straight faces.
  if (/^cliff_cornerTop_\w+_SE$/.test(art.frame)) return 2;
  // When two banks share a receiving tile, paint its right-hand face over the left-hand face.
  return art.frame.endsWith('_SW') || art.frame.endsWith('_NW') ? 1 : 0;
}
