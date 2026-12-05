import { staticImageSource } from '../staticImageSource';
import artworkUrl from './artwork.png';
import previewUrl from './preview.jpg';

export const vintageChristmasBaublesSource = staticImageSource({
  sceneKey: 'VintageChristmasBaubles',
  title: 'Vintage Christmas Baubles',
  tags: { theme: 'Christmas', type: 'Flat Illustration' },
  attribution: {
    name: 'barsrsind',
    description: 'The artist supplied this illustration and granted permission by email to use it in this game.',
    artistUrl: 'https://unsplash.com/@barsrsind/illustrations',
  },
  artworkKey: 'vintage-christmas-baubles',
  artworkUrl,
  artworkSize: { width: 2500, height: 2000 },
  previewUrl,
});
