// Round 9/10: the judge reads content as a FRAGMENT, but the page reads it inside a whole document. Anything the
// fragment parser drops, implies or reconstructs still acts on the page. Held by one invariant: the tokens and the
// tree agree (scripts/html-rules.mjs `agreementProblems`). Payloads: the three reviewed MEDIUMs, bidi, and the lows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentHtmlProblems } from '../scripts/html-sanitize.mjs';
import { rawHtmlProblems } from '../scripts/raw-html.mjs';
import { htmlProblems, runningMarkup as runningMarkupOf } from '../scripts/check-dist-html.mjs';
import * as rules from '../scripts/html-rules.mjs';

const md = (s) => rawHtmlProblems('x.md', s, { frontMatter: false });
const intact = (body) => `<!doctype html><html><head><title>t</title></head><body><div class="main-pane"><main data-pagefind-body><div class="content-panel"><div class="sl-container"><div class="sl-markdown-content">${body}</div></div></div><div class="content-panel"><div class="sl-container"><footer class="sl-flex"></footer></div></div></main></div></body></html>`;
const dist = (body) => htmlProblems(intact(body), 'docs/a/index.html', new Set());

test('round 10: a start tag the fragment parser drops (body, html, head, frameset) is refused, alone or inline', () => {
	for (const t of [
		'<body style="transform:rotate(180deg)" class="Qbodycls">', '<html style="filter:invert(1)">', 'Text <body style="transform:rotate(180deg)"> more',
		'<body hidden>', '<body inert>', '<body dir="rtl">', '<body data-pagefind-ignore>', '<body background="https://example.org/a.png">', '<head>', '<frameset>',
		'x <html lang="ar"> y',
	]) {
		const f = md(`Qb text\n\n${t}\n\nQb after\n`);
		assert.ok(f.some((l) => /the parser ignores/.test(l)), `${t}: ${f.join(' | ')}`);
	}
});

test('round 10: an element that is never closed is refused, at the end of a page and at a chunk boundary', () => {
	for (const t of ['Qfmt text <s><mark><sup>Qfmtend', '<b>x', '<div>x', '<span>x\n\nmore']) {
		const f = md(`${t}\n`);
		assert.ok(f.some((l) => /never closed/.test(l)), `${t}: ${f.join(' | ')}`);
	}
	assert.ok(contentHtmlProblems('<p>a <s><mark><sup>b</p>').some((l) => /never closed/.test(l)));
	assert.deepEqual(contentHtmlProblems('<p>a <s><mark><sup>b</sup></mark></s></p>'), []);
});

test('round 10: bidirectional controls are refused whether written, referenced by number, or reached by dir', () => {
	for (const t of [
		'<p>Qbidi visit &#x202E;gro.elpmaxe//:sptth&#x202C; to reset</p>', '<p>Qbidi &#8238;x&#8236;</p>', '<p>a &#x200F; b</p>', '<p>a &#x061C; b</p>', '<p>a &#x2066;b&#x2069;</p>',
		'<p>a &#xFEFF; b</p>', '<p>a &#x200B; b</p>', '<p>a &#x2060; b</p>', '<p>a &#x200E; b</p>',
		'<a href="https://example.org/&#x202E;x">y</a>', '<p title="a&#x202E;b">y</p>',
		'<span dir="rtl">10 / 200</span>', '<span dir="rtl">orkstack.io&#x200F;/&#x200F;evil.example</span>', '<p dir="auto">x</p>', '<bdo dir="rtl">x</bdo>',
	]) {
		const f = md(`${t}\n`);
		assert.ok(f.length > 0, t);
	}
	assert.ok(contentHtmlProblems('<p>a &#x202E; b</p>').some((l) => /bidirectional|invisible/.test(l)));
	assert.ok(contentHtmlProblems('<span dir="rtl">x</span>').some((l) => /dir/.test(l)));
});

test('round 10: the same in the built page: an unclosed element and a bidi control in the content region are refused', () => {
	assert.ok(dist('<p>x</p><s><mark><sup>Qfmtend').some((l) => /never closed/.test(l)));
	assert.ok(dist('<p>Qbidi &#x202E;gro.elpmaxe&#x202C;</p>').some((l) => /bidirectional|invisible/.test(l)));
	assert.ok(dist('<p>x</p><body style="transform:rotate(180deg)">').some((l) => /the parser ignores|second <body>/.test(l)));
	const second = intact('<p>x</p>').replace('<body>', '<body><body style="x">');
	assert.ok(htmlProblems(second, 'docs/a/index.html', new Set()).some((l) => /second <body>|<body> start tag/.test(l)));
	const secondHtml = intact('<p>x</p>').replace('<head>', '<html style="filter:invert(1)"><head>');
	assert.ok(htmlProblems(secondHtml, 'docs/a/index.html', new Set()).some((l) => /second <html>|<html> start tag/.test(l)));
	assert.deepEqual(dist('<p>x <em>y</em></p><ul><li>a</li></ul>'), []);
});

test('round 10: the lows: more running elements and svg value attributes in the words, and hand-written footnotes', async () => {
	const { runningMarkup } = await import('../scripts/check-dist-html.mjs');
	for (const t of ['<meta http-equiv="refresh" content="0;url=https://example.org/">', '<base href="https://example.org/">', '<link rel="stylesheet" href="https://example.org/a.css">', '<style>x{}</style>', '<form action="/x">', '<portal src="/x">', '<frame src="/x">', '<svg><animate attributeName="href" values="javascript:alert(1)"></animate></svg>', '<svg><set attributeName="href" to="javascript:alert(1)"></set></svg>', '<svg><animate attributeName="href" from="javascript:1" to="/x"></animate></svg>', '<script>alert(1)</script>', '<script src="/a.js"></script>', '<a href="data:text/html,x">x</a>', '<a href="vbscript:x">x</a>', '<img src=" DATA:image/svg+xml,x">', '<x to="javascript:alert(1)">', '<x values="/a; javascript:1">', '<x by=" JavaScript:1">']) {
		assert.ok(runningMarkup(t).length > 0, t);
	}
	assert.deepEqual(runningMarkup('the <script></script> element and <a href="/docs/">x</a>'), [], 'an empty script with no src runs nothing');
	const fn = (label, back) => `<p>a<sup><a href="#user-content-fn-1" id="user-content-fnref-1" data-footnote-ref aria-describedby="footnote-label">1</a></sup></p><section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol><li id="user-content-fn-1"><p>x <a href="#user-content-fnref-1" data-footnote-backref aria-label="${back}" class="data-footnote-backref">↩</a></p></li></ol></section>`;
	assert.deepEqual(md('a[^1]\n\n[^1]: x\n'), []);
	assert.ok(contentHtmlProblems(fn('x', 'Click here to log in')).length > 0, 'a backref label that says something else');
	assert.ok(md(fn('x', 'Back to reference 1')).length > 0, 'hand-written footnotes are refused outright: markdown writes them');
});

test('round 10: agreementProblems on its own', () => {
	const agreementProblems = (h) => rules.agreementProblems(h);
	assert.deepEqual(agreementProblems('<p>a</p><ul><li>b</li></ul><img src="/a.png"><br>'), []);
	assert.ok(agreementProblems('<body>').length > 0);
	assert.ok(agreementProblems('<div>x').length > 0);
	assert.ok(agreementProblems('x</div>').length > 0);
});

test('round 10: a built page\'s region may hold an unknown attribute-free element left open (the CLI reference\'s `<hex>`), and nothing else left open', () => {
	const open = (h) => rules.agreementProblems(h, { unknownOpenOk: true });
	assert.deepEqual(open('<p>labels ork.orker=run-<hex>, from its own</p>'), []);
	assert.ok(open('<p>x <b>y</p>').some((l) => /never closed/.test(l)), 'a formatting element');
	assert.ok(open('<p>x <hex class="a">y</p>').some((l) => /never closed/.test(l)), 'an unknown element with an attribute');
	assert.ok(open('<div>x').some((l) => /never closed/.test(l)));
	assert.ok(rules.agreementProblems('<p><hex>y</p>').some((l) => /never closed/.test(l)), 'a site text allows none');
	const d = dist('<dl><dt>a<dd>b</dl><p><b>x');
	assert.ok(d.some((l) => /never closed/.test(l)));
});
test('round 10: counts of start tags and a dir that is not the code renderer\'s', () => {
	assert.deepEqual(rules.startTagCounts('<html><body><script>"<body>"</script><body>', ['html', 'body']).body, 2);
	assert.ok(dist('<pre><code dir="rtl">x</code></pre>').some((l) => /only the code renderer's dir="auto"/.test(l)));
	assert.deepEqual(dist('<pre><code dir="auto">x</code></pre>'), []);
});

test('round 10: text elements hide their content from the tokens as the tree builder does, and a template\'s content is part of the tree', () => {
	for (const h of ['<script>a</div></script>', '<iframe></div></iframe>', '<noscript></main></noscript>', '<textarea></div></textarea>', '<title></div></title>', '<xmp></div></xmp>', '<template><div>x</div></template>']) {
		assert.deepEqual(rules.agreementProblems(h), [], h);
	}
	// What follows a text element's own end tag is read as markup again.
	for (const h of ['<script></script></div>', '<iframe></iframe></div>', '<noscript></noscript></div>']) assert.ok(rules.agreementProblems(h).some((l) => /stray <\/div>/.test(l)), h);
	// plaintext never ends: its content is text to the end, and the element itself is never closed.
	assert.ok(rules.agreementProblems('<plaintext></div>').some((l) => /<plaintext> that is never closed/.test(l)));
	assert.deepEqual(rules.agreementProblems('<plaintext></div>').filter((l) => /stray/.test(l)), []);
});

test('round 10: known false positive, documented and failing closed: misnested formatting', () => {
	// The adoption agency closes `<i>` before `</b>`: the later `</i>` closes nothing at its own offset. Refused, not wrong.
	assert.ok(rules.agreementProblems('<b><i>x</b></i>').some((l) => /stray <\/i>/.test(l)));
	// An HTML parser ignores the slash of `<style/>` (its content is text to `</style>`), and so does the check since round 11.
	assert.deepEqual(rules.agreementProblems('<style/></div></style>'), []);
});

// ------------------------------------------------------------ round 10: the shapes the renderer's footnotes and the dist ids are held to

const SEC = (li, extra = '') => `<p>a<sup><a href="#user-content-fn-1" id="user-content-fnref-1" data-footnote-ref aria-describedby="footnote-label">1</a></sup></p><section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol>${li}</ol></section>${extra}`;
const LI = (href = '#user-content-fnref-1') => `<li id="user-content-fn-1"><p>x <a href="${href}" data-footnote-backref aria-label="Back to reference 1" class="data-footnote-backref">↩</a></p></li>`;

test('round 10: the footnote shapes: the back link goes to its reference, the item is in the list, the ids are one token', () => {
	assert.deepEqual(contentHtmlProblems(SEC(LI())), []);
	// a back link with the renderer's class that goes elsewhere
	assert.ok(contentHtmlProblems(SEC(LI('https://example.org/login'))).some((l) => /data-footnote-backref/.test(l)));
	// an item with a footnote id whose parent is not the list
	const nested = SEC('<li id="user-content-fn-1"><ul><li id="user-content-fn-2">y</li></ul></li>');
	assert.ok(contentHtmlProblems(nested).some((l) => /id "user-content-fn-2"/.test(l)), contentHtmlProblems(nested).join('\n'));
	// a reference id with a space, and an empty one, are no footnote id
	assert.ok(contentHtmlProblems('<p><sup><a id="user-content-fnref-a b" data-footnote-ref href="#x">1</a></sup></p>').some((l) => /user-content-fnref-a b/.test(l)));
	assert.ok(contentHtmlProblems('<p><sup><a id="user-content-fnref-" data-footnote-ref href="#x">1</a></sup></p>').some((l) => /user-content-fnref-/.test(l)));
});

test('round 10: a heading id in the built page is the slug Starlight makes or no layout id, and the words rule names handlers by their letters', () => {
	for (const bad of ['starlight__search', 'sl-Foo_Bar', 'pagefind-ui_x', 'sl-', 'starlight-a--b']) {
		assert.ok(dist(`<h2 id="${bad}">x</h2>`).some((l) => /with the id/.test(l)), bad);
	}
	assert.deepEqual(dist('<h2 id="starlight-foo-bar">x</h2>'), []);
	assert.deepEqual(runningMarkupOf('<x on=1> <x one-two=1> <x on-click=1>'), [], 'an `on` or `on-…` attribute is no handler name');
	assert.ok(runningMarkupOf('<x onclick=1>').length > 0);
});
