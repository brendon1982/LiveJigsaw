import type Phaser from 'phaser';
import { styleWithTheme } from '../components/theme';
import { makeUnderlinedText } from '../components/underlinedText';

const subheadingStyle = { fontFamily: 'system-ui', fontSize: '17px', fontStyle: 'bold' };

export function makeDialogSubheading(scene: Phaser.Scene, text: string, { underlined = false } = {}) {
  const heading = underlined
    ? makeUnderlinedText(scene, text, subheadingStyle)
    : scene.add.text(0, 0, text, subheadingStyle);
  styleWithTheme(heading, (colors) => heading.setColor(colors.mutedText));
  return heading;
}