import Phaser from 'phaser';

type PreviewImage = Readonly<{ key: string; url: string }>;

const previewTextureBudget = 16 * 1024 * 1024;
const cachesByTextureManager = new WeakMap<Phaser.Textures.TextureManager, ReturnType<typeof makePreviewTextureCache>>();
const loadersByScene = new WeakMap<Phaser.Scene, ReturnType<typeof makePreviewImageLoader>>();

export function previewImagesFor(scene: Phaser.Scene) {
  let loader = loadersByScene.get(scene);
  if (!loader) {
    loader = makePreviewImageLoader(scene);
    loadersByScene.set(scene, loader);
  }
  return loader;
}

function makePreviewTextureCache(textures: Phaser.Textures.TextureManager) {
  const previewKeys = new Set<string>();
  const cached = new Map<string, number>();
  let bytes = 0;

  // A request may finish after the scene that queued it has shut down.
  textures.on(Phaser.Textures.Events.ADD, (key: string, texture: Phaser.Textures.Texture) => {
    if (!previewKeys.has(key)) return;
    const { width, height } = texture.source[0];
    const size = width * height * 4;
    cached.set(key, size);
    bytes += size;

    // Cards and dialogs sample the source only while making their own render texture.
    for (const oldest of cached.keys()) {
      if (bytes <= previewTextureBudget) break;
      textures.remove(oldest);
    }
  });
  textures.on(Phaser.Textures.Events.REMOVE, (key: string) => {
    bytes -= cached.get(key) ?? 0;
    cached.delete(key);
  });

  return {
    track(key: string) { previewKeys.add(key); },
    use({ key }: PreviewImage) {
      if (!textures.exists(key)) return false;
      const size = cached.get(key);
      if (size !== undefined) {
        cached.delete(key);
        cached.set(key, size);
      }
      return true;
    },
  };
}

function makePreviewImageLoader(scene: Phaser.Scene) {
  const { load, textures } = scene;
  const cache = cachesByTextureManager.get(textures) ?? makePreviewTextureCache(textures);
  cachesByTextureManager.set(textures, cache);
  const pending = new Set<string>();
  const failed = new Set<string>();

  const complete = (key: string, type: string) => {
    if (type === 'image') pending.delete(key);
  };
  const reject = (file: Phaser.Loader.File) => {
    if (file.type === 'image' && pending.delete(file.key)) failed.add(file.key);
  };
  load.on(Phaser.Loader.Events.FILE_COMPLETE, complete);
  load.on(Phaser.Loader.Events.FILE_LOAD_ERROR, reject);
  scene.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
    load.off(Phaser.Loader.Events.FILE_COMPLETE, complete);
    load.off(Phaser.Loader.Events.FILE_LOAD_ERROR, reject);
    loadersByScene.delete(scene);
  });

  const queue = ({ key, url }: PreviewImage) => {
    if (pending.has(key) || failed.has(key)) return false;
    cache.track(key);
    pending.add(key);
    load.image(key, url);
    return true;
  };

  return {
    use: cache.use,
    queue,
    drawWhenReady(image: PreviewImage, owner: Phaser.GameObjects.GameObject, draw: () => void) {
      if (cache.use(image)) {
        draw();
        return;
      }
      if (failed.has(image.key)) return;
      const loaded = `${Phaser.Loader.Events.FILE_KEY_COMPLETE}image-${image.key}`;
      const cancel = () => load.off(loaded, ready);
      const ready = () => {
        owner.off(Phaser.GameObjects.Events.DESTROY, cancel);
        if (cache.use(image)) draw();
      };
      load.once(loaded, ready);
      owner.once(Phaser.GameObjects.Events.DESTROY, cancel);
      if (queue(image)) load.start();
    },
  };
}