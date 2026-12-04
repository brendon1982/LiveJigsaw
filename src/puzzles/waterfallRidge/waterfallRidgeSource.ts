import { puzzleCredits } from '../creditsCatalog';
import { imagePreview } from '../imagePreview';
import type { PuzzleSource } from '../PuzzleSource';
import { WaterfallRidgeScene } from './WaterfallRidgeScene';
import previewImage from './assets/preview.jpg';

export const waterfallRidgeSource: PuzzleSource = {
  title: 'Nature Trails',
  tags: { theme: 'Mountains', type: 'Procedural' },
  motion: 'Animated',
  attribution: puzzleCredits.kenney,
  maxViewport: { width: 1920, height: 1080 },
  scene: WaterfallRidgeScene,
  ...imagePreview('nature-trails-preview', previewImage),
};