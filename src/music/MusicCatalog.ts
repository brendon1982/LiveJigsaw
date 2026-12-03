import type { AssetLicense } from '../licenses/licenseCatalog';

export type MusicTrack = Readonly<{
  id: string;
  title: string;
  audioUrls: readonly string[];
}>;

export type MusicAlbum = Readonly<{
  id: string;
  title: string;
  sourceUrl?: string;
  credit?: string;
  license?: AssetLicense;
  tracks: readonly MusicTrack[];
}>;

export type MusicArtist = Readonly<{
  id: string;
  name: string;
  artistUrl?: string;
  albums: readonly MusicAlbum[];
}>;

export type MusicPlaylistEntry = Readonly<{
  artist: MusicArtist;
  album: MusicAlbum;
  track: MusicTrack;
}>;