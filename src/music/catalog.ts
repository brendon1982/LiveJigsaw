import { openWorldAmbientMusicPack } from './alkakrab/open-world-ambient-music-pack/openWorldAmbientMusicPack';
import type { MusicArtist, MusicPlaylistEntry } from './MusicCatalog';

export const musicArtists: readonly MusicArtist[] = [
  {
    id: 'alkakrab',
    name: 'AlkaKrab',
    artistUrl: 'https://alkakrab.itch.io/',
    albums: [openWorldAmbientMusicPack],
  },
];

export const musicPlaylist: readonly MusicPlaylistEntry[] = musicArtists.flatMap(artist =>
  artist.albums.flatMap(album => album.tracks.map(track => ({ artist, album, track }))),
);