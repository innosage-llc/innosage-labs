const fs = require('node:fs/promises');
const path = require('node:path');
const { IOSConfig, withDangerousMod } = require('expo/config-plugins');

module.exports = function withRecorderGlyphAssets(config) {
  return withDangerousMod(config, ['ios', async config => {
    const sourceRoot = IOSConfig.Paths.getSourceRoot(config.modRequest.projectRoot);
    const catalog = path.join(sourceRoot, 'Images.xcassets');
    const glyphs = path.join(config.modRequest.projectRoot, 'assets', 'recorder-glyphs');
    const filenames = (await fs.readdir(glyphs)).filter(name => name.endsWith('.svg')).sort();
    for (const filename of filenames) {
      const name = path.basename(filename, '.svg');
      const imageSet = path.join(catalog, `RecorderGlyph-${name}.imageset`);
      const source = await fs.readFile(path.join(glyphs, filename), 'utf8');
      const image = source.replace(/<svg\b[^>]*>/, tag => tag
        .replace(/\b(width|height)="24"/g, '$1="22"'));
      const metadata = {
        images: [{ filename, idiom: 'universal' }],
        info: { author: 'xcode', version: 1 },
        properties: {
          'preserves-vector-representation': true,
          'template-rendering-intent': 'template',
        },
      };
      await fs.mkdir(imageSet, { recursive: true });
      await fs.writeFile(path.join(imageSet, filename), image);
      await fs.writeFile(path.join(imageSet, 'Contents.json'), JSON.stringify(metadata, null, 2) + '\n');
    }
    return config;
  }]);
};
