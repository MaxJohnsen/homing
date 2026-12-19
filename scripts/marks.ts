// Writes web/src/lib/marks.ts: the mark of each service Homing's catalog (src/catalog.json) names,
// from Simple Icons (https://simpleicons.org), under CC0, at the version package.json pins. Only
// those marks, so the app carries no others. Microsoft's, GitHub's and Google's are the ones Homing
// ships in web/src/components/provider-logos.tsx, so they aren't written. A mark shows in its own
// color on a tile of the page's tone, unless that color is under 3:1 against it, as a very light one
// is, and then it shows in ink. Run it whenever an entry's mark changes, and commit what it writes.
//
//   npm run marks

import { readFileSync, writeFileSync } from 'node:fs';
import * as icons from 'simple-icons';
import type { SimpleIcon } from 'simple-icons';
import { catalog } from '../src/catalog.ts';

/** The marks Homing ships itself, which a catalog entry names but Simple Icons doesn't give. */
const own = ['github', 'microsoft', 'google'];

/** The page's tone, which a mark's tile has, and ink. */
const paper = '#F5F5F2';
const ink = '#1F1C18';

/** How bright a color looks, as WCAG measures it. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const bySlug = new Map(Object.values(icons).filter((icon): icon is SimpleIcon => typeof icon === 'object' && 'slug' in icon).map((icon) => [icon.slug, icon]));
const named = [...new Set(catalog.entries.flatMap((entry) => (entry.mark && !own.includes(entry.mark) ? [entry.mark] : [])))].sort();
const missing = named.filter((slug) => !bySlug.has(slug));
if (missing.length > 0) {
  console.error(`Simple Icons has no mark called ${missing.join(', ')}. Set those entries' mark to null in src/catalog.json, or to the name Simple Icons gives it.`);
  process.exit(1);
}

const version = (JSON.parse(readFileSync(new URL('../node_modules/simple-icons/package.json', import.meta.url), 'utf8')) as { version: string }).version;
const lines = named.map((slug) => {
  const icon = bySlug.get(slug)!;
  const color = contrast(`#${icon.hex}`, paper) < 3 ? ink : `#${icon.hex}`;
  const quoted = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
  return `  ${/^[a-z][a-z0-9]*$/.test(slug) ? slug : quoted(slug)}: { title: ${quoted(icon.title)}, color: '${color}', path: ${quoted(icon.path)} },`;
});

writeFileSync(
  new URL('../web/src/lib/marks.ts', import.meta.url),
  `// Written by scripts/marks.ts from Simple Icons ${version} (https://simpleicons.org), under CC0-1.0:
// the mark of each service Homing's catalog names, in its own color, or in ink where that color is
// under 3:1 on the page's tone. A mark only names its service. Don't change it here: run npm run marks.

/** The marks Homing ships itself, in web/src/components/provider-logos.tsx. */
export const ownMarks = ${JSON.stringify(own).replaceAll('"', "'").replaceAll(',', ', ')};

/** Each mark by Simple Icons' name for it: the service, the color it shows in, and its path on a 24 by 24 grid. */
export const marks: Record<string, { title: string; color: string; path: string }> = {
${lines.join('\n')}
};
`,
);
console.log(`Wrote ${named.length} marks from Simple Icons ${version}.`);
