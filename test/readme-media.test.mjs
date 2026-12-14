// Twin of the README media check (internal/docscheck/readme_media_test.go),
// extended to docs/GETTING_STARTED.md. The README and the getting-started
// guide show diagrams and recordings as <picture> elements, so GitHub serves
// the light or the dark file by the reader's colour scheme. A picture's source
// is either a path in the checkout (docs/images/..., before the media move) or
// a Pages URL under https://orkstack.io/media/readme/ (after it), which
// is the file of the same name under site/public/media/readme/. What every
// reader downloads stays small: a diagram is at most 64 KiB, an animation
// 3 MiB, all of one document's together 10 MiB. Read by the site repository's tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ork, orkstackRoot, siteRoot } from './helpers/roots.mjs';
import { assertNoSymlink } from '../scripts/roots.mjs';

export const PAGES_PREFIX = 'https://orkstack.io/media/readme/';
// The other two places a document of orkstack may point into this site's
// public/ tree, as absolute URLs: the guide's retina webps and the README's logo.
export const MEDIA_PREFIX = 'https://orkstack.io/media/';
export const LOGO_PREFIX = 'https://orkstack.io/logo/';
const MEDIA_EXT = ['.svg', '.gif', '.webp'];
const SVG_MAX = 64 << 10;
const ANIMATION_MAX = 3 << 20;
const TOTAL_MAX = 10 << 20;

const pictureRE = /<picture>([\s\S]*?)<\/picture>/g;
const darkSrcRE = /<source media="\(prefers-color-scheme: dark\)" srcset="([^"]+)">/;
const lightImgRE = /<img alt="([^"]+)" src="([^"]+)"/;

/** Each <picture>'s [light, dark, alt], plus the problems of malformed ones. */
export function pictures(doc) {
	const out = [];
	const problems = [];
	for (const m of doc.matchAll(pictureRE)) {
		const dark = darkSrcRE.exec(m[1]);
		const light = lightImgRE.exec(m[1]);
		if (!dark || !light) {
			problems.push(`a <picture> lacks a dark <source> or a light <img alt src>:\n${m[0]}`);
			continue;
		}
		out.push([light[2], dark[1], light[1]]);
	}
	return { pictures: out, problems };
}

/**
 * Where a picture's source lies, as [root, path under it]: a Pages URL under
 * the media prefix is the same-named file of site/public/media/readme/, a
 * relative path is read from the document's own directory. Anything else (an
 * other host, a path that leaves its root) throws.
 */
export function locate(ref, docRel) {
	if (ref.startsWith(PAGES_PREFIX)) {
		const name = ref.slice(PAGES_PREFIX.length);
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`${ref} is not a file directly under ${PAGES_PREFIX}`);
		return [siteRoot, `public/media/readme/${name}`];
	}
	for (const [prefix, dir] of [[MEDIA_PREFIX, 'public/media/'], [LOGO_PREFIX, 'public/logo/']]) {
		if (!ref.startsWith(prefix)) continue;
		const name = ref.slice(prefix.length);
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`${ref} is not a file directly under ${prefix}`);
		return [siteRoot, dir + name];
	}
	if (/^[A-Za-z][A-Za-z0-9+.-]*:|^\/\//.test(ref)) throw new Error(`${ref} is remote and not under ${PAGES_PREFIX}`);
	if (ref.startsWith('/') || ref.includes('\\') || ref.includes('?') || ref.includes('#')) throw new Error(`${ref} is not a plain relative path`);
	const rel = path.posix.normalize(path.posix.join(path.posix.dirname(docRel), ref));
	if (rel === '..' || rel.startsWith('../')) throw new Error(`${ref} leaves the repository`);
	return [orkstackRoot, rel];
}

function statSize([root, rel]) {
	return statSync(assertNoSymlink(root, rel)).size;
}

/**
 * The dark twin of a light file: the same path with the `-light` that ends its
 * name (`-light.<ext>`, or `-light-2x.<ext>` for the retina file the guide
 * ships) replaced by `-dark`, and nothing else touched. A name without that
 * ending has no twin (null), so a directory that happens to say "light" or a
 * `-light-` inside the name is never the one replaced.
 */
export const darkOf = (light) => {
	const m = /^(.*-)light((?:-2x)?\.[A-Za-z0-9]+)$/.exec(light);
	return m ? `${m[1]}dark${m[2]}` : null;
};

/**
 * Every absolute URL of this site's media or logo a document uses, wherever it writes it (a picture, an image, a link),
 * that public/stable-urls.txt does not list: such a file may be moved or removed with no check refusing it, and the
 * document, on GitHub, would then show a broken picture. \`stable\` is the Set of listed paths under public/.
 */
export function unlistedUrls(docRel, doc, stable) {
	const out = [];
	for (const m of doc.matchAll(/https?:\/\/(?:www\.)?orkstack\.io\/(?:media|logo)\/[^\s"'<>)\]]*/gi)) {
		let rel;
		try {
			const [root, p] = locate(m[0], docRel);
			rel = root === siteRoot ? p.replace(/^public\//, '') : null;
		} catch (e) {
			out.push(`${docRel} uses ${m[0]}, which cannot be used: ${e.message}`);
			continue;
		}
		if (rel !== null && !stable.has(rel)) out.push(`${docRel} uses ${m[0]}, which is not in public/stable-urls.txt (add it there, or the file may be moved with nothing noticing)`);
	}
	return out;
}

/**
 * Every problem a document's pictures have. sizeOf(ref) returns a file's size
 * or throws; mode 'readme' also holds alt text, mode 'guide' the webp rule.
 */
export function check(docRel, doc, { sizeOf, webpOnly = false, stable }) {
	// Required: a check that is not told the list cannot say a URL is unlisted, and would pass whatever a document links.
	if (typeof stable?.has !== 'function') throw new TypeError('check: the set of stable URLs is required');
	const { pictures: pics, problems } = pictures(doc);
	let total = 0;
	if (pics.length === 0) problems.push(`${docRel} has no <picture>`);
	for (const [light, dark, alt] of pics) {
		const want = darkOf(light);
		if (want === null) problems.push(`${light} is not named *-light.<ext>: its dark twin cannot be told`);
		else if (dark !== want) problems.push(`the dark source of ${light} is ${dark}, want ${want}`);
		if (alt.length < 20) problems.push(`${light} has alt text ${JSON.stringify(alt)}: describe what it shows`);
		for (const f of [light, dark]) {
			let size;
			try {
				size = sizeOf(f, docRel);
			} catch (e) {
				problems.push(`${docRel} shows ${f}, which cannot be used: ${e.message}`);
				continue;
			}
			total += size;
			const limit = f.endsWith('.svg') ? SVG_MAX : ANIMATION_MAX;
			if (size > limit) problems.push(`${f} is ${size} bytes, over its ${limit}`);
			if (!MEDIA_EXT.some((e) => f.endsWith(e))) problems.push(`${f} is not one of ${MEDIA_EXT}`);
			if (webpOnly && !f.endsWith('.webp')) problems.push(`${f} is not .webp: the guide's pictures are webp`);
		}
	}
	problems.push(...unlistedUrls(docRel, doc, stable));
	if (total > TOTAL_MAX) problems.push(`${docRel}'s media are ${total} bytes in all, over ${TOTAL_MAX}`);
	return problems;
}

const realSize = (ref, docRel) => statSize(locate(ref, docRel));
const stableList = new Set(readFileSync(path.join(siteRoot, 'public/stable-urls.txt'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));

for (const [doc, opts] of [
	['README.md', {}],
	['docs/GETTING_STARTED.md', { webpOnly: true }],
]) {
	test(`${doc}: every picture has a dark source, its files exist and fit the budget`, () => {
		const text = ork(doc);
		assert.ok(pictures(text).pictures.length > 0, `${doc} has no <picture>`);
		assert.deepEqual(check(doc, text, { sizeOf: realSize, stable: stableList, ...opts }), []);
	});
}

test('the checks bite on planted pictures', () => {
	const pic = (light, dark, alt = 'A long enough description of the picture') =>
		`<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="${dark}">\n  <img alt="${alt}" src="${light}">\n</picture>\n`;
	const sizes = (m) => (ref) => {
		if (!(ref in m)) throw new Error('does not exist');
		return m[ref];
	};
	const URL = (n) => `${PAGES_PREFIX}${n}`;
	const everything = { has: () => true }; // the planted tests are about the pictures; the list has its own
	const run = (doc, m, opts = {}) => check('README.md', doc, { sizeOf: sizes(m), stable: everything, ...opts });

	// Both forms pass.
	assert.deepEqual(run(pic('docs/images/a-light.svg', 'docs/images/a-dark.svg'), { 'docs/images/a-light.svg': 10, 'docs/images/a-dark.svg': 10 }), []);
	assert.deepEqual(run(pic(URL('a-light.webp'), URL('a-dark.webp')), { [URL('a-light.webp')]: 10, [URL('a-dark.webp')]: 10 }), []);
	assert.deepEqual(run(pic('x-light-2x.webp', 'x-dark-2x.webp'), { 'x-light-2x.webp': 1, 'x-dark-2x.webp': 1 }, { webpOnly: true }), []);
	assert.deepEqual(run(pic('docs/images-light/a-light.svg', 'docs/images-light/a-dark.svg'), { 'docs/images-light/a-light.svg': 1, 'docs/images-light/a-dark.svg': 1 }), []);

	const ok = { 'a-light.svg': 1, 'a-dark.svg': 1 };
	const bites = [
		['no picture', 'text', ok],
		['no dark source', '<picture>\n<img alt="A long enough description of the picture" src="a-light.svg">\n</picture>', ok],
		['wrong dark twin', pic('a-light.svg', 'b-dark.svg'), { ...ok, 'b-dark.svg': 1 }],
		['dark equals light', pic('a.svg', 'a.svg'), { 'a.svg': 1 }],
		['light has no -light. in its name', pic('a.svg', 'a-dark.svg'), { 'a.svg': 1, 'a-dark.svg': 1 }],
		['-light- inside the name is not the twin marker', pic('x-light-y.webp', 'x-dark-y.webp'), { 'x-light-y.webp': 1, 'x-dark-y.webp': 1 }],
		['the retina suffix is kept on the dark twin', pic('x-light-2x.webp', 'x-dark.webp'), { 'x-light-2x.webp': 1, 'x-dark.webp': 1 }],
		['the directory is not where the twin changes', pic('l-light/a-light.svg', 'l-dark/a-light.svg'), { 'l-light/a-light.svg': 1, 'l-dark/a-light.svg': 1 }],
		['dark is the light file itself', pic('a-light.svg', 'a-light.svg'), { 'a-light.svg': 1 }],
		['dark twin in another extension', pic('a-light.svg', 'a-dark.webp'), { 'a-light.svg': 1, 'a-dark.webp': 1 }],
		['short alt', pic('a-light.svg', 'a-dark.svg', 'short'), ok],
		['missing file', pic('a-light.svg', 'a-dark.svg'), { 'a-light.svg': 1 }],
		['svg over 64 KiB', pic('a-light.svg', 'a-dark.svg'), { ...ok, 'a-light.svg': SVG_MAX + 1 }],
		['animation over 3 MiB', pic('a-light.gif', 'a-dark.gif'), { 'a-light.gif': ANIMATION_MAX + 1, 'a-dark.gif': 1 }],
		['unlisted extension', pic('a-light.png', 'a-dark.png'), { 'a-light.png': 1, 'a-dark.png': 1 }],
		['over 10 MiB together', pic('a-light.gif', 'a-dark.gif') + pic('b-light.gif', 'b-dark.gif') + pic('c-light.gif', 'c-dark.gif') + pic('d-light.gif', 'd-dark.gif'),
			Object.fromEntries(['a', 'b', 'c', 'd'].flatMap((n) => [[`${n}-light.gif`, 2800000], [`${n}-dark.gif`, 2800000]]))],
	];
	for (const [name, doc, m] of bites) assert.notDeepEqual(run(doc, m), [], `not refused: ${name}`);
	assert.notDeepEqual(run(pic('a-light.gif', 'a-dark.gif'), { 'a-light.gif': 1, 'a-dark.gif': 1 }, { webpOnly: true }), [], 'not refused: guide picture that is not webp');

	// The URL form: locate refuses what is not a file under the Pages prefix, and
	// maps one that is to the site's own media directory.
	assert.deepEqual(locate(URL('a-light.webp'), 'README.md'), [siteRoot, 'public/media/readme/a-light.webp']);
	assert.deepEqual(locate('docs/images/a.svg', 'README.md'), [orkstackRoot, 'docs/images/a.svg']);
	assert.deepEqual(locate('../site/public/media/a.webp', 'docs/GETTING_STARTED.md'), [orkstackRoot, 'site/public/media/a.webp']);
	for (const bad of [
		'https://example.com/media/readme/a.svg',
		'https://orkstack.io/media/other/a.svg',
		'https://orkstack.io/media/readme/sub/a.svg',
		'https://orkstack.io/media/readme/../a.svg',
		'http://orkstack.io/media/readme/a.svg',
		'//orkstack.io/media/readme/a.svg',
		'../../etc/passwd',
		'/etc/passwd',
	]) assert.throws(() => locate(bad, 'README.md'), undefined, `not refused: ${bad}`);
	assert.notDeepEqual(run(pic('https://example.com/a-light.svg', 'https://example.com/a-dark.svg'), {}), [], 'a remote picture is accepted');
	// A site URL the list does not name is refused, wherever the document writes it.
	const listed = new Set(['media/readme/a-light.webp', 'media/readme/a-dark.webp']);
	const ok2 = { [URL('a-light.webp')]: 1, [URL('a-dark.webp')]: 1 };
	assert.deepEqual(run(pic(URL('a-light.webp'), URL('a-dark.webp')), ok2, { stable: listed }), []);
	assert.match(run(pic(URL('a-light.webp'), URL('a-dark.webp')), ok2, { stable: new Set(['media/readme/a-light.webp']) }).join('\n'), /a-dark\.webp, which is not in public\/stable-urls\.txt/);
	assert.match(run(pic(URL('a-light.webp'), URL('a-dark.webp')) + '\n![logo](https://orkstack.io/logo/mark-colour-light.svg)\n', ok2, { stable: listed }).join('\n'), /logo\/mark-colour-light\.svg, which is not in public\/stable-urls\.txt/);
	assert.match(run('[x](https://orkstack.io/media/ui-x-2x.webp)', {}, { stable: listed }).join('\n'), /ui-x-2x\.webp, which is not in public/);
	assert.throws(() => check('README.md', pic('a-light.svg', 'a-dark.svg'), { sizeOf: sizes(ok) }), /stable URLs is required/);
	// Every spelling of the site's media address is seen: other schemes, hosts and cases are no way round the list.
	for (const u of ['http://orkstack.io/media/readme/a-light.webp', 'https://www.orkstack.io/media/readme/a-light.webp', 'HTTPS://ORKSTACK.IO/media/readme/a-light.webp', 'https://orkstack.io/MEDIA/readme/a-light.webp', 'https://OrkStack.io/logo/x.svg']) {
		assert.notDeepEqual(unlistedUrls('README.md', `![x](${u})`, new Set(['media/readme/a-light.webp'])), [], u);
	}
	// A real stat of a missing file fails rather than skips.
	assert.throws(() => realSize('docs/images/does-not-exist.svg', 'README.md'));
});
