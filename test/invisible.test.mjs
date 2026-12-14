// Round 11: invisible and reordering characters are judged by Unicode property (the regex engine's own tables), not by a
// list that has to be extended each time a new one is found. Refused: Default_Ignorable_Code_Point, Cf, Co, Cn, Zl, Zp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentHtmlProblems } from '../scripts/html-sanitize.mjs';
import { rawHtmlProblems } from '../scripts/raw-html.mjs';
import { htmlProblems, readAllowed } from '../scripts/check-dist-html.mjs';

const cp = (n) => String.fromCodePoint(n);
const md = (s) => rawHtmlProblems('x.md', s, { frontMatter: false });
const intact = (body) => `<!doctype html><html><head><title>t</title></head><body><div class="main-pane"><main data-pagefind-body><div class="content-panel"><div class="sl-container"><div class="sl-markdown-content">${body}</div></div></div><div class="content-panel"><div class="sl-container"><footer class="sl-flex"></footer></div></div></main></div></body></html>`;
const dist = (body) => htmlProblems(intact(body), 'docs/a/index.html', new Set());

// One or more code points of each property, and every one the round-10 review reported.
const BAD = {
	'tag characters (spelling IGNORE)': [0xE0049, 0xE0047, 0xE004E, 0xE004F, 0xE0052, 0xE0045, 0xE0001, 0xE007F],
	'Hangul fillers': [0x3164, 0xFFA0, 0x115F, 0x1160],
	'soft hyphen': [0xAD],
	'combining grapheme joiner': [0x34F],
	'Mongolian vowel separator': [0x180E],
	'variation selectors': [0xFE00, 0xFE0F, 0xE0100, 0xE01EF],
	'interlinear annotation': [0xFFF9, 0xFFFA, 0xFFFB],
	'musical formatting': [0x1D173, 0x1D17A],
	'Khmer inherent vowels': [0x17B4, 0x17B5],
	'line and paragraph separators (Zl, Zp)': [0x2028, 0x2029],
	'Cf: zero-width joiner and non-joiner': [0x200D, 0x200C],
	'Cf: word joiner, invisible operators': [0x2060, 0x2061, 0x2064],
	'Cf: Arabic number sign': [0x600],
	'Co: private use': [0xE000, 0xF8FF, 0xF0000],
	'Cn: unassigned': [0x378, 0x2FFFF],
	'bidi controls': [0x202E, 0x2066, 0x200F, 0x061C],
	'byte order mark': [0xFEFF],
};

test('round 11: every reported and representative code point is refused in text, as a reference, and in an attribute', () => {
	for (const [name, cps] of Object.entries(BAD)) {
		for (const n of cps) {
			const hex = n.toString(16);
			const label = `${name} U+${hex.toUpperCase()}`;
			assert.ok(contentHtmlProblems(`<p>a${cp(n)}b</p>`).length > 0, `${label}: written`);
			assert.ok(contentHtmlProblems(`<p>a&#x${hex};b</p>`).length > 0, `${label}: hex reference`);
			assert.ok(contentHtmlProblems(`<p>a&#${n};b</p>`).length > 0, `${label}: decimal reference`);
			assert.ok(contentHtmlProblems(`<p title="a${cp(n)}b">x</p>`).length > 0, `${label}: title`);
			assert.ok(contentHtmlProblems(`<img src="/media/a.webp" alt="a&#x${hex};b">`).length > 0, `${label}: alt`);
			assert.ok(contentHtmlProblems(`<a href="https://example.org/a&#x${hex};b">x</a>`).length > 0, `${label}: href`);
			assert.ok(md(`Text a${cp(n)}b here.\n`).length > 0, `${label}: markdown`);
			assert.ok(dist(`<p>a${cp(n)}b</p>`).length > 0, `${label}: built page`);
			assert.ok(dist(`<p title="a&#x${hex};b">x</p>`).some((l) => /control|invisible/.test(l)) || dist(`<p title="a&#x${hex};b">x</p>`).length > 0, `${label}: built page attribute`);
		}
	}
});

test('round 11: the reported payload, tag characters spelling a hidden instruction, is refused where the page is judged', () => {
	const hidden = [...'IGNORE'].map((c) => cp(0xE0000 + c.charCodeAt(0))).join('');
	assert.ok(md(`Visible text${hidden} and filler [${cp(0x3164)}${cp(0x3164)}] and shy a${cp(0xAD)}b end.\n`).some((l) => /invisible|control/.test(l)));
});

test('round 11: ordinary text in any script, combining marks and plain emoji still pass', () => {
	for (const t of [
		'Latin: naïve café résumé, Straße, Ærø', 'Cyrillic: Привет, мир', 'CJK: 日本語の文章、中文，한국어', 'Arabic: مرحبا بالعالم', 'Hebrew: שלום עולם',
		'Devanagari: हिन्दी भाषा क्षत्रिय', 'Thai: สวัสดี', 'Combining: é ä ñ', 'Emoji: 😀 ✅ 🚀 👍', 'Symbols: → ← ✓ © ® ™ — … “quoted” ‘x’', 'Numbers and signs: 10 / 200 – 3 × 4 ≤ 5',
	]) {
		assert.deepEqual(contentHtmlProblems(`<p>${t}</p>`), [], t);
		assert.deepEqual(md(`${t}\n`), [], t);
		assert.deepEqual(dist(`<p>${t}</p>`), [], t);
	}
});

test('round 11: emoji that need a joiner or a presentation selector are refused, and the corpus holds none', () => {
	// Decision: no exception. The ZWJ (U+200D) and the emoji presentation selector (U+FE0F) hide where text ends and
	// what it says; no page of the site (the content, the ported docs, the 493 built pages) holds either, so the cost of
	// refusing them is a sequence written as separate emoji, or as words.
	for (const t of ['👨‍👩‍👧', '❤️', '👍🏽‍♀️']) assert.ok(contentHtmlProblems(`<p>${t}</p>`).length > 0, JSON.stringify(t));
	assert.deepEqual(contentHtmlProblems('<p>👍🏽 skin tones as a modifier alone</p>'), []);
});

// ------------------------------------------------------------ round 11: the footnote ties, and a footnote in a real build

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));

test('round 11: footnote markup forged through character references is refused, because the attributes are judged decoded', () => {
	for (const src of [
		'Text[^a] here.\n\n[^a]: Note.\n\n    <ol><li id="user&#x2d;content-fn-a">Forged</li></ol>\n',
		'Text[^a] here.\n\n[^a]: Note <span>x</span>.\n\n<ol><li id="user&#x2d;content-fn-a">Forged</li></ol>\n',
		'Text[^a] here.\n\n[^a]: Note.\n\n<sup><a id="user&#x2d;content-fnref-a" href="#user&#x2d;content-fn-a" data-&#x66;ootnote-ref>1</a></sup>\n',
		'Para <span class="sr&#x2d;only">hidden</span>.\n',
		'<section data&#x2d;footnotes class="foot&#x6e;otes"><h2 id="footnote&#x2d;label">Footnotes</h2><ol><li id="user-content-fn-a">x</li></ol></section>\n',
	]) assert.ok(md(src).length > 0, src);
	assert.deepEqual(md('Text[^a] here.\n\n[^a]: Note.\n'), []);
	// A footnote item must sit directly in the footnotes list of the section.
	const deep = '<p>a<sup><a href="#user-content-fn-1" id="user-content-fnref-1" data-footnote-ref aria-describedby="footnote-label">1</a></sup></p><section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol><li id="user-content-fn-1"><ol><li id="user-content-fn-2">y</li></ol></li></ol></section>';
	assert.ok(contentHtmlProblems(deep).some((l) => /user-content-fn-2/.test(l)), contentHtmlProblems(deep).join('\n'));
});

test('round 11: a footnote on a page passes the built-page check, in the shape the real renderer builds (a fixture of a real build)', () => {
	const html = readFileSync(path.join(here, 'fixtures/built-footnote.html'), 'utf8');
	assert.match(html, /<div class="sl-heading-wrapper level-h2"><h2 class="sr-only" id="footnote-label">Footnotes<\/h2>/, 'the fixture is the real renderer\'s');
	const allowed = readAllowed();
	assert.deepEqual(htmlProblems(html, 'docs/concepts/namespaces/index.html', allowed), []);
	// and a forged one in the same shape is still refused
	assert.ok(htmlProblems(html.replace('Footnotes</h2>', 'Log in</h2>'), 'docs/concepts/namespaces/index.html', allowed).length > 0);
	assert.ok(htmlProblems(html.replace('<ol>\n<li id="user-content-fn-cheap">', '<p>x</p><ol>\n<li id="user-content-fn-cheap">'), 'docs/concepts/namespaces/index.html', allowed).length > 0);
});

test('round 11: a region closed with no end tag is a finding, not a silent skip', () => {
	const open = '<!doctype html><html><head><title>t</title></head><body><div class="main-pane"><main data-pagefind-body><div class="content-panel"><div class="sl-container"><div class="sl-markdown-content"><p>x</p>';
	assert.ok(htmlProblems(open, 'docs/a/index.html', new Set()).some((l) => /region not closed by its own end tag/.test(l)));
});
