// The approval card's styles come only from the files card.css names (#184), so its build stops
// when the card takes in a file of the app's that card.css doesn't name, whatever that file is
// called, and never for what isn't the app's own.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { unnamedIn } from '../web/card-sources.ts';

const src = join(import.meta.dirname, '..', 'web', 'src');
const cardCss = '@source "./card.tsx";\n@source "./components/ui/button.tsx";\n@source "./lib/proposals.ts";';

test('the card build names every file of the app’s it takes in that card.css doesn’t, whatever it’s called', () => {
  const taken = [
    join(src, 'card.tsx'),
    join(src, 'components', 'ui', 'button.tsx'),
    join(src, 'lib', 'proposals.ts'),
    // The app's own, not named: with a dot in its name, in a folder, or asked for with a query.
    join(src, 'zz.styles.ts'),
    join(src, 'components', 'new-part.tsx'),
    `${join(src, 'lib', 'format.ts')}?commonjs-proxy`,
    // Not the app's own: a package, Vite's own, and its styles.
    join(src, '..', 'node_modules', 'preact', 'compat', 'dist', 'compat.module.js'),
    join(src, '..', 'node_modules', 'cn', 'index.ts'),
    '\0vite/preload-helper.js',
    join(src, 'card.css'),
  ];
  assert.deepEqual(unnamedIn(taken, src, cardCss), ['zz.styles.ts', 'components/new-part.tsx', 'lib/format.ts']);
});
