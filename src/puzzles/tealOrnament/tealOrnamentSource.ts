import { assetLicenses } from '../../licenses/licenseCatalog';
import { staticImageSource } from '../staticImageSource';
import artworkUrl from './artwork.png';
import previewUrl from './preview.jpg';

export const tealOrnamentSource = staticImageSource({
  sceneKey: 'TealOrnament',
  title: 'Teal Ornament',
  tags: { theme: 'Christmas', type: 'Flat Illustration' },
  attribution: {
    license: assetLicenses.unsplashPlus,
    name: 'barsrsind',
    sourceUrl: 'https://unsplash.com/illustrations/teal-christmas-ornament-on-evergreen-branches-Qy-fdulED48',
    artistUrl: 'https://unsplash.com/@barsrsind/illustrations',
  },
  artworkKey: 'teal-ornament',
  artworkUrl,
  artworkSize: { width: 2000, height: 2500 },
  previewUrl,
});