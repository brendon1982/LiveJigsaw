import { seededRandom } from '../../domain/seededRandom.ts';
import { ridgeDirections, ridgeEdgesJoin, ridgePointKey, ridgeStep, ridgeTileVariants } from './ridgeModules.ts';
import type { RidgeCell, RidgePoint, RidgeTile } from './ridgeModules.ts';

export type RidgeTransitionOptions = {
  operationBudget?: number;
  domainFilter?: (tile: RidgeTile, cell: RidgePoint) => boolean;
};

export type RidgeTransitionStatus = 'solved' | 'contradiction' | 'exhausted';
type Site = RidgePoint & RidgeCell;
type Domain = { index: number; tiles: RidgeTile[]; priority: number };

function weightedTile(tiles: RidgeTile[], random: () => number) {
  let roll = random() * tiles.reduce((sum, tile) => sum + tile.weight, 0);
  for (const tile of tiles) {
    roll -= tile.weight;
    if (roll < 0) return tile;
  }
  return tiles[tiles.length - 1];
}

export function solveRidgeTransitions(
  sites: Site[], reserved: ReadonlySet<string>, seed: number, options: RidgeTransitionOptions = {},
): { status: RidgeTransitionStatus; tiles: RidgeTile[] } {
  const variants = sites.map(ridgeTileVariants);
  const canonical = variants.map(([tile]) => tile);
  const indexes = new Map(sites.map((site, index) => [ridgePointKey(site), index]));
  const neighbors = sites.map(site => ridgeDirections.map(direction => {
    const step = ridgeStep(direction);
    return indexes.get(ridgePointKey({ column: site.column + step.column, row: site.row + step.row }));
  }));
  const eligible = sites.map((site, index) => variants[index].length > 1 && !reserved.has(ridgePointKey(site)) &&
    (site.ground !== 'grass' || site.slope || neighbors[index].some(neighbor => neighbor !== undefined &&
      (sites[neighbor].elevation !== site.elevation || sites[neighbor].ground !== 'grass'))));
  let remaining = options.operationBudget ?? sites.length * 256;

  for (let attempt = 0; attempt < 2; attempt++) {
    const random = seededRandom((seed + attempt) >>> 0);
    const domains: Domain[] = sites.map((site, index) => ({
      index, priority: random(), tiles: eligible[index]
        ? variants[index].filter(tile => options.domainFilter?.(tile, site) ?? true)
        : [canonical[index]],
    }));
    const transitions = domains.filter(domain => eligible[domain.index]);
    const boundary = new Set(transitions.flatMap(({ index }) => neighbors[index])
      .filter(index => index !== undefined && !eligible[index]));
    const queue = [...transitions, ...Array.from(boundary, index => domains[index!])];
    if (remaining <= 0) return { status: 'exhausted', tiles: canonical };
    if (transitions.some(domain => domain.tiles.length === 0)) continue;

    let contradiction = false;
    for (;;) {
      for (let cursor = 0; cursor < queue.length && !contradiction; cursor++) {
        const source = queue[cursor];
        for (const [edge, index] of neighbors[source.index].entries()) {
          if (index === undefined || (!eligible[index] && !eligible[source.index])) continue;
          const target = domains[index];
          const opposite = (edge + 2) % 4;
          const supported: RidgeTile[] = [];
          for (const tile of target.tiles) {
            for (const neighbor of source.tiles) {
              if (--remaining < 0) return { status: 'exhausted', tiles: canonical };
              if (!ridgeEdgesJoin(neighbor.edges[edge], tile.edges[opposite])) continue;
              supported.push(tile);
              break;
            }
          }
          if (supported.length === target.tiles.length) continue;
          target.tiles = supported;
          if (!supported.length) { contradiction = true; break; }
          queue.push(target);
        }
      }
      if (contradiction) break;
      queue.length = 0;
      let next: Domain | undefined;
      for (const domain of transitions) {
        if (--remaining < 0) return { status: 'exhausted', tiles: canonical };
        if (domain.tiles.length < 2) continue;
        if (!next || domain.tiles.length < next.tiles.length ||
            (domain.tiles.length === next.tiles.length && domain.priority < next.priority)) next = domain;
      }
      if (!next) return { status: 'solved', tiles: domains.map(({ tiles: [tile] }) => tile) };
      next.tiles = [weightedTile(next.tiles, random)];
      queue.push(next);
    }
  }
  return { status: 'contradiction', tiles: canonical };
}