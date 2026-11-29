import Phaser from 'phaser';
import { landingArtworkFor, type LandingArtwork } from '../../landingArtwork/catalog';
import { puzzleSources } from '../../puzzles/catalog';
import type { PuzzleSource } from '../../puzzles/PuzzleSource';
import { addArtworkCreditsButton, makeOptionTile, type UIScene } from '../components/button';
import { showLandingArtworkDetails } from './landingArtworkDialog';
import jigsaws4MyWifeLogoUrl from './jigsaws4MyWifeLogo.svg?no-inline';
import { cardScrollbarSpace, cardScrollThreshold, clipCardInput, isNearCardViewport, makePuzzleCardPanel } from './puzzleCardPanel';
import { puzzleFilterGroups } from './puzzleFilterGroups';
import { activeFilterCount, matchesPuzzleFilters, noPuzzleFilters, type PuzzleFilterCategory, type PuzzleFilters } from './puzzleFilters';
import { headerControlGap, headerInset, makeBackButton, makeHomeButton, makeSettingsButton, puzzleSpacing } from '../components/puzzleHeader';
import {
  captureImageArtwork, makePreview, makePreviewCornerCutout, maxPickerCardWidth, pickerCardCornerRadius,
} from './PuzzlePickerCard';
import { SelectPuzzleScene } from './SelectPuzzleScene';
import { openSettings } from '../settings/SettingsScene';
import { styleWithTheme } from '../components/theme';

export type LandingPage = {
  category?: PuzzleFilterCategory;
  scrollOffset?: number;
  categoriesScrollOffset?: number;
};

const maxBrowseCardWidth = 320;
const browseCardHeight = 160;
const browseCardFontSize = '24px';
const jigsaws4MyWifeLogoKey = 'jigsaws-4-my-wife-logo';
const filterCategories = Object.keys(puzzleFilterGroups) as PuzzleFilterCategory[];

function chooseBrowsePreviews(category?: PuzzleFilterCategory) {
  const previews = new Map<string, PuzzleSource>();
  if (category !== 'theme' && category !== 'artist') return previews;

  for (const { label, filters } of puzzleFilterGroups[category].options) {
    const matchingPuzzles = puzzleSources.filter((source) =>
      matchesPuzzleFilters(source, { completions: 0, hasResumableProgress: false }, filters));
    const source = matchingPuzzles[Math.floor(Math.random() * matchingPuzzles.length)];
    if (source) previews.set(label, source);
  }
  return previews;
}

function makeBrowseHeading(scene: Phaser.Scene, groupTitle?: string) {
  const makeText = (text: string, name: string) => {
    const label = scene.add.text(0, 0, text, { fontFamily: 'system-ui', fontStyle: 'bold' })
      .setOrigin(0.5, 0).setName(name);
    styleWithTheme(label, (colors) => label.setColor(colors.text));
    return label;
  };
  const title = makeText(groupTitle ?? 'Jigsaws', 'browse-heading');
  if (groupTitle !== undefined) {
    return (width: number, top: number) => {
      title.setFontSize(browseHeadingFontSize(width)).setPosition(width / 2, top);
      return title.height;
    };
  }

  const four = scene.add.image(0, 0, jigsaws4MyWifeLogoKey).setName('browse-heading-four');
  styleWithTheme(four, (colors) => four.setTint(Phaser.Display.Color.HexStringToColor(colors.text).color));
  const suffix = makeText('My Wife', 'browse-heading-suffix');
  return (width: number, top: number) => {
    const fontSize = browseHeadingFontSize(width);
    title.setFontSize(fontSize);
    suffix.setFontSize(fontSize);

    const gap = 0.22 * fontSize;
    const fourHeight = 0.9 * fontSize;
    const fourWidth = fourHeight * four.width / four.height;
    const headingWidth = title.width + fourWidth + suffix.width + 2 * gap;
    const fit = Math.min(1, Math.max(1, width - 2 * headerInset) / headingWidth);
    const left = (width - headingWidth * fit) / 2;
    const headingHeight = Math.max(title.height, suffix.height, fourHeight) * fit;

    title.setScale(fit).setPosition(left + title.displayWidth / 2, top);
    four.setDisplaySize(fourWidth * fit, fourHeight * fit)
      .setPosition(left + title.displayWidth + gap * fit + four.displayWidth / 2, top + headingHeight / 2);
    suffix.setScale(fit).setPosition(width - left - suffix.displayWidth / 2, top);
    return headingHeight;
  };
}

function browseHeadingFontSize(width: number) {
  return Phaser.Math.Clamp(Math.floor(width / 8), 30, 64);
}

export class LandingScene extends Phaser.Scene {
  static readonly key = 'Landing';
  declare rexUI: UIScene['rexUI'];

  constructor() {
    super(LandingScene.key);
  }

  preload() {
    if (!this.textures.exists(jigsaws4MyWifeLogoKey)) this.load.image(jigsaws4MyWifeLogoKey, jigsaws4MyWifeLogoUrl);
  }

  create(page: LandingPage = {}) {
    const { category, scrollOffset = 0, categoriesScrollOffset } = page;
    const group = category && puzzleFilterGroups[category];
    const browsePreviews = chooseBrowsePreviews(category);
    const entries = this.browseEntries(page).map((entry) => ({
      ...entry, artwork: landingArtworkFor(entry.label, category), source: browsePreviews.get(entry.label),
    }));
    const hasArtwork = entries.some(({ artwork, source }) => artwork || source);
    const artworkCutout = hasArtwork ? makePreviewCornerCutout(this, 'all') : undefined;
    if (artworkCutout) this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.textures.remove(artworkCutout));
    const camera = this.cameras.main;
    const listBounds = new Phaser.Geom.Rectangle();
    const isInsideList = (x: number, y: number) => {
      const point = camera.getWorldPoint(x, y);
      return listBounds.contains(point.x, point.y);
    };
    let dialogOpen = false;
    const setDialogOpen = (open: boolean) => {
      dialogOpen = open;
      panel.setScrollerEnable(!open).setMouseWheelScrollerEnable(!open);
    };
    const canTapCard = (pointer: Phaser.Input.Pointer) => !dialogOpen && !pointer.wasCanceled
      && pointer.getDistance() < cardScrollThreshold
      && isInsideList(pointer.downX, pointer.downY) && isInsideList(pointer.x, pointer.y);
    const cards = entries.map(({ label, open, artwork, source }) => {
      const caption = !group && label !== 'All' ? `By ${label.toLowerCase()}` : label;
      const { button, artwork: artworkSlot, setCornerRadius } = makeOptionTile(this, {
        name: `${group ? 'value' : 'browse'}-${label}`, label: caption,
        width: 1, height: browseCardHeight, fontSize: browseCardFontSize,
        useArtworkCaption: true,
        createArtwork: artwork || source ? () => this.add.image(0, 0, '__WHITE') : undefined,
        dragThreshold: cardScrollThreshold,
        onClick: (pointer) => { if (canTapCard(pointer)) open(panel.childOY); },
      });
      clipCardInput(button, listBounds);
      if (artworkSlot) button.setChildVisible(artworkSlot, false);
      const credits = artwork && addArtworkCreditsButton(
        this, button, `Artwork credits for ${label}`, browseCardFontSize, cardScrollThreshold, (pointer) => {
          if (!canTapCard(pointer)) return;
          setDialogOpen(true);
          showLandingArtworkDetails(this, label, artwork, () => setDialogOpen(false));
        });
      if (credits) {
        clipCardInput(credits, listBounds);
        button.setChildVisible(credits, false);
      }
      const drawArtwork = artworkSlot && artworkCutout && (() => {
        const preview = this.captureBrowseArtwork(artworkCutout, artwork, source);
        if (!preview) return;
        const { displayWidth, displayHeight } = artworkSlot;
        artworkSlot.texture = preview.removeFromDisplayList().texture;
        artworkSlot.setFrame(artworkSlot.texture.get().name).setDisplaySize(displayWidth, displayHeight);
        artworkSlot.once(Phaser.GameObjects.Events.DESTROY, () => preview.destroy());
        button.resetChildScaleState(artworkSlot).setChildVisible(artworkSlot, true);
        if (credits) button.setChildVisible(credits, true);
      });
      return { button, setCornerRadius, image: artwork?.image ?? source?.previewImage, drawArtwork };
    });
    const grid = this.rexUI.add.gridSizer({ column: 1, row: 1 });
    const list = this.rexUI.add.sizer({ orientation: 'y', space: { top: puzzleSpacing, bottom: puzzleSpacing } })
      .add(grid, { align: 'center' });
    const panel = makePuzzleCardPanel(this, list);
    if (group) {
      const back = makeBackButton(this, () => {
        if (!dialogOpen) this.scene.restart({ scrollOffset: categoriesScrollOffset });
      }, 'Back to filter categories');
      makeHomeButton(this, () => { if (!dialogOpen) this.scene.restart({}); })
        .setPosition(back.x + back.width + headerControlGap, back.y);
    }
    const settings = makeSettingsButton(this, () => {
      if (dialogOpen) return;
      setDialogOpen(true);
      openSettings(this, { onClose: () => setDialogOpen(false) });
    });
    const layoutHeading = makeBrowseHeading(this, group?.title);

    const reflowGrid = (listWidth: number) => {
      const availableWidth = listWidth - 2 * headerInset;
      const cardWidth = Phaser.Math.Clamp(availableWidth, 1, maxBrowseCardWidth);
      const fittingColumns = Math.floor((availableWidth + puzzleSpacing) / (cardWidth + puzzleSpacing));
      const columns = Math.min(cards.length, Math.max(1, fittingColumns));
      const rows = Math.ceil(cards.length / columns);
      const cardHeight = artworkCutout ? cardWidth * 9 / 16 : browseCardHeight;
      const artworkCornerRadius = pickerCardCornerRadius * cardWidth / maxPickerCardWidth;
      grid.resetGrid(columns, rows, 0, 0, { column: puzzleSpacing, row: puzzleSpacing });
      cards.forEach(({ button, setCornerRadius }, index) => {
        button.setMinSize(cardWidth, cardHeight);
        if (artworkCutout) setCornerRadius(artworkCornerRadius);
        grid.add(button, { column: index % columns, row: Math.floor(index / columns) });
      });
    };
    const layout = () => {
      const { width, height } = this.scale.gameSize;
      camera.setViewport(0, 0, width, height).setOrigin(0);
      settings.layout(width);
      const titleTop = settings.button.y + settings.button.height;
      const titleHeight = layoutHeading(width, titleTop);
      const panelTop = titleTop + titleHeight + puzzleSpacing;
      const panelHeight = Math.max(1, height - panelTop);
      const listWidth = width - cardScrollbarSpace;
      listBounds.setTo(0, panelTop, listWidth, panelHeight);

      reflowGrid(listWidth);
      const scrollOffset = panel.childOY;
      panel.setPosition(0, panelTop).setMinSize(width, panelHeight).layout().setChildOY(scrollOffset, true);
    };
    const requestedImages = new Set<string>();
    const loadNearbyArtwork = () => {
      let queuedImages = false;
      for (const card of cards) {
        if (!card.drawArtwork || !isNearCardViewport(card.button, listBounds, puzzleSpacing)) continue;
        const { image } = card;
        if (image && !this.textures.exists(image.key)) {
          if (requestedImages.has(image.key)) continue;
          requestedImages.add(image.key);
          this.load.image(image.key, image.url);
          queuedImages = true;
        } else {
          card.drawArtwork();
          card.drawArtwork = undefined;
        }
      }
      if (queuedImages) this.load.start();
    };
    this.scale.on(Phaser.Scale.Events.RESIZE, layout);
    this.events.on(Phaser.Scenes.Events.UPDATE, loadNearbyArtwork);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off(Phaser.Scale.Events.RESIZE, layout);
      this.events.off(Phaser.Scenes.Events.UPDATE, loadNearbyArtwork);
    });
    layout();
    panel.setChildOY(scrollOffset, true);
    loadNearbyArtwork();
  }

  private captureBrowseArtwork(cutout: Phaser.Textures.CanvasTexture, artwork?: LandingArtwork, source?: PuzzleSource) {
    if (artwork) return captureImageArtwork(this, artwork.image.key, cutout);
    if (source) return makePreview(this, source, cutout);
  }

  private browseEntries(page: LandingPage) {
    const { category } = page;
    const openPicker = (filters: PuzzleFilters, scrollOffset: number) => {
      const returnToBrowse: LandingPage = { ...page, scrollOffset };
      this.scene.start(SelectPuzzleScene.key, { filters, returnToBrowse });
    };
    if (category) {
      return puzzleFilterGroups[category].options.filter(({ filters }) => activeFilterCount(filters) > 0)
        .map(({ label, filters }) => ({ label, open: (scrollOffset: number) => openPicker(filters, scrollOffset) }));
    }

    const categories = filterCategories.map((category) => ({
      label: puzzleFilterGroups[category].title,
      open: (scrollOffset: number) => this.scene.restart({ category, categoriesScrollOffset: scrollOffset }),
    }));
    return [{ label: 'All', open: (scrollOffset: number) => openPicker(noPuzzleFilters, scrollOffset) }, ...categories];
  }
}