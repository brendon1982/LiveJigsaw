import { assetLicenses } from '../../licenses/licenseCatalog';
import { staticImageSource } from '../staticImageSource';
import artworkUrl from './artwork.png';
import previewUrl from './preview.jpg';

export const adventCalendarSource = staticImageSource({
  sceneKey: 'AdventCalendar',
  title: 'Advent Calendar',
  tags: { theme: 'Christmas', type: 'Flat Illustration' },
  attribution: {
    license: assetLicenses.unsplashPlus,
    name: 'barsrsind',
    sourceUrl: 'https://unsplash.com/illustrations/christmas-advent-calendar-with-numbered-gift-boxes-nQ9KZuLm4-w',
    artistUrl: 'https://unsplash.com/@barsrsind/illustrations',
  },
  artworkKey: 'advent-calendar',
  artworkUrl,
  artworkSize: { width: 2000, height: 1600 },
  previewUrl,
});