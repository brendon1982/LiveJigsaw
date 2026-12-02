export type AssetLicense = Readonly<{
  name: string;
  urls: readonly string[];
}>;

export const assetLicenses = {
  kenney: {
    name: 'Kenney.nl CC0',
    urls: ['https://kenney.nl/support', 'https://creativecommons.org/publicdomain/zero/1.0/'],
  },
  unsplash: {
    name: 'Unsplash',
    urls: ['https://help.unsplash.com/en/collections/1463188-unsplash-license'],
  },
  unsplashPlus: {
    name: 'Unsplash+',
    urls: ['https://unsplash.com/plus/license'],
  },
  alkakrab: {
    name: 'Alkakrab Custom',
    urls: ['https://alkakrab.itch.io/20-open-world-ambient-game-tracks'],
  },
  craftpix: {
    name: 'Craftpix File Licenses',
    urls: ['https://craftpix.net/file-licenses/'],
  },
} satisfies Record<string, AssetLicense>;