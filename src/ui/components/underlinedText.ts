import Phaser from 'phaser';

export function makeUnderlinedText(scene: Phaser.Scene, text: string, style: Phaser.Types.GameObjects.Text.TextStyle) {
  return scene.add.existing(new UnderlinedText(scene, 0, 0, text, style));
}

class UnderlinedText extends Phaser.GameObjects.Text {
  override updateText() {
    const { context } = this;
    const fillText = context.fillText;
    const ownFillText = Object.hasOwn(context, 'fillText');
    // Draw on the same canvas pass so the underline shares wrapping, clipping and color with the text.
    context.fillText = (text, x, y) => {
      fillText.call(context, text, x, y);
      context.fillRect(x, y + 1, context.measureText(text.trimEnd()).width, 1);
    };
    try {
      return super.updateText();
    } finally {
      if (ownFillText) context.fillText = fillText;
      else Reflect.deleteProperty(context, 'fillText');
    }
  }
}