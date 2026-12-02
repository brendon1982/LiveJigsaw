import Phaser from 'phaser';
import type { LandingArtwork } from '../../landingArtwork/catalog';
import type { UIScene } from '../components/button';
import { captureImageArtwork, makePreviewCornerCutout } from './PuzzlePickerCard';
import { previewImagesFor } from './previewImages';
import { licenseCreditLines } from '../dialogs/creditText';
import { setArtworkBannerTexture, showArtworkDetails } from '../dialogs/puzzleDetailsDialog';

export function showLandingArtworkDetails(scene: UIScene, title: string, entry: LandingArtwork, onClose: () => void) {
  const artwork = makeLandingArtworkBanner(scene, entry);
  const { name, artistUrl, sourceUrl, license } = entry.attribution;
  return showArtworkDetails(scene, artwork, onClose, {
    title, credits: [name, artistUrl, sourceUrl, ...licenseCreditLines(license)],
  });
}

function makeLandingArtworkBanner(scene: UIScene, { image, banner, focus }: LandingArtwork) {
  const cutout = makePreviewCornerCutout(scene);
  const artwork = scene.add.image(0, 0, '__DEFAULT');
  const images = previewImagesFor(scene);
  let preview: Phaser.GameObjects.RenderTexture | undefined;
  const showImage = (key: string, cropFocus?: LandingArtwork['focus']) => {
    const next = captureImageArtwork(scene, key, cutout, cropFocus).removeFromDisplayList();
    setArtworkBannerTexture(scene, artwork, next.texture);
    preview?.destroy();
    preview = next;
  };
  artwork.once(Phaser.GameObjects.Events.DESTROY, () => {
    preview?.destroy();
    scene.textures.remove(cutout);
  });
  if (banner) {
    if (!scene.textures.exists(banner.key) && images.use(image)) showImage(image.key);
    images.drawWhenReady(banner, artwork, () => showImage(banner.key, focus));
  } else {
    images.drawWhenReady(image, artwork, () => showImage(image.key));
  }
  return artwork;
}