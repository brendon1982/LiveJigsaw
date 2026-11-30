import Phaser from 'phaser';
import { gameSave } from '../../persistence';
import type { MusicSettings } from '../../persistence/GameSave';
import { makeButtonLabel, makeOptionTile } from '../components/button';
import { metadataTextStyle, styleWithTheme } from '../components/theme';
import { pickerControlDepth, showPickerDialog } from '../dialogs/puzzleOptions';
import { makeScrollableDialogBody, wrapDialogText } from '../dialogs/scrollableDialogBody';
import type { MusicPlayerScene } from './MusicPlayerScene';

type Scroll = ReturnType<typeof makeScrollableDialogBody>;
const depth = pickerControlDepth;
const gestureThreshold = 10;

export function showMusicPlayerPanel(scene: MusicPlayerScene) {
  const title = makeText(scene, '', true);
  const credits = makeText(scene, '');
  const time = makeText(scene, '0:00 / –:––');
  const status = makeText(scene, playbackDescriptions[scene.playbackStatus]);
  const progress = makeProgressBar(scene);
  const canTap = (pointer: Phaser.Input.Pointer) => scroll.containsTap(pointer);
  const transport = makeTransport(scene, canTap);
  const autoplay = makeAutoplayChoices(scene, canTap);
  const volume = makeMusicVolume(scene, () => scroll);
  const content = scene.rexUI.add.sizer({ orientation: 'y', space: { item: 8 } })
    .add(title, { align: 'left' })
    .add(credits, { align: 'left', padding: { bottom: 4 } })
    .add(progress, { expand: true })
    .add(time, { align: 'left' })
    .add(status, { align: 'left' })
    .add(transport.row, { expand: true, padding: { bottom: 8 } })
    .add(makeText(scene, 'Autoplay', true), { align: 'left' })
    .add(autoplay, { expand: true, padding: { bottom: 8 } })
    .add(volume, { expand: true });

  const showTrack = () => {
    const { artist, album, track } = scene.currentTrack;
    title.setText(track.title);
    credits.setText([`${artist.name} · ${album.title}`, album.credit].filter(Boolean).join('\n'));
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
        wrapDialogText(status, width);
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
    time.setText(`${formatTime(elapsed)} / ${duration > 0 ? formatTime(duration) : '–:––'}`);
    const statusHeight = status.height;
    status.setText(playbackDescriptions[playback]);
    if (trackChanged || status.height !== statusHeight) dialog.emit('contentresize');
    transport.refresh(playback);
  };
  refresh();
  scene.events.on(Phaser.Scenes.Events.UPDATE, refresh);
  dialog.once(Phaser.GameObjects.Events.DESTROY, () => scene.events.off(Phaser.Scenes.Events.UPDATE, refresh));
  return dialog;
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
  });
  styleWithTheme(bar, (colors) => {
    track.setFillStyle(colors.scrollbarTrack);
    indicator.setFillStyle(colors.primaryButton);
  });
  return bar;
}

function makeTransport(scene: MusicPlayerScene, canTap: (pointer: Phaser.Input.Pointer) => boolean) {
  const action = (label: string, width: number, activate: () => void, primary = false) => {
    const button = makeButtonLabel(scene, label, width, 54, primary, gestureThreshold).setDepth(depth, true);
    scene.rexUI.add.click(button, { threshold: gestureThreshold, clickInterval: 0 })
      .on('click', (_button: unknown, _object: unknown, pointer: Phaser.Input.Pointer) => {
        if (!pointer.wasCanceled && canTap(pointer)) activate();
      });
    button.input!.cursor = 'pointer';
    return button;
  };
  const toggle = action('Resume', 100, () => {
    if (transportLabels[scene.playbackStatus] === 'Pause') scene.pause();
    else scene.play();
  }, true);
  const caption = toggle.getElement('text') as Phaser.GameObjects.Text;
  const row = scene.rexUI.add.fixWidthSizer({ space: { item: 8, line: 8 } })
    .add(action('Previous', 100, () => scene.previous()))
    .add(toggle)
    .add(action('Next', 76, () => scene.next()));
  return { row, refresh: (status: MusicPlayerScene['playbackStatus']) => caption.setText(transportLabels[status]) };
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