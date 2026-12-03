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
import scepterOfTheCelestialGuardianOgg from './1 - Scepter of the Celestial Guardian.ogg?no-inline';
import windsOfDestinyOgg from './2 - Winds of Destiny.ogg?no-inline';
import aegisOfTheEverlastingOgg from './3 - Aegis of the Everlasting.ogg?no-inline';
import theRedMoonOgg from './4 - The Red Moon.ogg?no-inline';
import harmonyOfTheAstralSpiresOgg from './5 - Harmony of the Astral Spires.ogg?no-inline';
import eclipsedHorizonsOgg from './6 - Eclipsed Horizons.ogg?no-inline';
import dungeonsOfDesolationOgg from './7 - Dungeons of Desolation.ogg?no-inline';
import thePhoenixsFlightOgg from "./8 - The Phoenix's Flight.ogg?no-inline";
import crimsonSkiesOgg from './9 - Crimson Skies.ogg?no-inline';
import fablesFromTheForgottenRealmOgg from './10 - Fables from the Forgotten Realm.ogg?no-inline';
import whirlwindWaltzOgg from './11 - Whirlwind Waltz.ogg?no-inline';
import talesOfTheCrystalSanctumOgg from './12 - Tales of the Crystal Sanctum.ogg?no-inline';
import oraclesResonanceOgg from "./13 - Oracle's Resonance.ogg?no-inline";
import aurelianOvertureOgg from './14 - Aurelian Overture.ogg?no-inline';
import crestfallenKingdomOgg from './15 - Crestfallen Kingdom.ogg?no-inline';
import lostInTheLabyrinthOgg from './16 - Lost in the Labyrinth.ogg?no-inline';
import mysteriesOfTheMoonstoneCitadelOgg from './17 - Mysteries of the Moonstone Citadel.ogg?no-inline';
import sorrowsOfTheShatteredCrownOgg from './18 - Sorrows of the Shattered Crown.ogg?no-inline';
import chronicleOfTheCrystalThronesOgg from './19 - Chronicle of the Crystal Thrones.ogg?no-inline';
import bardsBalladOgg from "./20 - Bard's Ballad.ogg?no-inline";

export const openWorldAmbientMusicPack: MusicAlbum = {
  id: 'open-world-ambient-music-pack',
  title: 'Open World Ambient Music Pack',
  sourceUrl: 'https://alkakrab.itch.io/20-open-world-ambient-game-tracks',
  license: assetLicenses.alkakrab,
  tracks: [
    { id: 'scepter-of-the-celestial-guardian', title: 'Scepter of the Celestial Guardian', audioUrls: [scepterOfTheCelestialGuardianOgg, scepterOfTheCelestialGuardian] },
    { id: 'winds-of-destiny', title: 'Winds of Destiny', audioUrls: [windsOfDestinyOgg, windsOfDestiny] },
    { id: 'aegis-of-the-everlasting', title: 'Aegis of the Everlasting', audioUrls: [aegisOfTheEverlastingOgg, aegisOfTheEverlasting] },
    { id: 'the-red-moon', title: 'The Red Moon', audioUrls: [theRedMoonOgg, theRedMoon] },
    { id: 'harmony-of-the-astral-spires', title: 'Harmony of the Astral Spires', audioUrls: [harmonyOfTheAstralSpiresOgg, harmonyOfTheAstralSpires] },
    { id: 'eclipsed-horizons', title: 'Eclipsed Horizons', audioUrls: [eclipsedHorizonsOgg, eclipsedHorizons] },
    { id: 'dungeons-of-desolation', title: 'Dungeons of Desolation', audioUrls: [dungeonsOfDesolationOgg, dungeonsOfDesolation] },
    { id: 'the-phoenixs-flight', title: "The Phoenix's Flight", audioUrls: [thePhoenixsFlightOgg, thePhoenixsFlight] },
    { id: 'crimson-skies', title: 'Crimson Skies', audioUrls: [crimsonSkiesOgg, crimsonSkies] },
    { id: 'fables-from-the-forgotten-realm', title: 'Fables from the Forgotten Realm', audioUrls: [fablesFromTheForgottenRealmOgg, fablesFromTheForgottenRealm] },
    { id: 'whirlwind-waltz', title: 'Whirlwind Waltz', audioUrls: [whirlwindWaltzOgg, whirlwindWaltz] },
    { id: 'tales-of-the-crystal-sanctum', title: 'Tales of the Crystal Sanctum', audioUrls: [talesOfTheCrystalSanctumOgg, talesOfTheCrystalSanctum] },
    { id: 'oracles-resonance', title: "Oracle's Resonance", audioUrls: [oraclesResonanceOgg, oraclesResonance] },
    { id: 'aurelian-overture', title: 'Aurelian Overture', audioUrls: [aurelianOvertureOgg, aurelianOverture] },
    { id: 'crestfallen-kingdom', title: 'Crestfallen Kingdom', audioUrls: [crestfallenKingdomOgg, crestfallenKingdom] },
    { id: 'lost-in-the-labyrinth', title: 'Lost in the Labyrinth', audioUrls: [lostInTheLabyrinthOgg, lostInTheLabyrinth] },
    { id: 'mysteries-of-the-moonstone-citadel', title: 'Mysteries of the Moonstone Citadel', audioUrls: [mysteriesOfTheMoonstoneCitadelOgg, mysteriesOfTheMoonstoneCitadel] },
    { id: 'sorrows-of-the-shattered-crown', title: 'Sorrows of the Shattered Crown', audioUrls: [sorrowsOfTheShatteredCrownOgg, sorrowsOfTheShatteredCrown] },
    { id: 'chronicle-of-the-crystal-thrones', title: 'Chronicle of the Crystal Thrones', audioUrls: [chronicleOfTheCrystalThronesOgg, chronicleOfTheCrystalThrones] },
    { id: 'bards-ballad', title: "Bard's Ballad", audioUrls: [bardsBalladOgg, bardsBallad] },
  ],
};