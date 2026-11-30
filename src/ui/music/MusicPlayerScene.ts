import Phaser from 'phaser';
import { musicPlaylist } from '../../music/catalog';
import { gameSave } from '../../persistence';
import { defaultMusic } from '../../persistence/GameSave';
import type { UIScene } from '../components/button';
import { showMusicCredits, showMusicPlayerPanel } from './musicPlayerPanel';

type MusicSound = Phaser.Sound.WebAudioSound | Phaser.Sound.HTML5AudioSound;
type TrackLoad = { key: string; file?: Phaser.Loader.File };

export const musicTrackChanged = 'music-track-changed';

export function openMusicPlayer(owner: UIScene, onClose?: () => void) {
  const player = owner.scene.get(MusicPlayerScene.key) as MusicPlayerScene;
  return player.openPanel(owner, onClose);
}

function releaseAudioTags(data: unknown) {
  if (!Array.isArray(data)) return;
  for (const tag of data as HTMLAudioElement[]) {
    tag.oncanplaythrough = null;
    tag.onerror = null;
    tag.removeAttribute('src');
    tag.load();
  }
}

export class MusicPlayerScene extends Phaser.Scene {
  static readonly key = 'MusicPlayer';
  declare rexUI: UIScene['rexUI'];

  private playlist = musicPlaylist;
  private trackIndex = 0;
  private intent: 'autoplay' | 'play' | undefined;
  private volume = defaultMusic.volume;
  private trackSound?: MusicSound;
  private loading?: TrackLoad;
  private unavailable = false;
  private closePanel?: () => void;

  constructor() {
    super({ key: MusicPlayerScene.key, active: true, visible: false, loader: { maxRetries: 0 } });
  }

  create() {
    const { autoplay, volume } = gameSave.settings.music;
    this.playlist = Phaser.Utils.Array.Shuffle([...musicPlaylist]);
    this.trackIndex = 0;
    this.intent = autoplay ? 'autoplay' : undefined;
    this.volume = volume;
    this.unavailable = false;
    this.scene.setVisible(false);
    this.input.enabled = false;
    if (this.sound.locked) this.sound.once(Phaser.Sound.Events.UNLOCKED, this.startRequestedTrack, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.releasePlayback, this);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.releasePlayback, this);
    this.startRequestedTrack();
  }

  openPanel(owner: UIScene, onClose?: () => void) {
    if (this.closePanel || !this.sys.isActive() || !owner.sys.isActive()) return false;
    owner.input.enabled = false;
    this.scene.bringToTop();
    this.scene.setVisible(true);
    this.input.enabled = true;

    let dialog: ReturnType<typeof showMusicPlayerPanel>;
    const dismiss = () => dialog.destroy();
    this.closePanel = dismiss;
    owner.events.once(Phaser.Scenes.Events.SHUTDOWN, dismiss);
    const releaseOwner = () => {
      this.closePanel = undefined;
      owner.events.off(Phaser.Scenes.Events.SHUTDOWN, dismiss);
      this.input.enabled = false;
      this.scene.setVisible(false);
      this.setMusicVolume(gameSave.settings.music.volume);
      if (owner.sys.isActive()) {
        owner.input.enabled = true;
        onClose?.();
      }
    };

    const openPlayer = () => {
      dialog = showMusicPlayerPanel(this, openCredits);
      dialog.once(Phaser.GameObjects.Events.DESTROY, releaseOwner);
    };
    const openCredits = () => {
      const track = this.currentTrack;
      dialog.off(Phaser.GameObjects.Events.DESTROY, releaseOwner);
      dialog.destroy();
      let returnToPlayer = false;
      dialog = showMusicCredits(this, track, () => { returnToPlayer = true; });
      dialog.once(Phaser.GameObjects.Events.DESTROY, () => {
        if (returnToPlayer) openPlayer();
        else releaseOwner();
      });
    };
    openPlayer();
    return true;
  }

  get currentTrack() {
    return this.playlist[this.trackIndex];
  }

  get playbackStatus() {
    if (this.unavailable) return 'unavailable';
    if (this.trackSound?.isPlaying) return 'playing';
    if (this.trackSound?.isPaused) return 'paused';
    if (!this.intent) return 'idle';
    return this.sound.locked ? 'locked' : 'loading';
  }

  get progress() {
    return { elapsed: this.trackSound?.seek ?? 0, duration: this.trackSound?.totalDuration ?? 0 };
  }

  play() {
    this.intent = 'play';
    this.unavailable = false;
    this.startRequestedTrack();
  }

  pause() {
    this.intent = undefined;
    this.trackSound?.pause();
  }

  previous() { this.skip(-1); }
  next() { this.skip(1); }

  cancelPendingAutoplay() {
    if (this.intent === 'autoplay') this.intent = undefined;
  }

  setMusicVolume(volume: number) {
    this.volume = volume;
    this.trackSound?.setVolume(volume);
  }

  private get trackKey() {
    const { artist, album, track } = this.currentTrack;
    return `music:${artist.id}:${album.id}:${track.id}`;
  }

  private skip(offset: number) {
    this.releaseTrackSound();
    const { length } = this.playlist;
    this.trackIndex = (this.trackIndex + offset + length) % length;
    this.unavailable = false;
    this.events.emit(musicTrackChanged);
    if (this.loading) {
      this.cancelObsoleteDownload();
    } else {
      queueMicrotask(() => this.startRequestedTrack());
    }
  }

  private startRequestedTrack() {
    if (!this.intent || this.unavailable || this.sound.locked || this.loading) return;
    if (!this.trackSound) {
      this.loadTrack();
      return;
    }
    const sound = this.trackSound;
    if (sound.isPlaying) return;
    const started = sound.isPaused ? sound.resume() : sound.play();
    if (started) this.intent = 'play';
    else this.unavailable = true;
  }

  private loadTrack() {
    const request: TrackLoad = { key: this.trackKey };
    this.loading = request;
    const rememberFile = (_key: string, _type: string, _loader: Phaser.Loader.LoaderPlugin, file: Phaser.Loader.File) => {
      request.file = file;
    };
    this.load.once(Phaser.Loader.Events.ADD, rememberFile);
    this.load.audio(request.key, this.currentTrack.track.audioUrl);
    this.load.off(Phaser.Loader.Events.ADD, rememberFile);
    this.load.once(Phaser.Loader.Events.COMPLETE, this.finishTrackLoad, this);
    this.load.start();
  }

  private cancelObsoleteDownload() {
    const request = this.loading;
    if (!request || request.key === this.trackKey) return;
    const { file } = request;
    // A decode cannot be aborted. Let it finish so only one decode can be in progress.
    if (!file || file.state === Phaser.Loader.FILE_PROCESSING) return;
    const xhr = file.xhrLoader;
    if (xhr && file.state === Phaser.Loader.FILE_LOADING) {
      file.resetXHR();
      xhr.ontimeout = null;
      // Phaser does not register onabort; settle the cancelled file through its error path.
      xhr.onabort = (event) => {
        xhr.onabort = null;
        file.onError(xhr, event);
      };
      xhr.abort();
    } else if (file instanceof Phaser.Loader.FileTypes.HTML5AudioFile) {
      // A touch-locked HTML5 file has a completion timer rather than a pending load event.
      if ('locked' in file && file.locked) return;
      releaseAudioTags(file.data);
      file.onError();
    }
  }

  private finishTrackLoad() {
    const request = this.loading;
    if (!request) return;
    this.loading = undefined;
    const { key } = request;
    if (key !== this.trackKey) {
      this.releaseCachedAudio(key);
      // A cancelled download can complete the loader synchronously inside a skip.
      queueMicrotask(() => this.startRequestedTrack());
      return;
    }
    if (!this.cache.audio.exists(key)) {
      this.unavailable = true;
    } else {
      const sound = this.sound.add(key, { volume: this.volume }) as MusicSound;
      this.trackSound = sound;
      sound.once(Phaser.Sound.Events.COMPLETE, () => {
        if (this.trackSound === sound && this.intent) this.next();
      });
    }
    this.startRequestedTrack();
  }

  private releaseCachedAudio(key: string) {
    releaseAudioTags(this.cache.audio.get(key));
    this.cache.audio.remove(key);
  }

  private releaseTrackSound() {
    const sound = this.trackSound;
    if (!sound) return;
    const { key } = sound;
    this.trackSound = undefined;
    this.sound.remove(sound);
    this.releaseCachedAudio(key);
  }

  private releasePlayback() {
    this.closePanel?.();
    this.events.off(Phaser.Scenes.Events.SHUTDOWN, this.releasePlayback, this);
    this.events.off(Phaser.Scenes.Events.DESTROY, this.releasePlayback, this);
    this.sound.off(Phaser.Sound.Events.UNLOCKED, this.startRequestedTrack, this);
    this.load.off(Phaser.Loader.Events.COMPLETE, this.finishTrackLoad, this);
    this.intent = undefined;
    this.releaseTrackSound();
    const request = this.loading;
    this.loading = undefined;
    if (!request) return;
    this.releaseCachedAudio(request.key);
    const { file } = request;
    if (!file) return;

    // Loader reset drops the queue, but XHR and decode callbacks can still arrive after shutdown.
    if (file.state === Phaser.Loader.FILE_PROCESSING) {
      file.onProcessComplete = file.onProcessError = () => file.destroy();
    } else {
      if (file.xhrLoader) {
        file.resetXHR();
        file.xhrLoader.ontimeout = null;
        file.xhrLoader.abort();
      }
      releaseAudioTags(file.data);
      file.destroy();
    }
  }
}