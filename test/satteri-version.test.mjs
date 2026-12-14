// The checks render with the satteri the build renders with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { SATTERI_ENTRY, markdownToHtml } from '../scripts/satteri.mjs';

const require = createRequire(import.meta.url);

test('the checkers resolve satteri exactly as astro -> @astrojs/markdown-satteri does, and run it', () => {
	const astroDir = path.dirname(require.resolve('astro/package.json'));
	const renderer = createRequire(path.join(astroDir, 'package.json')).resolve('@astrojs/markdown-satteri');
	const theirs = createRequire(renderer).resolve('satteri');
	assert.equal(SATTERI_ENTRY, theirs);
	assert.match(SATTERI_ENTRY, /@astrojs[\\/]markdown-satteri[\\/]node_modules[\\/]satteri|node_modules[\\/]satteri/);
	assert.match(markdownToHtml('**a**', { features: { gfm: true } }).html, /<strong>a<\/strong>/);
});

test('package.json holds no top-level satteri of its own to drift from the build\'s', () => {
	const pkg = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPathSafe()), '..', 'package.json'), 'utf8'));
	assert.equal(pkg.dependencies?.satteri, undefined);
	assert.equal(pkg.devDependencies?.satteri, undefined);
});

function fileURLToPathSafe() {
	return new URL(import.meta.url).pathname;
}
