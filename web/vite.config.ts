import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const root = import.meta.dirname;

// The approval card runs inside Claude and ChatGPT as a single HTML file, so its build
// inlines the script, the styles and every asset into card.html. Its styles come only from the
// files card.css names, so the build stops when the card uses a file of the app's it doesn't name.
function singleFile(): Plugin {
  return {
    name: 'homing-single-file',
    enforce: 'post',
    generateBundle(_, bundle) {
      const html = Object.values(bundle).find((file) => file.fileName.endsWith('.html'));
      if (!html || html.type !== 'asset') return;
      const named = readFileSync(resolve(root, 'src/card.css'), 'utf8');
      let source = String(html.source);
      for (const file of Object.values(bundle)) {
        if (file.type === 'chunk') {
          const unnamed = file.moduleIds.map((id) => relative(resolve(root, 'src'), id)).filter((path) => /^[\w-]+(\/[\w-]+)*\.tsx?$/.test(path) && !named.includes(`@source "./${path}"`));
          if (unnamed.length) this.error(`The card uses ${unnamed.join(', ')}: name each in card.css with @source, so its styles are in the card.`);
          const tag = new RegExp(`<script[^>]*src="[^"]*${file.fileName}"[^>]*></script>`);
          source = source.replace(tag, () => `<script type="module">${file.code}</script>`);
          delete bundle[file.fileName];
        } else if (file.fileName.endsWith('.css')) {
          const tag = new RegExp(`<link[^>]*href="[^"]*${file.fileName}"[^>]*>`);
          source = source.replace(tag, () => `<style>${file.source}</style>`);
          delete bundle[file.fileName];
        }
      }
      html.source = source;
    },
  };
}

export default defineConfig(({ mode }) => {
  const card = mode === 'card';
  return {
    root,
    plugins: [react(), tailwindcss(), ...(card ? [singleFile()] : [])],
    // The card renders with Preact, which takes React's components as they are, at a tenth of the size.
    resolve: {
      alias: [
        { find: '@', replacement: resolve(root, 'src') },
        ...(card
          ? [
              { find: /^react-dom\/client$/, replacement: 'preact/compat/client' },
              { find: /^react\/jsx-runtime$/, replacement: 'preact/compat/jsx-runtime' },
              { find: /^react\/jsx-dev-runtime$/, replacement: 'preact/compat/jsx-dev-runtime' },
              { find: /^react(-dom)?$/, replacement: 'preact/compat' },
            ]
          : []),
      ],
    },
    // homing.place, the landing page, is a static site of its own and never part of Homing.
    build: mode === 'site'
      ? {
          outDir: resolve(root, 'dist/site'),
          emptyOutDir: true,
          rollupOptions: { input: resolve(root, 'site.html') },
        }
      : card
      ? {
          outDir: resolve(root, 'dist/card'),
          emptyOutDir: true,
          assetsInlineLimit: Number.MAX_SAFE_INTEGER,
          cssCodeSplit: false,
          rollupOptions: { input: resolve(root, 'card.html'), output: { codeSplitting: false } },
        }
      : {
          outDir: resolve(root, 'dist/app'),
          emptyOutDir: true,
          rollupOptions: { input: resolve(root, 'index.html') },
        },
  };
});
