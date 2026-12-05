import { seededRandom } from '../../domain/seededRandom.ts';

export type Random = () => number;

export function seededRandomStream(seed: number, salt: number): Random {
  return seededRandom((seed ^ salt) >>> 0);
}

export function randomInt(random: Random, min: number, max: number) {
  return min + Math.floor(random() * (max - min + 1));
}

export function pickRandom<T>(random: Random, items: readonly T[]) {
  return items[randomInt(random, 0, items.length - 1)];
}

export function pickWeighted<T>(random: Random, items: readonly T[], weight: (item: T) => number): T | undefined {
  let roll = random() * items.reduce((total, item) => total + weight(item), 0);
  for (const item of items) {
    roll -= weight(item);
    if (roll < 0) return item;
  }
}
