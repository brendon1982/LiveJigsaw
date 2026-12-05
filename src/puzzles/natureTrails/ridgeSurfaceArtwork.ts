import { seededRandom } from '../../domain/seededRandom.ts';
import { ridgeNeighbor, ridgePointKey, ridgeDirections, ridgeTileVariants } from './ridgeModules.ts';
import type { RidgeCell, RidgePoint, RidgeTile } from './ridgeModules.ts';

type Site = RidgePoint & RidgeCell;

function weightedTile(tiles: RidgeTile[], random: () => number) {
  let roll = random() * tiles.reduce((sum, tile) => sum + tile.weight, 0);
  for (const tile of tiles) {
    roll -= tile.weight;
    if (roll < 0) return tile;
  }
  return tiles[tiles.length - 1];
}

export function selectRidgeTiles(sites: readonly Site[], reserved: ReadonlySet<string>, seed: number) {
  const random = seededRandom(seed);
  const byPoint = new Map(sites.map(site => [ridgePointKey(site), site]));
  const choices = sites.map((site, index) => ({ site, index, variants: ridgeTileVariants(site), priority: random() }));
  const selected = choices.map(({ variants }) => variants[0]);
  const transitions = choices.filter(({ site, variants }) =>
    variants.length > 1 && !reserved.has(ridgePointKey(site)) &&
    (site.ground !== 'grass' || site.slope || ridgeDirections.some(direction => {
      const neighbor = byPoint.get(ridgePointKey(ridgeNeighbor(site, direction)));
      return neighbor && (neighbor.elevation !== site.elevation || neighbor.ground !== 'grass');
    })));
  // Board edits validate the joins. Every variant of a cell has the same edge profile.
  // Keep the original draw order so seeded artwork stays stable.
  transitions.sort((a, b) => a.variants.length - b.variants.length || a.priority - b.priority);
  for (const { index, variants } of transitions) selected[index] = weightedTile(variants, random);
  return selected;
}
