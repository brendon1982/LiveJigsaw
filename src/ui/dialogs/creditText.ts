import type Phaser from 'phaser';
import type { AssetLicense } from '../../licenses/licenseCatalog';
import type { UIScene } from '../components/button';
import { metadataTextStyle, styleWithTheme } from '../components/theme';
import { makeUnderlinedText } from '../components/underlinedText';

export type CreditLine = string | Readonly<{ text: string; url?: string }>;

export function licenseCreditLinks(license: AssetLicense): CreditLine[] {
  const [primaryUrl, ...additionalUrls] = license.urls;
  return [{ text: license.name, url: primaryUrl }, ...additionalUrls.map((url) => ({ text: 'Additional', url }))];
}

export function makeCreditText(
  scene: UIScene, credit: CreditLine, canTap: (pointer: Phaser.Input.Pointer) => boolean,
  plainTextStyle?: Phaser.Types.GameObjects.Text.TextStyle,
) {
  const { text, url } = typeof credit === 'string' ? { text: credit, url: credit } : credit;
  const isLink = url && /^https?:\/\/\S+$/i.test(url) && URL.canParse(url);
  const customStyle = !isLink && typeof credit === 'string' ? plainTextStyle : undefined;
  const label = isLink
    ? makeUnderlinedText(scene, text, metadataTextStyle)
    : scene.add.text(0, 0, text, customStyle ?? metadataTextStyle);
  if (!customStyle) styleWithTheme(label, (colors) => label.setColor(colors.mutedText));
  if (!isLink) return label;

  scene.rexUI.add.click(label, { threshold: 10, clickInterval: 0 })
    .on('click', (_button: unknown, _object: unknown, pointer: Phaser.Input.Pointer) => {
      if (pointer.wasCanceled || (!pointer.wasTouch && pointer.button !== 0) || !canTap(pointer)) return;
      if (window.desktopGame) {
        void window.desktopGame.openExternal(url).catch((error) => console.error('Unable to open credit link:', error));
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    });
  label.input!.cursor = 'pointer';
  return label;
}