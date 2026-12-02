import { assetLicenses } from '../../../licenses/licenseCatalog';
import type { MusicAlbum } from '../../MusicCatalog';
import scepterOfTheCelestialGuardian from './1 - Scepter of the Celestial Guardian.mp3?no-inline';
import windsOfDestiny from './2 - Winds of Destiny.mp3?no-inline';
import aegisOfTheEverlasting from './3 - Aegis of the Everlasting.mp3?no-inline';
import theRedMoon from './4 - The Red Moon.mp3?no-inline';
import harmonyOfTheAstralSpires from './5 - Harmony of the Astral Spires.mp3?no-inline';
import eclipsedHorizons from './6 - Eclipsed Horizons.mp3?no-inline';
import dungeonsOfDesolation from './7 - Dungeons of Desolation.mp3?no-inline';
import thePhoenixsFlight from "./8 - The Phoenix's Flight.mp3?no-inline";
import crimsonSkies from './9 - Crimson Skies.mp3?no-inline';
import fablesFromTheForgottenRealm from './10 - Fables from the Forgotten Realm.mp3?no-inline';
import whirlwindWaltz from './11 - Whirlwind Waltz.mp3?no-inline';
import talesOfTheCrystalSanctum from './12 - Tales of the Crystal Sanctum.mp3?no-inline';
import oraclesResonance from "./13 - Oracle's Resonance.mp3?no-inline";
import aurelianOverture from './14 - Aurelian Overture.mp3?no-inline';
import crestfallenKingdom from './15 - Crestfallen Kingdom.mp3?no-inline';
import lostInTheLabyrinth from './16 - Lost in the Labyrinth.mp3?no-inline';
import mysteriesOfTheMoonstoneCitadel from './17 - Mysteries of the Moonstone Citadel.mp3?no-inline';
import sorrowsOfTheShatteredCrown from './18 - Sorrows of the Shattered Crown.mp3?no-inline';
import chronicleOfTheCrystalThrones from './19 - Chronicle of the Crystal Thrones.mp3?no-inline';
import bardsBallad from "./20 - Bard's Ballad.mp3?no-inline";

export const openWorldAmbientMusicPack: MusicAlbum = {
  id: 'open-world-ambient-music-pack',
  title: 'Open World Ambient Music Pack',
  sourceUrl: 'https://alkakrab.itch.io/20-open-world-ambient-game-tracks',
  license: assetLicenses.alkakrab,
  tracks: [
    { id: 'scepter-of-the-celestial-guardian', title: 'Scepter of the Celestial Guardian', audioUrl: scepterOfTheCelestialGuardian },
    { id: 'winds-of-destiny', title: 'Winds of Destiny', audioUrl: windsOfDestiny },
    { id: 'aegis-of-the-everlasting', title: 'Aegis of the Everlasting', audioUrl: aegisOfTheEverlasting },
    { id: 'the-red-moon', title: 'The Red Moon', audioUrl: theRedMoon },
    { id: 'harmony-of-the-astral-spires', title: 'Harmony of the Astral Spires', audioUrl: harmonyOfTheAstralSpires },
    { id: 'eclipsed-horizons', title: 'Eclipsed Horizons', audioUrl: eclipsedHorizons },
    { id: 'dungeons-of-desolation', title: 'Dungeons of Desolation', audioUrl: dungeonsOfDesolation },
    { id: 'the-phoenixs-flight', title: "The Phoenix's Flight", audioUrl: thePhoenixsFlight },
    { id: 'crimson-skies', title: 'Crimson Skies', audioUrl: crimsonSkies },
    { id: 'fables-from-the-forgotten-realm', title: 'Fables from the Forgotten Realm', audioUrl: fablesFromTheForgottenRealm },
    { id: 'whirlwind-waltz', title: 'Whirlwind Waltz', audioUrl: whirlwindWaltz },
    { id: 'tales-of-the-crystal-sanctum', title: 'Tales of the Crystal Sanctum', audioUrl: talesOfTheCrystalSanctum },
    { id: 'oracles-resonance', title: "Oracle's Resonance", audioUrl: oraclesResonance },
    { id: 'aurelian-overture', title: 'Aurelian Overture', audioUrl: aurelianOverture },
    { id: 'crestfallen-kingdom', title: 'Crestfallen Kingdom', audioUrl: crestfallenKingdom },
    { id: 'lost-in-the-labyrinth', title: 'Lost in the Labyrinth', audioUrl: lostInTheLabyrinth },
    { id: 'mysteries-of-the-moonstone-citadel', title: 'Mysteries of the Moonstone Citadel', audioUrl: mysteriesOfTheMoonstoneCitadel },
    { id: 'sorrows-of-the-shattered-crown', title: 'Sorrows of the Shattered Crown', audioUrl: sorrowsOfTheShatteredCrown },
    { id: 'chronicle-of-the-crystal-thrones', title: 'Chronicle of the Crystal Thrones', audioUrl: chronicleOfTheCrystalThrones },
    { id: 'bards-ballad', title: "Bard's Ballad", audioUrl: bardsBallad },
  ],
};