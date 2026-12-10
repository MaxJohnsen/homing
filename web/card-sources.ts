import { isAbsolute, relative, sep } from 'node:path';

/**
 * The app's own modules a build of the approval card took in, every .ts or .tsx file under src
 * whatever it's called, that card.css doesn't name with @source, so their classes would be missing
 * from the card's styles. Modules from elsewhere, such as packages and Vite's own, aren't the app's.
 */
export function unnamedIn(moduleIds: readonly string[], src: string, cardCss: string): string[] {
  return moduleIds
    .filter((id) => !id.startsWith('\0'))
    .map((id) => relative(src, id.split('?')[0]).split(sep).join('/'))
    .filter((path) => path && !path.startsWith('../') && !isAbsolute(path) && /\.tsx?$/.test(path) && !cardCss.includes(`@source "./${path}"`));
}
