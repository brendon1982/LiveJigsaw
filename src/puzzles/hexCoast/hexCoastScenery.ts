import { samplePlacement } from '../procgen/samplePlacement.ts';
import { pickRandom, randomInt, type Random } from '../procgen/random.ts';
import type { CoastTile } from './hexCoastLayout.ts';

type ScenerySprite = { sheet: 'details' | 'trees'; frame: string; scale: number };
type Placement = ScenerySprite & { x: number; y: number; radius: number };

const flowers = ['flowerBlue', 'flowerGreen', 'flowerRed', 'flowerWhite', 'flowerYellow'];
const grasses = ['bushAutumn', 'bushDirt', 'bushGrass', 'bushMagic', 'bushSand', 'bushSnow'];
const boulders = ['smallRockDirt', 'smallRockGrass', 'smallRockSnow', 'smallRockStone'];
const hills = ['hillAutumn', 'hillDirt', 'hillGrass', 'hillMagic', 'hillSand', 'hillSnow'];

export function scatterHexScenery({ biome, wooded }: Pick<CoastTile, 'biome' | 'wooded'>, random: Random) {
  const placements: Placement[] = [];
  if (biome === 'water') return placements;
  function place(sprite: ScenerySprite, radius: number) {
    const position = samplePlacement(16, () => {
      const x = (random() - 0.5) * 56;
      const y = (random() - 0.5) * 56;
      // The ground face runs 32px from its center to the side and to either tip.
      // Inset the footprint from those edges, including the sloped sides.
      const sideReach = Math.abs(x) + radius;
      const tipReach = Math.abs(y) + radius * 0.6 + sideReach / 2;
      if (sideReach > 29 || tipReach > 29) return;
      const overlaps = placements.some((other) => {
        const distance = Math.hypot(x - other.x, (y - other.y) * 1.35);
        return distance < radius + other.radius;
      });
      if (!overlaps) return { x, y };
    });
    if (position) placements.push({ ...sprite, ...position, radius });
  }

  const meadow = biome === 'grass' || biome === 'autumn';
  const exposed = biome === 'rock' || biome === 'snow';
  const trees = wooded ? randomInt(random, 0, 4) : random() < (meadow ? 0.13 : 0.09) ? 1 : 0;
  for (let index = 0; index < trees; index += 1) {
    const season = biome === 'autumn' ? 'Autumn' : exposed ? 'Blue' : 'Green';
    const frame = biome === 'sand' ? pickRandom(random, ['treeCactus_1', 'treeCactus_2', 'treeCactus_3'])
      : `${pickRandom(random, ['pine', 'tree'])}${season}_${pickRandom(random, ['high', 'mid', 'low'])}`;
    const scale = 0.34 + random() * 0.24;
    place({ sheet: 'trees', frame, scale }, 5 + scale * 7);
  }

  const rocks = random() < (exposed ? 0.86 : 0.24) ? randomInt(random, 1, 2) : 0;
  for (let index = 0; index < rocks; index += 1) {
    const scale = 0.60 + random() * 0.29;
    place({ sheet: 'details', frame: pickRandom(random, boulders), scale }, 7 + scale * 4);
  }
  if (random() < (exposed ? 0.20 : 0.10)) {
    const scale = 0.65 + random() * 0.22;
    place({ sheet: 'details', frame: pickRandom(random, hills), scale }, 8 + scale * 4);
  }

  const groundCover = random() < (meadow ? 0.83 : 0.45) ? randomInt(random, 1, meadow ? 5 : 3) : 0;
  for (let index = 0; index < groundCover; index += 1) {
    const flowering = random() < 0.58;
    const scale = 0.62 + random() * 0.37;
    place({ sheet: 'details', frame: pickRandom(random, flowering ? flowers : grasses), scale }, flowering ? 3.5 : 5);
  }
  return placements;
}
