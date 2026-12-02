import { assetLicenses } from '../../licenses/licenseCatalog';
import { staticImageSource } from '../staticImageSource';
import artworkUrl from './artwork.png';
import previewUrl from './preview.jpg';

export const santaFacesSource = staticImageSource({
  sceneKey: 'SantaFaces',
  title: 'Santa Faces',
  tags: { theme: 'Christmas', type: 'Flat Illustration' },
  attribution: {
    license: assetLicenses.unsplashPlus,
    name: 'barsrsind',
    sourceUrl: 'https://unsplash.com/illustrations/pattern-of-santa-claus-faces-on-green-background-axoMxommjZA',
    artistUrl: 'https://unsplash.com/@barsrsind/illustrations',
  },
  artworkKey: 'santa-faces',
  artworkUrl,
  artworkSize: { width: 2000, height: 1600 },
  previewUrl,
});