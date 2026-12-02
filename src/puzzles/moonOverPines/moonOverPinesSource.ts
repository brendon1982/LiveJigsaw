import { assetLicenses } from '../../licenses/licenseCatalog';
import { staticImageSource } from '../staticImageSource';
import artworkUrl from './artwork.png';
import previewUrl from './preview.jpg';

export const moonOverPinesSource = staticImageSource({
  sceneKey: 'MoonOverPines',
  title: 'Moon over Pines',
  tags: { theme: 'Sky', type: 'Flat Illustration' },
  attribution: {
    license: assetLicenses.unsplashPlus,
    name: 'barsrsind',
    sourceUrl: 'https://unsplash.com/de/grafiken/halbmond-und-sterne-uber-kiefern-vle7_GzWP-E',
    artistUrl: 'https://unsplash.com/@barsrsind/illustrations',
  },
  artworkKey: 'moon-over-pines',
  artworkUrl,
  artworkSize: { width: 2000, height: 1600 },
  previewUrl,
});