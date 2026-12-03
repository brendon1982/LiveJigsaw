import Phaser from 'phaser';
import type { PuzzleRewardId } from '../../domain/puzzleRewards';
import type { AssetLicense } from '../../licenses/licenseCatalog';
import type { PuzzleAttribution, PuzzleSource } from '../../puzzles/PuzzleSource';
import { makeButtonLabel, type UIScene } from '../components/button';
import { makePuzzleRewardPiece, puzzleRewardPieces } from '../components/puzzleRewardPieces';
import { makePreview, makePreviewCornerCutout, maxPickerCardWidth, pickerCardCornerRadius, puzzleCardTags } from '../browse/PuzzlePickerCard';
import { previewImagesFor } from '../browse/previewImages';
import { licenseCreditLinks, makeCreditText, type CreditLine } from './creditText';
import { makeDialogSubheading } from './dialogSubheading';
import { pickerControlDepth, showPickerDialog } from './puzzleOptions';
import { makeScrollableDialogBody, wrapDialogText } from './scrollableDialogBody';
import { metadataTextStyle, palette } from '../components/theme';

export function artworkCreditLines(attribution?: PuzzleAttribution): CreditLine[] {
  if (!attribution) return [];
  const artist = attribution.name?.trim();
  const description = attribution.description?.trim();
  const sourceUrl = attribution.sourceUrl?.trim();
  const credits: CreditLine[] = [];
  if (artist) credits.push({ text: artist, url: attribution.artistUrl?.trim() });
  if (description) credits.push(description);
  if (sourceUrl) credits.push({ text: 'Source', url: sourceUrl });
  return credits;
}

export function makeDetailsArtwork(scene: UIScene, source: PuzzleSource) {
  const artwork = scene.add.image(0, 0, '__DEFAULT');
  const draw = () => {
    const cutout = makePreviewCornerCutout(scene);
    const preview = makePreview(scene, source, cutout).setVisible(false);
    setArtworkBannerTexture(scene, artwork, preview.texture);
    artwork.once('destroy', () => {
      preview.destroy();
      scene.textures.remove(cutout);
    });
  };
  const image = source.previewImage;
  if (image) previewImagesFor(scene).drawWhenReady(image, artwork, draw);
  else draw();
  return artwork;
}

export function showPuzzleDetails(
  scene: UIScene, source: PuzzleSource, status: string, artwork: Phaser.GameObjects.Image, onClose: () => void,
  rewards: readonly PuzzleRewardId[] = [],
) {
  return showArtworkDetails(scene, artwork, onClose, {
    title: source.title,
    subtitle: `${puzzleCardTags(source)} · ${source.motion}`,
    credits: artworkCreditLines(source.attribution),
    license: source.attribution?.license,
    status,
    rewards,
  });
}

export function showArtworkDetails(
  scene: UIScene, artwork: Phaser.GameObjects.Image, onClose: () => void,
  { title, subtitle, credits, license, status, rewards = [] }: {
    title: string; subtitle?: string; credits: readonly CreditLine[]; license?: AssetLicense; status?: string;
    rewards?: readonly PuzzleRewardId[];
  },
) {
  const header = makeArtworkHeader(scene, artwork);
  const content = scene.rexUI.add.sizer({ orientation: 'y', space: { item: 8 } });
  const labels: Phaser.GameObjects.Text[] = [];

  const addLabel = (label: Phaser.GameObjects.Text, top = 0) => {
    labels.push(label.setDepth(pickerControlDepth));
    content.add(label, { align: 'left', padding: { top } });
  };
  const addLine = (text: string, style: Phaser.Types.GameObjects.Text.TextStyle) =>
    addLabel(scene.add.text(0, 0, text, style));
  addLine(title, { fontFamily: 'system-ui', fontSize: '22px', fontStyle: 'bold', color: palette.text });
  if (subtitle) addLine(subtitle, { ...metadataTextStyle, color: palette.mutedText });
  if (status) addLine(status, { ...metadataTextStyle, color: palette.text });

  if (rewards.length) addLabel(makeDialogSubheading(scene, 'Earned material pieces'), 4);
  const rewardRows = rewards.map((id) => {
    const gap = 10;
    const piece = makePuzzleRewardPiece(scene, id, 30).setDepth(pickerControlDepth);
    const { name, requirement } = puzzleRewardPieces[id];
    const nameLabel = scene.add.text(0, 0, name, { ...metadataTextStyle, color: palette.text, fontStyle: 'bold' })
      .setDepth(pickerControlDepth);
    const requirementLabel = scene.add.text(0, 0, requirement, { ...metadataTextStyle, color: palette.mutedText })
      .setDepth(pickerControlDepth);
    const text = scene.rexUI.add.sizer({ orientation: 'y' })
      .add(nameLabel, { align: 'left' }).add(requirementLabel, { align: 'left' });
    const row = scene.rexUI.add.sizer({ space: { item: gap } })
      .add(piece, { align: 'top' }).add(text);
    content.add(row, { align: 'left' });
    return { nameLabel, requirementLabel, inset: piece.displayWidth + gap };
  });

  const addCreditSection = (heading: string, lines: readonly CreditLine[]) => {
    if (!lines.length) return;
    addLabel(makeDialogSubheading(scene, heading), 4);
    const plainTextStyle = { ...metadataTextStyle, fontSize: '17px', color: palette.text };
    for (const credit of lines) {
      addLabel(makeCreditText(scene, credit, (pointer) => scroll.containsTap(pointer), plainTextStyle));
    }
  };
  addCreditSection('Artwork credits', credits);
  if (license) addCreditSection('License', licenseCreditLinks(license));

  const scroll = makeScrollableDialogBody(scene, content, pickerControlDepth);
  return showPickerDialog(scene, header, scroll.body,
    [makeButtonLabel(scene, 'Close', 88, 52, true)], onClose, {
      responsive: scroll.responsiveLayout(342, (width) => {
        for (const label of labels) wrapDialogText(label, width);
        for (const { nameLabel, requirementLabel, inset } of rewardRows) {
          const textWidth = Math.max(1, width - inset);
          wrapDialogText(nameLabel, textWidth);
          wrapDialogText(requirementLabel, textWidth);
        }
      }),
    });
}

type ArtworkBannerTransform = {
  setChildLocalScale: (artwork: Phaser.GameObjects.Image, x: number, y: number) => void;
  setChildLocalPosition: (artwork: Phaser.GameObjects.Image, x: number, y: number) => void;
};

function makeArtworkHeader(scene: UIScene, artwork: Phaser.GameObjects.Image) {
  const view = scene.rexUI.add.sizer().pin(artwork.setOrigin(0.5, 0).setDepth(pickerControlDepth));
  view.addChildrenMap('artwork', artwork);
  return {
    view,
    cornerRadius: (width: number) => pickerCardCornerRadius * width / maxPickerCardWidth,
    reflow(width: number, maxHeight: number) {
      const height = Math.max(1, Math.min(width * 9 / 16, maxHeight));
      view.setMinSize(width, height);
      fitArtworkBanner(view, artwork, width, height);
    },
  };
}

function fitArtworkBanner(view: ArtworkBannerTransform, artwork: Phaser.GameObjects.Image, width: number, height: number) {
  const scale = width / artwork.width;
  const visibleRows = Math.min(artwork.height, height / scale);
  // Crop from the bottom so the preview's rounded top corners stay intact.
  if (visibleRows < artwork.height) artwork.setCrop(0, 0, artwork.width, visibleRows);
  else artwork.setCrop();
  view.setChildLocalScale(artwork, scale, scale);
  view.setChildLocalPosition(artwork, 0, -height / 2);
}

export function setArtworkBannerTexture(scene: UIScene, artwork: Phaser.GameObjects.Image, texture: Phaser.Textures.Texture) {
  artwork.texture = texture;
  artwork.setFrame(texture.get().name);
  const header = scene.rexUI.getParentSizer(artwork);
  if (header) fitArtworkBanner(header, artwork, header.width, header.height);
}