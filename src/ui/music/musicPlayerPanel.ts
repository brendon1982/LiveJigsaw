import Phaser from 'phaser';
import type { MusicPlaylistEntry } from '../../music/MusicCatalog';
import { gameSave } from '../../persistence';
import type { MusicSettings } from '../../persistence/GameSave';
import { addPressFeedback, makeButtonLabel, makeIconButton, makeOptionTile } from '../components/button';
import { metadataTextStyle, styleWithTheme } from '../components/theme';
import { licenseCreditLines, makeCreditText } from '../dialogs/creditText';
import { makeDialogSubheading } from '../dialogs/dialogSubheading';
import { pickerControlDepth, showPickerDialog } from '../dialogs/puzzleOptions';
import { makeScrollableDialogBody, wrapDialogText } from '../dialogs/scrollableDialogBody';
import type { MusicPlayerScene } from './MusicPlayerScene';

type Scroll = ReturnType<typeof makeScrollableDialogBody>;
const depth = pickerControlDepth;
const gestureThreshold = 10;

export function showMusicPlayerPanel(scene: MusicPlayerScene, openCredits: () => void) {
  const title = makeDialogSubheading(scene, '', { underlined: true })
    .setDepth(depth).setName('Track credits');
  const credits = makeText(scene, '');
  const license = makeText(scene, '');
  const status = makeText(scene, '').setFontSize(13).setAlign('right').setName('Playback status');
  const progress = makeProgressBar(scene);
  const canTap = (pointer: Phaser.Input.Pointer) => scroll.containsTap(pointer);
  scene.rexUI.add.click(title, { threshold: gestureThreshold, clickInterval: 0 })
    .on('click', (_button: unknown, _object: unknown, pointer: Phaser.Input.Pointer) => {
      if (pointer.wasCanceled || !canTap(pointer)) return;
      // The title's pointer-up feedback still needs the live text object.
      queueMicrotask(() => { if (title.scene) openCredits(); });
    });
  title.input!.cursor = 'pointer';
  addPressFeedback(title, (pressed) => title.setAlpha(pressed ? 0.75 : 1), gestureThreshold, canTap);
  const transport = makeTransport(scene, canTap);
  const playbackRow = scene.rexUI.add.sizer({ space: { item: 8 } })
    .add(transport.row, { align: 'left' }).add(status, { align: 'right' });
  const autoplay = makeAutoplayChoices(scene, canTap);
  const volume = makeMusicVolume(scene, () => scroll);
  const content = scene.rexUI.add.sizer({ orientation: 'y', space: { item: 8 } })
    .add(title, { align: 'left' })
    .add(credits, { align: 'left' })
    .add(license, { align: 'left', padding: { bottom: 4 } })
    .add(progress, { expand: true })
    .add(playbackRow, { expand: true, padding: { bottom: 8 } })
    .add(makeDialogSubheading(scene, 'Autoplay').setDepth(depth), { align: 'left' })
    .add(autoplay, { expand: true, padding: { bottom: 8 } })
    .add(volume, { expand: true });

  const showTrack = () => {
    const { artist, album, track } = scene.currentTrack;
    title.setText(track.title);
    credits.setText(`${artist.name} · ${album.title}`);
    license.setText(licenseCreditLines(album.license)[0] ?? '');
    content.setChildVisible(license, Boolean(album.license));
  };
  let track = scene.currentTrack;
  showTrack();
  scene.setMusicVolume(gameSave.settings.music.volume);
  const scroll = makeScrollableDialogBody(scene, content, depth);
  const dialog = showPickerDialog(scene, 'Music player', scroll.body,
    [makeButtonLabel(scene, 'Done', 96, 54, true)], undefined, {
      responsive: scroll.responsiveLayout(364, (width) => {
        wrapDialogText(title, width);
        wrapDialogText(credits, width);
        wrapDialogText(license, width);
        const statusWidth = width - transport.width - 8;
        const stack = statusWidth < 184;
        playbackRow.setOrientation(stack ? 'y' : 'x');
        wrapDialogText(status, stack ? width : statusWidth);
      }),
    });

  const refresh = () => {
    const trackChanged = track !== scene.currentTrack;
    if (trackChanged) {
      track = scene.currentTrack;
      showTrack();
    }
    const playback = scene.playbackStatus;
    const { elapsed, duration } = scene.progress;
    progress.setValue(duration > 0 ? elapsed / duration : 0);
    const statusHeight = status.height;
    const time = `${formatTime(elapsed)} / ${duration > 0 ? formatTime(duration) : '–:––'}`;
    status.setText(`${playbackDescriptions[playback]} · ${time}`);
    if (trackChanged || status.height !== statusHeight) dialog.emit('contentresize');
    transport.refresh(playback);
  };
  refresh();
  scene.events.on(Phaser.Scenes.Events.UPDATE, refresh);
  dialog.once(Phaser.GameObjects.Events.DESTROY, () => scene.events.off(Phaser.Scenes.Events.UPDATE, refresh));
  return dialog;
}

export function showMusicCredits(scene: MusicPlayerScene, { artist, album, track }: MusicPlaylistEntry, onClose: () => void) {
  const content = scene.rexUI.add.sizer({ orientation: 'y', space: { item: 8 } });
  const labels = [makeText(scene, track.title, true), makeText(scene, artist.name), makeText(scene, album.title)];
  for (const credit of [album.credit, album.sourceUrl, artist.artistUrl, ...licenseCreditLines(album.license)]) {
    const text = credit?.trim();
    if (!text) continue;
    const label = makeCreditText(scene, text, metadataTextStyle, (pointer) => scroll.containsTap(pointer)).setDepth(depth);
    styleWithTheme(label, (colors) => label.setColor(colors.mutedText));
    labels.push(label);
  }
  for (const label of labels) content.add(label, { align: 'left' });
  const scroll = makeScrollableDialogBody(scene, content, depth);
  return showPickerDialog(scene, 'Music credits', scroll.body,
    [makeButtonLabel(scene, 'Close', 88, 52, true)], onClose, {
      responsive: scroll.responsiveLayout(342, (width) => labels.forEach((label) => wrapDialogText(label, width))),
    });
}

const playbackDescriptions = {
  idle: 'Ready to play', locked: 'Waiting for audio', loading: 'Loading track…',
  playing: 'Playing', paused: 'Paused', unavailable: 'Track unavailable',
};

const transportLabels = {
  idle: 'Play', locked: 'Pause', loading: 'Pause', playing: 'Pause', paused: 'Resume', unavailable: 'Play',
} as const;

function formatTime(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function makeText(scene: MusicPlayerScene, text: string, heading = false) {
  const label = scene.add.text(0, 0, text, heading
    ? { ...metadataTextStyle, fontStyle: 'bold', fontSize: '17px' } : metadataTextStyle).setDepth(depth);
  styleWithTheme(label, (colors) => label.setColor(heading ? colors.text : colors.mutedText));
  return label;
}

function makeProgressBar(scene: MusicPlayerScene) {
  const track = scene.rexUI.add.roundRectangle(0, 0, 1, 1, 3).setDepth(depth);
  const indicator = scene.rexUI.add.roundRectangle(0, 0, 1, 6, 3).setDepth(depth);
  const bar = scene.rexUI.add.slider({
    orientation: 'x', height: 6, input: 'none', track, indicator, valuechangeCallback: () => {},
  }).setName('Track progress');
  styleWithTheme(bar, (colors) => {
    track.setFillStyle(colors.scrollbarTrack);
    indicator.setFillStyle(colors.primaryButton);
  });
  return bar;
}

function makeTransport(scene: MusicPlayerScene, canTap: (pointer: Phaser.Input.Pointer) => boolean) {
  const action = (name: string, draw: Parameters<typeof makeIconButton>[2], activate: () => void) =>
    makeIconButton(scene, name, draw, (pointer) => {
      if (!pointer.wasCanceled && canTap(pointer)) activate();
    }, { size: 46, dragThreshold: gestureThreshold, clickInterval: 0 }).setDepth(depth, true);

  let label = transportLabels[scene.playbackStatus];
  let redrawToggle: () => void;
  const toggle = action(label, (art, color) => {
    redrawToggle = () => {
      art.clear().fillStyle(color);
      if (label === 'Pause') art.fillRect(-7, -8, 5, 16).fillRect(2, -8, 5, 16);
      else art.fillTriangle(-6, -9, -6, 9, 9, 0);
    };
    redrawToggle();
  }, () => {
    if (transportLabels[scene.playbackStatus] === 'Pause') scene.pause();
    else scene.play();
  }).setData('primary', true);
  const skipIcon = (direction: -1 | 1): Parameters<typeof makeIconButton>[2] => (art, color) => {
    art.clear().fillStyle(color).fillTriangle(-7 * direction, -8, -7 * direction, 8, 5 * direction, 0)
      .fillRect(direction === 1 ? 6 : -9, -8, 3, 16);
  };
  const row = scene.rexUI.add.sizer({ orientation: 'x', space: { item: 8 } })
    .add(action('Previous', skipIcon(-1), () => scene.previous()))
    .add(toggle)
    .add(action('Next', skipIcon(1), () => scene.next())).layout();
  return {
    row, width: row.width,
    refresh(status: MusicPlayerScene['playbackStatus']) {
      const nextLabel = transportLabels[status];
      if (label === nextLabel) return;
      label = nextLabel;
      toggle.setName(label);
      redrawToggle();
    },
  };
}

function saveMusic(changes: Partial<MusicSettings>) {
  gameSave.updateSettings({ music: { ...gameSave.settings.music, ...changes } });
}

function makeAutoplayChoices(scene: MusicPlayerScene, canTap: (pointer: Phaser.Input.Pointer) => boolean) {
  const row = scene.rexUI.add.fixWidthSizer({ space: { item: 8, line: 8 } });
  const choices = [true, false].map((autoplay) => {
    const tile = makeOptionTile(scene, {
      name: autoplay ? 'Autoplay on' : 'Autoplay off', label: autoplay ? 'On' : 'Off',
      width: 94, height: 54, depth, dragThreshold: gestureThreshold,
      onClick: (pointer) => {
        if (!canTap(pointer) || autoplay === gameSave.settings.music.autoplay) return;
        saveMusic({ autoplay });
        if (!autoplay) scene.cancelPendingAutoplay();
        refresh();
      },
    });
    row.add(tile.button);
    return { autoplay, tile };
  });
  const refresh = () => {
    for (const { autoplay, tile } of choices) tile.setSelected(autoplay === gameSave.settings.music.autoplay);
  };
  refresh();
  return row;
}

function makeMusicVolume(scene: MusicPlayerScene, getScroll: () => Scroll) {
  const thumbSize = 26;
  const savedVolume = () => gameSave.settings.music.volume;
  const label = makeText(scene, '');
  const showVolume = (volume: number) => label.setText(`Music volume: ${Math.round(volume * 100)}%`);
  const track = scene.rexUI.add.roundRectangle(0, 0, 1, 1, 6).setDepth(depth);
  const thumb = scene.rexUI.add.roundRectangle(0, 0, thumbSize, thumbSize, thumbSize / 2).setDepth(depth);
  const slider = scene.rexUI.add.slider({
    orientation: 'x', height: 44, space: { top: 16, bottom: 16 }, track, thumb,
    input: 'none', value: savedVolume(), valuechangeCallback: (volume) => {
      showVolume(volume);
      scene.setMusicVolume(volume);
    },
  }).setName('Music volume').setDepth(depth);
  styleWithTheme(slider, (colors) => {
    track.setFillStyle(colors.scrollbarTrack);
    thumb.setFillStyle(colors.primaryButton);
  });

  const moveThumb = (pointer: Phaser.Input.Pointer) => {
    const { x } = scene.cameras.main.getWorldPoint(pointer.x, pointer.y);
    const { left, width } = slider.getBounds();
    const volume = (x - left - thumbSize / 2) / Math.max(1, width - thumbSize);
    slider.setValue(Math.round(volume * 100) / 100);
  };
  let activePointer: Phaser.Input.Pointer | undefined;
  let gesture: 'pending' | 'volume' | 'scroll';
  let startScrollOffset = 0;
  slider.setInteractive({ draggable: true, cursor: 'ew-resize' })
    .on('pointerdown', (pointer: Phaser.Input.Pointer, _x: number, _y: number, event: Phaser.Types.Input.EventData) => {
      if (activePointer || !pointer.primaryDown || !getScroll().containsTap(pointer)) return;
      event.stopPropagation();
      activePointer = pointer;
      gesture = pointer.wasTouch ? 'pending' : 'volume';
      const { body } = getScroll();
      startScrollOffset = body.childOY;
      body.setScrollerEnable(false);
      if (!pointer.wasTouch) moveThumb(pointer);
    })
    .on('drag', (pointer: Phaser.Input.Pointer) => {
      if (pointer !== activePointer) return;
      const deltaY = pointer.y - pointer.downY;
      if (gesture === 'pending') {
        const dx = Math.abs(pointer.x - pointer.downX);
        const dy = Math.abs(deltaY);
        if (Math.max(dx, dy) < gestureThreshold) return;
        gesture = dy > dx ? 'scroll' : 'volume';
        if (gesture === 'scroll') slider.setValue(savedVolume());
      }
      if (gesture === 'volume') moveThumb(pointer);
      else getScroll().body.setChildOY(startScrollOffset + deltaY / scene.cameras.main.zoom, true);
    })
    .on('dragend', (pointer: Phaser.Input.Pointer) => {
      if (pointer !== activePointer) return;
      activePointer = undefined;
      const { body } = getScroll();
      body.setScrollerEnable(body.topChildOY !== body.bottomChildOY);
      if (gesture === 'scroll') return;
      if (pointer.wasCanceled) slider.setValue(savedVolume());
      else {
        if (gesture === 'pending') moveThumb(pointer);
        if (slider.value !== savedVolume()) saveMusic({ volume: slider.value });
      }
    })
    .once(Phaser.GameObjects.Events.DESTROY, () => {
      // A hidden panel won't receive the release that normally resets Phaser's drag state.
      if (activePointer) scene.input.setDragState(activePointer, 0);
    });
  return scene.rexUI.add.sizer({ orientation: 'y' }).add(label, { align: 'left' }).add(slider, { expand: true });
}