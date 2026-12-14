// The satteri this site is built with, and no other. Astro 7.4's renderer is
// @astrojs/markdown-satteri, which carries its own satteri (today a different
// version from any top-level copy), so the checks resolve satteri exactly as
// that package does: astro -> @astrojs/markdown-satteri -> satteri. A check
// that rendered with another version would judge bytes the build never emits.
// test/satteri-version.test.mjs holds this to the build's own resolution.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const here = createRequire(import.meta.url);
const astroRequire = createRequire(here.resolve('astro/package.json'));
const rendererRequire = createRequire(astroRequire.resolve('@astrojs/markdown-satteri'));
export const SATTERI_ENTRY = rendererRequire.resolve('satteri');
const mod = await import(pathToFileURL(SATTERI_ENTRY).href);
export const { markdownToHtml, markdownToMdast } = mod;
