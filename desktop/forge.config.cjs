const { execSync } = require('node:child_process');
const { copyFile, cp, rm } = require('node:fs/promises');
const path = require('node:path');
const { productName } = require('./package.json');

const root = path.resolve(__dirname, '..');
const stagedDist = path.join(__dirname, 'dist');

async function stageWebsite() {
  execSync('pnpm build', { cwd: root, stdio: 'inherit' });
  await rm(stagedDist, { recursive: true, force: true });
  await cp(path.join(root, 'dist'), stagedDist, { recursive: true });

  for (const [dependency, notice] of [['phaser', 'LICENSE.md'], ['phaser4-rex-plugins', 'LICENSE']]) {
    const manifest = require.resolve(`${dependency}/package.json`, { paths: [root] });
    await copyFile(path.join(path.dirname(manifest), notice), path.join(stagedDist, `${dependency}-LICENSE.txt`));
  }
}

module.exports = {
  hooks: { prePackage: stageWebsite },
  packagerConfig: {
    asar: true,
    executableName: productName,
    icon: path.join(__dirname, 'jigsaws-4-my-wife.ico'),
    prune: false,
    ignore: (file) => !/^(?:$|\/(?:main|preload|saveFile)\.cjs$|\/jigsaws-4-my-wife\.ico$|\/package\.json$|\/dist(?:\/|$))/.test(file.replaceAll('\\', '/')),
  },
};