import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Keep both MIT notices in the offline page, including when the page is moved.
const licenses = ['../../LICENSE', 'node_modules/three/LICENSE']
  .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
  .join('\n');

export default defineConfig({
  base: './',
  plugins: [
    viteSingleFile(),
    {
      name: 'afterlight-notices',
      transformIndexHtml(html) {
        return html.replace('</body>', '<!--\n' + licenses + '\n-->\n</body>');
      },
    },
  ],
  build: { chunkSizeWarningLimit: 1500 },
});
