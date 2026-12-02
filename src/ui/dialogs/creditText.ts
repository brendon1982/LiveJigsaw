import type Phaser from 'phaser';
import type { AssetLicense } from '../../licenses/licenseCatalog';
import type { UIScene } from '../components/button';
import { makeUnderlinedText } from '../components/underlinedText';

export function licenseCreditLines(license?: AssetLicense) {
  return license ? [`License: ${license.name}`, ...license.urls] : [];
}

export function makeCreditText(
  scene: UIScene, text: string, style: Phaser.Types.GameObjects.Text.TextStyle,
  canTap: (pointer: Phaser.Input.Pointer) => boolean,
) {
  if (!/^https?:\/\/\S+$/i.test(text) || !URL.canParse(text)) return scene.add.text(0, 0, text, style);

  const link = makeUnderlinedText(scene, text, style);
  scene.rexUI.add.click(link, { threshold: 10, clickInterval: 0 })
    .on('click', (_button: unknown, _object: unknown, pointer: Phaser.Input.Pointer) => {
      if (pointer.wasCanceled || (!pointer.wasTouch && pointer.button !== 0) || !canTap(pointer)) return;
      if (window.desktopGame) {
        void window.desktopGame.openExternal(text).catch((error) => console.error('Unable to open credit link:', error));
      } else {
        window.open(text, '_blank', 'noopener,noreferrer');
      }
    });
  link.input!.cursor = 'pointer';
  return link;
}