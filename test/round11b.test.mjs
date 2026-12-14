// Round 11, second part (the round-10 TypeScript review): the tokenizer follows the tree builder's namespaces, the
// fragment is parsed in the context the page puts it in, every message says what to do, and the survivors of the
// mutation run are killed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { contentHtmlProblems } from '../scripts/html-sanitize.mjs';
import { rawHtmlProblems, rawHtmlFindings } from '../scripts/raw-html.mjs';
import { htmlProblems, runningMarkup, readAllowed, pagefindProblems } from '../scripts/check-dist-html.mjs';
import * as rules from '../scripts/html-rules.mjs';
import { stableUrlProblems, baseCommit, baseState, trackedPublic } from '../scripts/check-stable-urls.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const md = (s) => rawHtmlProblems('x.md', s, { frontMatter: false });
const allowed = readAllowed();
const intact = (body) => `<!doctype html><html><head><title>t</title></head><body><div class="main-pane"><main data-pagefind-body><div class="content-panel"><div class="sl-container"><div class="sl-markdown-content">${body}</div></div></div><div class="content-panel"><div class="sl-container"><footer class="sl-flex"></footer></div></div></main></div></body></html>`;
const dist = (body) => htmlProblems(intact(body), 'docs/a/index.html', allowed);
const agree = rules.agreementProblems;

// ------------------------------------------------------------ 1. the tokenizer switches only for an HTML element

const SVG_TITLE_BODY = '<svg><title><body hidden inert style="transform:rotate(180deg)"></title></svg>';
const SVG_TITLE_HTML = '<svg><title><html lang="ar" style="filter:invert(1)"></title></svg>';
const SVG_STYLE_DIV = '<svg><style></div></style></svg>';

test('round 11: markup inside an SVG title or style is markup, not text: the checker reads what the browser reads', () => {
	for (const h of [SVG_TITLE_BODY, SVG_TITLE_HTML, SVG_STYLE_DIV]) {
		assert.ok(agree(h).length > 0, `agreement: ${h}`);
		assert.ok(contentHtmlProblems(`<p>a</p>${h}`).length > 0, `content: ${h}`);
		assert.ok(md(`Text\n\n${h}\n\nafter\n`).length > 0, `markdown: ${h}`);
		assert.ok(dist(h).length > 0, `built page: ${h}`);
	}
	assert.match(agree(SVG_TITLE_BODY).join(), /<body>/);
	assert.match(agree(SVG_STYLE_DIV).join(), /stray <\/div>/);
});

test('round 11: the same words in an HTML title, style, textarea are text, and an SVG title with text is fine', () => {
	for (const h of ['<title><body hidden></title>', '<style></div></style>', '<textarea></div></textarea>', '<svg><title>a plain title</title></svg>', '<svg><style>a { fill: red }</style></svg>', '<svg><g><title>x</title></g></svg>']) {
		assert.deepEqual(agree(h), [], h);
	}
	// A self-closing slash on an HTML raw-text tag is ignored by the parser: its content is text (the old false positive is gone).
	assert.deepEqual(agree('<style/></div></style>'), []);
});

test('round 11: start tags are counted with the tree builder\'s own text elements (an SVG title is not one)', () => {
	assert.equal(rules.startTagCounts('<html><head><title><body></title></head><body></body></html>', ['body']).body, 1);
	assert.equal(rules.startTagCounts(`<html><head></head><body><p>x</p>${SVG_TITLE_BODY}</body></html>`, ['body']).body, 2);
	assert.equal(rules.startTagCounts(`<html><head></head><body><p>x</p><style><body></style></body></html>`, ['body']).body, 1);
	// the dist check refuses a second body start tag that only an SVG title hides
	const f = dist(SVG_TITLE_BODY).join('\n');
	assert.match(f, /second <body> start tag|ignores or changes/);
	assert.ok(runningMarkup('<svg><title><iframe src="https://example.org/"></title></svg>').some((l) => /iframe/.test(l)));
});

// ------------------------------------------------------------ 2. the fragment is parsed in the context the page puts it in

test('round 11: a table part with no table around it is dropped by the page, so it is refused', () => {
	for (const h of ['<td>x</td>', '<tr><td>x</td></tr>', '<caption>x</caption>', '<col>', '<tbody><tr><td>x</td></tr></tbody>', '<th>x</th>']) {
		assert.ok(agree(h).some((l) => /the parser ignores/.test(l)), h + ' ' + agree(h).join());
		assert.ok(md(`${h}\n`).length > 0, h);
	}
	for (const ok of ['<table><tr><td>x</td></tr></table>', '<table><caption>c</caption><colgroup><col></colgroup><tr><th>a</th></tr></table>']) assert.deepEqual(agree(ok), [], ok);
});

test('round 11: a tag foster-parented out of a table is read where the parser puts it: not a finding of its own', () => {
	assert.deepEqual(agree('<table><div>x</div></table>'), []);
});

// ------------------------------------------------------------ 3. a built region with no end tag of its own

test('round 11: a built page whose region is not closed by its own end tag is one finding', () => {
	const open = '<!doctype html><html><head><title>t</title></head><body><div class="main-pane"><main data-pagefind-body><div class="content-panel"><div class="sl-container"><div class="sl-markdown-content"><p>x</p>';
	assert.ok(htmlProblems(open, 'docs/a/index.html', allowed).some((l) => /region not closed by its own end tag/.test(l)));
});

// ------------------------------------------------------------ 4. messages that say what to do

test('round 11: an element closed by the tag that follows it is told to write its end tag, and is not "past the end of this text"', () => {
	for (const [h, tag] of [['<p>one\n<p>two</p>', 'p'], ['<ul><li>a<li>b</li></ul>', 'li'], ['<dl><dt>a<dd>b</dd></dl>', 'dt'], ['<p><div>x</div></p>', 'p']]) {
		const f = agree(h);
		assert.ok(f.some((l) => l.includes(`write the explicit </${tag}>`)), `${h}: ${f.join(' | ')}`);
		assert.ok(f.some((l) => l.includes(`<${tag}> that is never closed`)), `${h}: ${f.join(' | ')}`);
		assert.ok(!f.some((l) => /past the end of this text/.test(l) && l.includes(`<${tag}>`)), `${h}: ${f.join(' | ')}`);
	}
	// at the end of a text it is still "never closed"
	assert.ok(agree('<div>x').some((l) => /<div> that is never closed.*past the end of this text.*write the explicit <\/div>/.test(l)));
});

test('round 11: a stray end tag says what it is: a layout element only for a layout name; a misnested one says to nest', () => {
	const layout = agree('a </div> b').join();
	assert.match(layout, /stray <\/div>.*layout/);
	const inline = agree('<b><i>x</b></i>').join();
	assert.match(inline, /stray <\/i>/);
	assert.doesNotMatch(inline, /layout/);
	assert.match(inline, /nest|close the inner/);
});

test('round 11: a renamed or dropped start tag names what the parser makes of it', () => {
	const image = agree('<image src="/media/a.webp">').join();
	assert.match(image, /<image>/);
	assert.match(image, /<img>/);
	assert.doesNotMatch(image, /body|html/);
	assert.match(agree('<body hidden>').join(), /body/);
});

test('round 11: a stray end tag is reported at the line it is on, not at the top of its block', () => {
	const src = '<p>\nfirst\n</div> second\n</p>\n';
	const f = rawHtmlFindings('x.md', src, { frontMatter: false });
	assert.ok(f.length > 0);
	assert.equal(f[0].line, 3, JSON.stringify(f));
});

// ------------------------------------------------------------ 5. strayEndTags is gone; the stray-tag tests target the live check

test('round 11: the unused strayEndTags is deleted', () => {
	assert.equal(rules.strayEndTags, undefined);
});

const strays = (h) => agree(h).map((l) => /stray <\/([a-z0-9]+)>/.exec(l)?.[1]).filter(Boolean);
test('round 8 (retargeted at the live check): the text of a text element holds no end tag that counts, and one that follows it does', () => {
	for (const h of ['<textarea></div></textarea>', '<title></main></title>', '<style></div></style>', '<xmp></div></xmp>', '<noembed></div></noembed>', '<noframes></div></noframes>', '<!-- </div> -->']) assert.deepEqual(strays(h), [], h);
	assert.deepEqual(strays('<textarea></div></textarea></div>'), ['div']);
	assert.deepEqual(strays('<style>x</style></style>'), ['style']);
	assert.deepEqual(strays('<div></main></div>'), ['main']);
});

// ------------------------------------------------------------ 6. the stable-URL base of an unrelated HEAD

const G = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
function repo() {
	const dir = mkdtempSync(path.join(tmpdir(), 'stable-git-'));
	G(dir, 'init', '-q', '-b', 'main');
	const put = (rel, body = 'x') => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), body); };
	put('public/a.svg'); put('public/b.svg'); put('public/stable-urls.txt', 'a.svg\nb.svg\n'); put('ORKSTACK_REF', 'v1\n');
	G(dir, 'add', '-A'); G(dir, 'commit', '-q', '-m', 'seed');
	put('README.md', 'two'); G(dir, 'add', '-A'); G(dir, 'commit', '-q', '-m', 'two');
	return { dir, put, problems: () => stableUrlProblems({ publicDir: path.join(dir, 'public'), listText: 'b.svg\n', base: baseState(dir), tracked: trackedPublic(dir) }) };
}

test('round 11: an orphan root commit that drops a file does not pass as "no base"', () => {
	const r = repo();
	G(r.dir, 'checkout', '-q', '--orphan', 'evil');
	G(r.dir, 'rm', '-q', '-f', 'public/a.svg');
	G(r.dir, 'commit', '-q', '-m', 'evil root');
	assert.notEqual(baseCommit(r.dir), 'none');
	assert.equal(baseCommit(r.dir), null);
	assert.match(r.problems().join('\n'), /base of this change could not be read/);
});

test('round 11: a graft that cuts the history is not "no base" either, and a one-commit repository still is', () => {
	const r = repo();
	G(r.dir, 'replace', '--graft', 'HEAD');
	assert.notEqual(baseCommit(r.dir), 'none');
	const one = mkdtempSync(path.join(tmpdir(), 'stable-one-'));
	G(one, 'init', '-q', '-b', 'main');
	writeFileSync(path.join(one, 'f'), 'x');
	G(one, 'add', '-A'); G(one, 'commit', '-q', '-m', 'only');
	assert.equal(baseCommit(one), 'none');
});

// ------------------------------------------------------------ 7. test temp dirs are removed when the process is killed

test('round 11: a test process ended by SIGTERM or SIGINT removes the directories it made', async () => {
	for (const sig of ['SIGTERM', 'SIGINT']) {
		const script = `import { mkdtempSync } from ${JSON.stringify(path.join(here, 'helpers/tmpdirs.mjs'))};
import { tmpdir } from 'node:os';
import path from 'node:path';
const d = mkdtempSync(path.join(tmpdir(), 'killed-'));
console.log(d);
setInterval(() => {}, 1000);`;
		const base = mkdtempSync(path.join(tmpdir(), 'killer-'));
		const file = path.join(base, 'child.mjs');
		writeFileSync(file, script);
		const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'inherit'] });
		const [chunk] = await once(child.stdout, 'data');
		const made = String(chunk).trim();
		assert.ok(existsSync(made));
		child.kill(sig);
		const [code, signal] = await once(child, 'exit');
		assert.equal(signal, sig, `${sig}: the process still ends by the signal (code ${code})`);
		assert.equal(existsSync(made), false, `${sig}: the directory is removed`);
	}
});

// ------------------------------------------------------------ 8. footnote back links and references

const REF = (extra = 'data-footnote-ref') => `<p>a<sup><a href="#user-content-fn-1" id="user-content-fnref-1" ${extra} aria-describedby="footnote-label">1</a></sup></p>`;
const SECTION = (li) => `<section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol>${li}</ol></section>`;
const LI = ({ id = 'user-content-fn-1', href = '#user-content-fnref-1', label = 'Back to reference 1' } = {}) =>
	`<li id="${id}"><p>x <a href="${href}" data-footnote-backref aria-label="${label}" class="data-footnote-backref">↩</a></p></li>`;

test('round 11: a footnote back link goes to a real reference, from its own item; a reference carries data-footnote-ref', () => {
	assert.deepEqual(contentHtmlProblems(REF() + SECTION(LI())), []);
	// no such reference
	assert.ok(contentHtmlProblems(REF() + SECTION(LI({ href: '#user-content-fnref-zzz' }))).length > 0);
	// the reference exists but the back link sits in another item
	assert.ok(contentHtmlProblems(REF() + SECTION(LI({ id: 'user-content-fn-2' }))).length > 0);
	// a reference that lacks the attribute is no reference (F5)
	assert.ok(contentHtmlProblems(REF('') + SECTION(LI())).length > 0);
	// a back link with no reference on the page at all
	assert.ok(contentHtmlProblems(SECTION(LI())).length > 0);
});

test('round 11: the back link label is exactly "Back to reference <label>": no prefix, no extra words', () => {
	for (const label of ['Back to reference', 'Back to references 1', 'Back to reference 1 now', 'Back to reference 1 and log in', 'Back to reference  ', 'Back to referenceX']) {
		assert.ok(contentHtmlProblems(REF() + SECTION(LI({ label }))).length > 0, JSON.stringify(label));
	}
});

// ------------------------------------------------------------ 10. survivors of the mutation run

test('round 11 (A1b): a start tag the parser renames is refused by name, not only when it is dropped', () => {
	assert.ok(agree('<image src="/media/a.webp">').length > 0);
});

test('round 11 (A3v): the void elements the renderer writes need no end tag, each of them', () => {
	for (const h of ['<p>a<wbr>b</p>', '<table><colgroup><col></colgroup></table>', '<video><source src="/media/a.webm"></video>', '<p>a<br>b<hr></p>'.replace('<hr>', ''), '<hr>', '<img src="/media/a.webp" alt="x">', '<input type="checkbox" disabled>', '<audio><track src="/a.vtt"></audio>']) {
		assert.deepEqual(agree(h), [], h);
	}
});

test('round 11 (A3f2, A3f3): a foreign element is closed like any other, and a name that is void in HTML is no excuse in SVG', () => {
	assert.ok(agree('<svg><g></svg>').some((l) => /<g> that/.test(l)));
	assert.ok(agree('<svg><source></svg>').some((l) => /<source>/.test(l)));
	assert.ok(agree('<svg><link></svg>').some((l) => /<link>/.test(l)));
	assert.deepEqual(agree('<svg><g/><path d="M0 0"/></svg>'), []);
});

test('round 11 (A3u4): in a built page an attribute-free unknown element is prose, a known or attributed one is not', () => {
	assert.deepEqual(dist('<p>pass a <hex> value</p>'), []);
	assert.ok(dist('<p>pass a <hex class="x"> value</p>').length > 0);
	assert.ok(dist('<p>pass a <b> value</p>').length > 0);
	assert.ok(agree('<p>pass a <hex> value</p>').some((l) => /<hex>/.test(l)), 'outside a built page it is refused');
});

test('round 11 (A7): an element left to be closed by what follows is refused: no <p>, <li>, <dt> is implied', () => {
	for (const h of ['<p>a<p>b</p>', '<ul><li>a<li>b</li></ul>', '<dl><dt>a<dd>b</dd></dl>']) assert.ok(agree(h).length > 0, h);
	assert.ok(md('<p>one\n<p>two\n').length > 0);
	assert.ok(md('<ul><li>a<li>b</ul>\n').length > 0);
});

test('round 11 (R3): dir="auto" is the code renderer\'s, on a <code>, and nowhere else; any other direction is refused', () => {
	assert.deepEqual(dist('<pre><code dir="auto">x</code></pre>'), []);
	for (const el of ['p', 'span', 'div', 'pre', 'li']) assert.ok(dist(`<${el} dir="auto">x</${el}>`).length > 0, el);
	for (const v of ['rtl', 'ltr', 'auto ']) assert.ok(dist(`<code dir="${v}">x</code>`).length > 0, v);
});

test('round 11 (S10): noembed and noframes hold text to their own end tag, as the tree builder reads them', () => {
	assert.deepEqual(agree('<noembed></div></noembed>'), []);
	assert.deepEqual(agree('<noframes></div></noframes>'), []);
	assert.deepEqual(strays('<noembed></noembed></div>'), ['div']);
});

test('round 11 (W4, W7, W12): every running element is refused by name, in the tokens and in the tree, and the SVG source attributes by name', () => {
	for (const n of ['iframe', 'object', 'embed', 'math', 'meta', 'base', 'link', 'style', 'form', 'portal', 'frame', 'frameset', 'animate', 'set', 'animatemotion', 'animatetransform']) {
		assert.ok(runningMarkup(`<${n}>`).some((l) => l.includes(`<${n}>`)), n);
	}
	assert.ok(runningMarkup('<svg><title><iframe src="https://example.org/x"></iframe></title></svg>').some((l) => /iframe/.test(l)));
	for (const a of ['values', 'to', 'from', 'by']) assert.ok(runningMarkup(`<p ${a}="javascript:alert(1)">x</p>`).length > 0, a);
	// the tree's own elements, which no start tag of the text names: a <noscript>'s children are text, and a <template>'s are in its content
	assert.ok(runningMarkup('<template><iframe src="x"></iframe></template>').some((l) => /iframe/.test(l)));
});

test('round 11 (W15): a filter whose name or value holds a closing angle bracket alone is refused', () => {
	const frag = (o) => gzipSync(Buffer.concat([Buffer.from('pagefind_dcd'), Buffer.from(JSON.stringify(o))]));
	assert.deepEqual(pagefindProblems(frag({ url: '/docs/a/', content: 'x', filters: { kind: ['guide'] } }), 'f.pf_fragment'), []);
	assert.ok(pagefindProblems(frag({ url: '/docs/a/', content: 'x', filters: { kind: ['a>b'] } }), 'f.pf_fragment').some((l) => /value with markup/.test(l)));
	assert.ok(pagefindProblems(frag({ url: '/docs/a/', content: 'x', filters: { 'k>': ['a'] } }), 'f.pf_fragment').some((l) => /value with markup/.test(l)));
});
