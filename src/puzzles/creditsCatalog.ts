import { assetLicenses } from '../licenses/licenseCatalog';
import type { PuzzleAttribution } from './PuzzleSource';

export const puzzleCredits = {
  prototypeArtwork: {
    name: 'Me',
    description: 'Place holder art from the prototype. Left it in for fun.',
  },
  kenney: {
    name: 'Kenney',
    sourceUrl: 'https://kenney.nl/',
    license: assetLicenses.kenney,
  },
  craftpix: {
    name: 'Craftpix',
    sourceUrl: 'https://craftpix.net/',
    license: assetLicenses.craftpix,
  },
} as const satisfies Record<string, PuzzleAttribution>;