import { staticImageSource } from '../staticImageSource';
import artworkUrl from './artwork.png';
import previewUrl from './preview.jpg';

export const vintageChristmasBaublesSource = staticImageSource({
  sceneKey: 'VintageChristmasBaubles',
  title: 'Vintage Christmas Baubles',
  tags: { theme: 'Christmas', type: 'Flat Illustration' },
  attribution: {
    name: 'barsrsind',
    description: 'Kindly supplied via email with permission to use in the game.',
    artistUrl: 'https://unsplash.com/@barsrsind/illustrations',
  },
  artworkKey: 'vintage-christmas-baubles',
  artworkUrl,
  artworkSize: { width: 2500, height: 2000 },
  previewUrl,
});
