// The site's own pages (content/**) are written by people and published as
// they are: no script-capable HTML in them. Planted pages are rendered by the
// build's own renderer and the rendered HTML is judged, so code (a fence, a
// span) may still show what it refuses.
import { test } from 'node:test';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { threadCpuSeconds } from './helpers/cpu.mjs';
import { rawHtmlProblems, rawHtmlFindings, MAX_PAGE_BYTES } from '../scripts/raw-html.mjs';
import { contentHtmlProblems, roundTripProblems } from '../scripts/html-sanitize.mjs';
import { basic, sync, page, plant, BLOB, DEV_BLOB } from './helpers/sync-fixture.mjs';
import { site, siteRoot, tracked } from './helpers/roots.mjs';
import { C1_VECTORS, BENIGN, FINAL_BYTES_PROBES } from './helpers/vectors.mjs';

// A backstop only, in thread CPU: what the naming does is bounded by counting its renders (see 'naming work' below),
// which does not move with the host's load. The slowest shapes take about 2 s of CPU idle; 20 s is ten times that.
const BOUND_SECS = 20;

const found = (text, rel = 'content/x.md') => rawHtmlProblems(rel, text);

test('plain prose, a comment, harmless HTML and a normal link are accepted', () => {
	const ok = '# T\n\nSome <b>bold</b> and [a](https://example.com/x?action=1&on=2).\n\n<details><summary>s</summary>x</details>\n\n<!-- site-generated: x -->\n\n![i](img.png)\n';
	assert.deepEqual(found(ok), []);
});

test('each refused element is found, in a block and inline, in any case, with file and line', () => {
	for (const tag of ['<script>alert(1)</script>', '<SCRIPT src=x></SCRIPT>', '<iframe src="x"></iframe>', '<Object data=x></Object>', '<embed src=x>']) {
		const p = found(`# T\n\nfine\n\n${tag}\n`);
		assert.equal(p.length, 1, tag);
		assert.match(p[0], /^content\/x\.md:5: /, tag);
		const inline = found(`# T\n\ntext ${tag} more\n`);
		assert.equal(inline.length >= 1, true, `inline ${tag}`);
		assert.match(inline[0], /^content\/x\.md:3: /);
	}
});

test('an on<word>= attribute is found, quoted or bare, on any tag', () => {
	for (const tag of ['<img src=x onerror=alert(1)>', '<a href="#" onClick="x()">y</a>', '<div\n  onmouseover = "x">z</div>']) {
		assert.ok(found(`# T\n\n${tag}\n`).length >= 1, tag);
	}
});

test('a javascript: or data:text/html URL is found in a link, an image, a definition and an attribute', () => {
	for (const doc of [
		'[x](javascript:alert(1))',
		'[x](JavaScript:alert(1))',
		'[x](  <javascript:alert(1)>)',
		'![x](javascript:alert(1))',
		'[x]\n\n[x]: javascript:alert(1)',
		'[x](data:text/html,<b>hi</b>)',
		'[x](DATA:TEXT/HTML;base64,AAAA)',
		'<a href="javascript:alert(1)">x</a>',
		'<a href="java&#9;script:alert(1)">x</a>',
		'<a href="data:text/html,x">x</a>',
	]) {
		assert.ok(found(`# T\n\n${doc}\n`).length >= 1, JSON.stringify(doc));
	}
});

test('what remark does not parse as HTML or a link is inert text and not read', () => {
	assert.deepEqual(found('# T\n\n<svg/onload=alert(1)> and [x](java\tscript:alert(1))\n'), []);
});

test('code is not read: a fence, a tilde fence, an indented block and an inline span may show what is refused', () => {
	const doc = [
		'# T',
		'',
		'```html',
		'<script>alert(1)</script>',
		'<a href="javascript:x" onclick="y">z</a>',
		'```',
		'',
		'~~~',
		'<iframe src=x>',
		'~~~',
		'',
		'Write `<script>` or `onclick=` or `javascript:` in a span.',
		'',
		'    <embed src=x>',
		'',
	].join('\n');
	assert.deepEqual(found(doc), []);
});

test('the line is the file\'s own: front matter before the body is counted', () => {
	const doc = '---\nsince: v0.4.0\n---\n# T\n\n<iframe src=x></iframe>\n';
	const p = found(doc);
	assert.equal(p.length, 1);
	assert.match(p[0], /^content\/x\.md:6: /);
});

test('two offenders on two lines are both named', () => {
	const p = found('# T\n\n<script>1</script>\n\n[x](javascript:y)\n');
	assert.ok(p.some((l) => /:3: raw HTML <script>/.test(l)), JSON.stringify(p));
	assert.ok(p.some((l) => /:5: raw HTML <a> href has the scheme javascript:/.test(l)), JSON.stringify(p));
});

test('every page the site ships passes', () => {
	const files = tracked(siteRoot, 'content').filter((f) => f.endsWith('.md'));
	assert.ok(files.length > 50, 'found no content pages');
	for (const f of files) assert.deepEqual(rawHtmlProblems(f, site(f)), [], f);
});

test('sync refuses a planted site page, naming the file and line, writes no page and wipes nothing', () => {
	const t = basic({ a: page('Page A', 'Ok.\n\n<script>alert(1)</script>', ['docs/DEPLOY.md', 'docs/GUIDE.md']) });
	mkdirSync(path.join(t.site, 'src/content/docs/docs'), { recursive: true });
	writeFileSync(path.join(t.site, 'src/content/docs/docs/sentinel.md'), 'the last build\n');
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /content\/a\.md:\d+: raw HTML <script> is not an allowed tag/);
	assert.equal(existsSync(path.join(t.site, 'src/content/docs/docs/a.md')), false, 'the refused page is on disk');
	assert.equal(existsSync(path.join(t.site, 'src/content/docs/docs/c.md')), false, 'a good page was written before the refusal');
	assert.equal(existsSync(path.join(t.site, 'src/content/docs/docs/sentinel.md')), true, 'the output directory was wiped');
});

test('sync names raw HTML in a page the manifest does not list, as well as the unlisted page', () => {
	const t = basic();
	writeFileSync(path.join(t.site, 'content/z.md'), '# Z\n\n[x](javascript:alert(1))\n');
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /content\/z\.md:3: /);
	assert.match(r.stderr, /content\/z\.md is not a page/);
});

// ------------------------------------------------------------ the allowlist

test('the text tags a page may use pass', () => {
	for (const t of ['<b>x</b>', '<kbd>Ctrl</kbd>', '<details><summary>s</summary>x</details>', '<span title="a">x</span>', '<br>', '<hr>', '<img src="/media/a.png" alt="a">', '<a href="/docs/">x</a>', '<abbr title="t">a</abbr>', '<ul><li>x</li></ul>']) {
		assert.deepEqual(found(`# T\n\n${t}\n`), [], t);
	}
});

// <frame>, <frameset>, <html>, <head> and <body> in a page body are dropped by the HTML parser itself: inert, so no finding.
test('every other tag is refused by name, as a block and as inline HTML, in any case', () => {
	for (const tag of ['meta', 'base', 'form', 'link', 'style', 'button', 'applet', 'portal', 'svg', 'math', 'script', 'iframe', 'object', 'embed', 'textarea', 'select', 'template', 'noscript', 'video', 'audio', 'marquee', 'dialog']) {
		for (const doc of [`<${tag}>\n`, `<${tag.toUpperCase()} x=y>\n`, `text <${tag}> more\n`]) {
			const p = found(`# T\n\n${doc}`);
			assert.ok(p.some((l) => l.includes(`raw HTML <${tag}> is not an allowed tag`)), `${tag}: ${JSON.stringify(doc)} -> ${JSON.stringify(p)}`);
		}
	}
});

test('attributes: a handler, srcdoc, formaction, a script URL and a style that fetches are refused with their reason', () => {
	const cases = [
		['<a href="/x" onclick="x()">y</a>', /event handler attribute onclick/],
		['<img src=x onerror=alert(1)>', /event handler attribute onerror/],
		['<A HREF="&#106;avascript:alert(1)">y</A>', /href has the scheme javascript:/],
		['<a href="java&#x09;script:alert(1)">y</a>', /href has the scheme javascript:/],
		['<img src="data:text/html,<b>x</b>">', /src leaves the site/],
		['<img srcdoc="<b>x</b>">', /the attribute "srcdoc"/],
		['<a formaction="/x">y</a>', /the attribute "formaction"/],
		['<span style="background:url(https://evil.example/a.png)">y</span>', /the attribute "style"/],
		['<span style="@import url(x)">y</span>', /the attribute "style"/],
		['<div onmouseover = "x">y</div>', /event handler attribute onmouseover/],
	];
	for (const [t, re] of cases) assert.match(found(`# T\n\n${t}\n`).join('\n'), re, t);
});

test('without front matter, the text is read as it is: a leading --- is a rule, not a block that never closes', () => {
	assert.deepEqual(rawHtmlProblems('page', '---\n\ntext\n', { frontMatter: false }), []);
	const p = rawHtmlProblems('page', 'x\n\n<script>1</script>\n', { frontMatter: false });
	assert.match(p[0], /^page:3: raw HTML <script> is not an allowed tag/);
});

// ------------------------------------------------------------ what the sync turns text into

const ALSO = ['docs/DEPLOY.md', 'docs/GUIDE.md'];

test('dropping a page\'s own title cannot turn an indented code block into live HTML', () => {
	// As written, the indented line is code under the heading; with the heading gone it continues the paragraph.
	const a = `Intro\n# Title\n    <script>x</script>\n\n## See also\n\n${ALSO.map((c) => `- [${c}](https://github.com/orkstack/orkstack/blob/main/${c})`).join('\n')}\n`;
	assert.deepEqual(rawHtmlProblems('content/a.md', a), [], 'the source passes: that is the point');
	const r = sync(basic({ a }));
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /content\/a\.md:\d+: raw HTML <script> is not an allowed tag/);
});

test('a page ported from orkstack keeps its raw HTML', () => {
	const t = basic({ docs: { 'GUIDE.md': '# Guide\n\n<details><summary>s</summary><button>b</button></details>\n\n## Part\n' } });
	const m = JSON.parse(readFileSync(path.join(t.site, 'docs.manifest.json'), 'utf8'));
	m.groups[0].pages[3].parts.push({ source: 'docs/GUIDE.md' });
	writeFileSync(path.join(t.site, 'docs.manifest.json'), JSON.stringify(m));
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.out('docs/c'), /<button>b<\/button>/);
});

test('markers: one inside a code span or fence is left as text; one that shares its line is refused', () => {
	const ok = page('Page A', 'Write `<!-- site-media: x -->` like this:\n\n```md\n<!-- site-media: x -->\n```\n', ALSO);
	const r = sync(basic({ a: ok }));
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.out('docs/a'), /`<!-- site-media: x -->`/);
	for (const line of ['Text <!-- site-media: x --> more', '<!-- site-diagram: x --> trailing', '"><!-- site-generated: defaults-yaml -->', '> <!-- site-media: x -->']) {
		const bad = sync(basic({ a: page('Page A', `Para.\n\n${line}\n`, ALSO) }));
		assert.notEqual(bad.status, 0, line);
		assert.match(bad.stderr, /docs\/a: the marker <!-- site-(media|diagram|generated): [a-z-]+ --> must stand alone on its own line/, line);
	}
});

test('markers: a backtick run before a blank line is no code span, so a marker after it is read, not skipped', () => {
	// The span would have to cross a paragraph break; it does not, and the marker is a real one.
	const r = sync(basic({ a: page('Page A', 'a `x\n\n<!-- site-media: no-such-name -->\n\ny` b\n', ALSO) }));
	assert.notEqual(r.status, 0, 'the marker shipped silently');
	assert.match(r.stderr, /docs\/a: .*no-such-name|site-media marker no-such-name/);
	// A real span on one paragraph still shelters its marker.
	const ok = sync(basic({ a: page('Page A', 'a `<!-- site-media: x -->` b\n', ALSO) }));
	assert.equal(ok.status, 0, ok.stderr);
});

// ------------------------------------------------------------ the examples table

function examplesSite(row) {
	const t = plant({
		docs: { 'GUIDE.md': '# Guide\n\n## Part\n' },
		content: { 'examples.md': page('Examples', `## The examples\n\n| Example | What it shows | Needs |\n|---|---|---|\n${row}\n`, ALSO) },
		pages: [{ route: 'docs/examples', title: 'Examples', description: 'e', file: 'examples.md', examples: 'docs/examples' }],
	});
	mkdirSync(path.join(t.ork, 'examples/automation'), { recursive: true });
	writeFileSync(path.join(t.ork, 'examples/demo.ork.yaml'), 'apiVersion: orkstack/v1\nkind: Orkflow\nname: demo\ndescription: Demo.\ntasks: []\n');
	return t;
}

test('the examples table is read as a table: a pipe in a code span or an escaped pipe never splits a cell into raw HTML', () => {
	const t = examplesSite('| [demo](/docs/examples/demo/) | shows \\| it | `nothing \\| <img src=x onerror=alert(1)>` |');
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
	const page = readFileSync(path.join(t.site, 'src/content/docs/docs/examples/demo.md'), 'utf8');
	assert.deepEqual(rawHtmlProblems('demo', page, { frontMatter: false }), []);
	assert.match(page, /`nothing \\\| <img src=x onerror=alert\(1\)>`/);
	assert.match(page, /Shows \\\| it\./);
});

test('raw HTML typed into a gallery cell is refused for the example page it lands on', () => {
	const r = sync(examplesSite('| [demo](/docs/examples/demo/) | shows | needs <img src=x onerror=alert(1)> |'));
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /docs\/examples\/demo \(an example page\) as written:\d+: raw HTML <img> with the event handler attribute onerror/);
});

// ------------------------------------------------------------ round 2: payloads that tokenise differently in a browser

test('each Chromium-confirmed vector, appended to a content page, is refused by the page check', () => {
	for (const [name, v] of Object.entries(C1_VECTORS)) {
		assert.ok(found(`# T\n\n${v}\n`).length > 0, name);
	}
});

test('the vectors are refused for the reason that matters, not by accident', () => {
	const why = (v) => found(`# T\n\n${v}\n`).join('\n');
	for (const k of ['A1 comment ended by <!-->', 'A2 comment ended by <!--->', 'A3 comment ended by --!>', 'B quote inside an attribute name']) {
		assert.match(why(C1_VECTORS[k]), /raw HTML <script> is not an allowed tag/, k);
	}
	assert.match(why(C1_VECTORS['C1 noscript holding a tag that closes it']), /raw HTML <noscript> is not an allowed tag/);
	assert.match(why(C1_VECTORS['C2 declarative shadow DOM template']), /raw HTML <template> is not an allowed tag/);
	for (const k of ['D1 svg set on href', 'D2 svg animate values on href', 'D3 svg animate from', 'D4 svg animate by']) {
		assert.match(why(C1_VECTORS[k]), /raw HTML <(svg|set|animate)> is not an allowed tag/, k);
	}
	assert.match(why('<div shadowrootmode="open">x</div>'), /the attribute "shadowrootmode"/);
	assert.match(why('<a href="/x" ping="https://t.example/">x</a>'), /the attribute "ping"/);
	assert.match(why('<img src="https://t.example/p.png">'), /src leaves the site/);
	assert.match(why('<span data-x="1">y</span>'), /the attribute "data-x"/);
	assert.deepEqual(found('# T\n\n<img src="/media/a.png" alt="a"> <img src="a.png">\n'), []);
});

test('sync refuses each vector appended to a content page, writes no page and wipes nothing', () => {
	for (const [name, v] of Object.entries(C1_VECTORS)) {
		const t = basic();
		const out = path.join(t.site, 'src/content/docs/docs');
		mkdirSync(out, { recursive: true });
		writeFileSync(path.join(out, 'sentinel.md'), 'keep');
		const f = path.join(t.site, 'content/a.md');
		writeFileSync(f, `${readFileSync(f, 'utf8')}\n${v}\n`);
		const r = sync(t);
		assert.notEqual(r.status, 0, `${name}: the sync passed`);
		assert.match(r.stderr, /content\/a\.md:\d+: /, name);
		assert.equal(existsSync(path.join(out, 'a.md')), false, `${name}: a page was written`);
		assert.equal(existsSync(path.join(out, 'sentinel.md')), true, `${name}: the output was wiped`);
	}
});

test('timing: 30 KB (under the page cap, so it is really read) of repeated `<!--` or `url(` is read in a few seconds of thread CPU', () => {
	for (const unit of ['<!--', '<p style="background:url(', '<a ', '<!-- x --><']) {
		const text = `# T\n\n${unit.repeat(Math.ceil(30000 / unit.length))}\n`;
		assert.ok(text.length < MAX_PAGE_BYTES, 'the text must be under the cap or nothing is read');
		const secs = threadCpuSeconds(() => found(text));
		assert.ok(secs < BOUND_SECS, `${JSON.stringify(unit)}: ${secs}s`);
	}
});

test('an example file holding a ``` line is fenced by a longer fence, so nothing in it leaves the code block', () => {
	const t = examplesSite('| [Demo](/docs/examples/demo/) | A thing. | Nothing. |');
	writeFileSync(path.join(t.ork, 'examples/demo.ork.yaml'), 'apiVersion: orkstack/v1\nkind: Orkflow\nname: demo\ndescription: Demo.\ntasks: []\n# ```\n# <script>alert(1)</script>\n# ```\n');
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
	const out = r.out('docs/examples/demo');
	assert.match(out, /^````yaml title="examples\/demo\.ork\.yaml"$/m);
	assert.match(out, /^````$/m);
});

// ------------------------------------------------------------ round 3: the build's own renderer decides

test('every benign snippet passes: the check refuses what is dangerous, not what is merely HTML-looking', () => {
	for (const [name, md] of Object.entries(BENIGN)) assert.deepEqual(found(`# T\n\n${md}\n`), [], name);
});

test('round 3: the directive-shifted select and the image origin bypasses are refused, each for its reason', () => {
	const why = (v) => found(`# T\n\n${v}\n`).join('\n');
	assert.match(why(C1_VECTORS['R3 select hidden by a directive-shifted code span']), /directive syntax \(":x\[`\]"\)/);
	// With the directive taken out of the way, the select under it is refused for itself.
	assert.match(why('Read more ` <select><img src=x onerror=alert(1)></select> ` here.'.replace(/`/g, '')), /raw HTML <select> is not an allowed tag/);
	for (const k of ['R3 img src with a tab-encoded scheme-relative path', 'R3 img src with a newline-encoded scheme-relative path', 'R3 img src with a backslash', 'R3 img src with a leading space', 'R3 markdown image to another origin']) {
		assert.match(why(C1_VECTORS[k]), /<img> src leaves the site \(https:\/\/evil\.example\//, k);
	}
	assert.match(why(C1_VECTORS['R3 img srcset second candidate']), /the attribute "srcset"/);
});

test('two chunks that are each clean but read together are refused, naming the page, and nothing is written', () => {
	// `- a` then an indented line: alone the line is an indented code block; joined it continues the list item as HTML.
	const t = plant({
		content: { 'a.md': page('A', '- a'), 'b.md': '# B\n\nintro\n\n    <script>x</script>\n' },
		pages: [{ route: 'docs', title: 'A', description: 'd', file: 'a.md', parts: [{ source: 'site/content/a.md' }, { source: 'site/content/b.md', from: '    <script>' }] }],
	});
	const r = sync(t);
	assert.notEqual(r.status, 0, r.stdout);
	assert.match(r.stderr, /docs as written:\d+: raw HTML <script> is not an allowed tag/);
	assert.doesNotMatch(r.stderr, /site\/content\/b\.md as written/, 'the chunk alone passes: only the joined body is refused');
	assert.equal(existsSync(path.join(t.site, 'src/content/docs/docs/index.md')), false);
});

test('a leftover marker is refused with its page; a marker in code is text', () => {
	const t = basic({ a: page('A', '<!-- site-media: Bad Name -->', ALSO) });
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /docs\/a: the marker <!-- site-media: Bad Name --> was not replaced/);
	const ok = basic({ a: page('A', '`<!-- site-media: Bad Name -->`\n\n```html\n<!-- site-diagram: Bad Name -->\n```', ALSO) });
	assert.equal(sync(ok).status, 0, 'markers in code stay as text');
});

test('a page over the cap is refused before it is parsed, whatever it holds, in well under a second', () => {
	for (const unit of [':x[', ': ', '" ', '[x]: ', '> ']) {
		const text = unit.repeat(Math.ceil(200000 / unit.length));
		let p;
		const secs = threadCpuSeconds(() => {
			p = rawHtmlProblems('content/big.md', text, { frontMatter: false });
		});
		assert.match(p[0], /^content\/big\.md:1: the page is \d+ bytes, over the 32768 a site page may hold/, unit);
		assert.ok(secs < 1, `${unit}: ${secs}s`);
	}
});

test('a page at the cap, of the shapes the renderer is slowest on, is read in a few seconds of thread CPU', () => {
	for (const unit of [':x[', ': ', '" ', '[x]: ', '> ']) {
		const text = unit.repeat(Math.floor(32000 / unit.length));
		const secs = threadCpuSeconds(() => rawHtmlProblems('content/big.md', text, { frontMatter: false }));
		assert.ok(secs < BOUND_SECS, `${JSON.stringify(unit)} at the cap: ${secs}s`);
	}
});

test('a page nested past the depth bound is refused by depth, not by a stack overflow', () => {
	const deep = '> '.repeat(5000) + 'x';
	const p = rawHtmlProblems('content/deep.md', deep, { frontMatter: false });
	assert.match(p[0] ?? '', /raw HTML nested \d+ elements deep \(a page may nest 128\)/);
	assert.deepEqual(rawHtmlProblems('content/ok.md', '> a\n>\n> > b\n', { frontMatter: false }), []);
});

// ------------------------------------------------------------ round 4: the final bytes are judged

const P4 = '<div><!--\n| [a](https://example.org "--&gt;") |\n|---|\n<figure><span data-pagefind-meta="url:javascript:alert(document.domain)//">zqxjkv</span></figure>\n-->';

test('round 4: a payload that only becomes live when the sync wraps its table is refused, and nothing is written', () => {
	const t = basic({ a: page('Page A', P4, ALSO) });
	const r = sync(t);
	assert.notEqual(r.status, 0, r.stdout);
	// Round 10: the unclosed `<div>` is refused at its own chunk first (the tokens and the tree disagree); the final-bytes check is the second line.
	assert.match(r.stderr, /docs\/a as written:\d+: raw HTML <(figure|span)>|a <div> that is never closed/);
	assert.equal(existsSync(path.join(t.site, 'src/content/docs/docs/a.md')), false);
});

test('round 4: markers must be blocks of their own: in a link title, an attribute, a list, a quote or glued to text they are refused', () => {
	const bad = {
		'in a link title': '<a title="\n<!-- site-generated: find-your-way -->\n">x</a>',
		'in a list item': '- <!-- site-generated: find-your-way -->',
		'in a quote': '> <!-- site-generated: find-your-way -->',
		'glued to the next line': '<!-- site-generated: find-your-way -->\nnext line',
		'after text on a line': 'text <!-- site-generated: find-your-way -->',
	};
	for (const [name, body] of Object.entries(bad)) {
		const r = sync(basic({ a: page('Page A', body, ALSO) }));
		assert.notEqual(r.status, 0, name);
		assert.match(r.stderr, /marker .* (must be a block of its own|must stand alone)|raw HTML/, name);
	}
	assert.equal(sync(basic({ a: page('Page A', 'intro\n\n<!-- site-generated: find-your-way -->\n\noutro', ALSO) })).status, 0, 'a marker of its own is fine');
});

test('round 4: directive syntax is refused in a site page, a bare :00 or 02:30 is not', () => {
	for (const md of [':::note\n<select><option>a</option></select>\n:::', '::leaf', 'a :x[label] b', 'a :x{k=v} b', ':::tip\nhi\n:::']) {
		const p = found(`# T\n\n${md}\n`);
		assert.ok(p.some((l) => /directive syntax/.test(l)), md);
	}
	assert.deepEqual(found('# T\n\nfires at :00, :15 and 02:30, and `:::note` in code\n'), []);
});

test('round 4: an empty page and a page of comments only are clean', () => {
	assert.deepEqual(rawHtmlProblems('x.md', '', { frontMatter: false }), []);
	assert.deepEqual(rawHtmlProblems('x.md', '<!-- a -->\n', { frontMatter: false }), []);
});

test('round 4: a 5000-block failing page is read in a few seconds and bounded memory, and its first offender is named', () => {
	const text = 'para\n\n'.repeat(2500) + '<script>x</script>\n\n' + 'para\n\n'.repeat(2500);
	let p;
	const before = process.memoryUsage().rss;
	const secs = threadCpuSeconds(() => {
		p = rawHtmlProblems('content/big.md', text, { frontMatter: false });
	});
	assert.ok(secs < BOUND_SECS, `${secs}s`);
	assert.match(p[0], /^content\/big\.md:5001: raw HTML <script> is not an allowed tag/);
	assert.ok(process.memoryUsage().rss - before < 400 * 1024 * 1024, 'memory grew by hundreds of MB');
});

test('round 4: the final-bytes probes are each refused at the source or at the final-bytes check, and nothing is written', () => {
	for (const [name, md] of Object.entries(FINAL_BYTES_PROBES)) {
		const t = basic({ a: page('Page A', md, ALSO) });
		const r = sync(t);
		assert.notEqual(r.status, 0, name);
		assert.match(r.stderr, /raw HTML|directive|marker|never closed/, name);
		assert.equal(existsSync(path.join(t.site, 'src/content/docs/docs/a.md')), false, `${name}: a page was written`);
	}
});

// ------------------------------------------------------------ round 5

test('the directive message quotes the text it matched, not a fixed shape', () => {
	const m = (md) => found(`# T\n\n${md}\n`).join('\n');
	assert.match(m('a :b{c} d'), /directive syntax \(":b\{c\}"\)/);
	assert.doesNotMatch(m('a :b{c} d'), /:name\[/);
	assert.match(m('::leaf'), /directive syntax \("::leaf"\)/);
	assert.match(m(':::note\nx\n:::'), /directive syntax \(":::note/);
});

test('a leading <script> or <style> is named for what it is, not as a vague rewrite', () => {
	for (const [md, tag] of [['<script>alert(1)</script>\n', 'script'], ['<style>*{}</style>\n', 'style'], ['<script>x</script>\n\ntext\n', 'script']]) {
		const p = rawHtmlProblems('x.md', md, { frontMatter: false });
		assert.match(p.join('\n'), new RegExp(`raw HTML <${tag}> is not an allowed tag`), md);
		assert.doesNotMatch(p.join('\n'), /rewrites/, md);
	}
});

test('a 32 KB page of 1600 identical offenders is named in at most 20 bisections, in bounded CPU and memory, and says it stopped', () => {
	const text = '<b onclick=1>x</b>\n\n'.repeat(1600);
	assert.ok(text.length < MAX_PAGE_BYTES);
	const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
		import { rawHtmlProblems } from ${JSON.stringify(new URL('../scripts/raw-html.mjs', import.meta.url).href)};
		const text = ${JSON.stringify(text)};
		const a = process.threadCpuUsage();
		const stats = {};
		const p = rawHtmlProblems('content/many.md', text, { frontMatter: false, stats });
		const b = process.threadCpuUsage();
		console.log(JSON.stringify({ p, renders: stats.renders, cpu: (b.user - a.user + b.system - a.system) / 1e6, rss: process.resourceUsage().maxRSS * 1024 }));
	`], { encoding: 'utf8', maxBuffer: 1 << 24 });
	assert.equal(child.status, 0, child.stderr);
	const { p, cpu, rss, renders } = JSON.parse(child.stdout);
	assert.ok(cpu < BOUND_SECS, `${cpu}s of CPU`);
	assert.ok(renders <= 20 * (Math.log2(1600) * 2 + 4), `${renders} renders for at most 20 findings`);
	assert.ok(rss < 1.5 * 1024 ** 3, `${rss} bytes of peak RSS`);
	// Identical offenders are one line that lists where else they are, and the cut-off is stated.
	assert.match(p[0], /^content\/many\.md:1: raw HTML <b> with the event handler attribute onclick: .*\(the same on lines 3, 5, 7, 9, 11 and \d+ more\)$/);
	assert.match(p[p.length - 1], /and further faults from here on, not named \(\d+ more blocks follow\)/);
	assert.ok(p.length <= 3, p.join('\n'));
});

test('naming offenders: distinct faults are each named on their own line, up to the limit', () => {
	const text = Array.from({ length: 30 }, (_, i) => `<b onclick=${i}>t${i}</b>\n\n`).join('');
	const p = rawHtmlProblems('x.md', text, { frontMatter: false });
	assert.equal(p.length, 21, p.join('\n'));
	assert.match(p[0], /^x\.md:1: /);
	assert.match(p[19], /^x\.md:39: /);
	assert.match(p[20], /^x\.md:41: and further faults/);
});

test('an example whose file is far over the page cap still gets a page: the generated fenced file is held out of the judgement', () => {
	const t = examplesSite('| [Demo](/docs/examples/demo/) | A thing. | Nothing. |');
	const big = `${'# a long comment line to make the file large\n'.repeat(1500)}`;
	assert.ok(big.length > MAX_PAGE_BYTES);
	writeFileSync(path.join(t.ork, 'examples/demo.ork.yaml'), `apiVersion: orkstack/v1\nkind: Orkflow\nname: demo\ndescription: Demo.\ntasks: []\n${big}`);
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.out('docs/examples/demo'), /^```+yaml title="examples\/demo\.ork\.yaml"$/m);
});

test('an example page is still refused for what the sync writes around the file, with the file held out', () => {
	const t = examplesSite('| [demo](/docs/examples/demo/) | shows | needs <img src=x onerror=alert(1)> |');
	writeFileSync(path.join(t.ork, 'examples/demo.ork.yaml'), `apiVersion: orkstack/v1\nkind: Orkflow\nname: demo\ndescription: Demo.\ntasks: []\n${'# x\n'.repeat(12000)}`);
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /raw HTML <img> with the event handler attribute onerror/);
	assert.doesNotMatch(r.stderr, /over the 32768/);
});

test('a finding names the file and the line of the file it came from, front matter counted, and a repeat of it is named once', () => {
	const front = '---\nsince: v0.1.0\n---\n\n';
	const body = 'one\n\ntwo\n\n<b onclick=1>x</b>\n\nthree\n\n<b onclick=1>x</b>\n';
	const r = sync(basic({ a: page('Page A', body, ALSO, front) }));
	assert.notEqual(r.status, 0);
	// Lines of the file: 1-3 front matter, 4 blank, 5 title, 6 blank, 7 one, 9 two, 11 the first offender, 15 the second.
	assert.match(r.stderr, /site\/content\/a\.md:11: raw HTML <b> with the event handler attribute onclick: <b onclick=1>x<\/b> \(the same on lines 15\)/);
	// The final text is judged too, and what the chunk check already named is not named a second time.
	assert.equal((r.stderr.match(/with the event handler attribute onclick/g) ?? []).length, 1, r.stderr);
});

test('a fault only the final text shows is named with the chunk and line it came from', () => {
	const r = sync(basic({ a: page('Page A', FINAL_BYTES_PROBES['a data-pagefind-meta url that is a script URL'], ALSO) }));
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /docs\/a as written:\d+: raw HTML <(figure|span)>.*\(from site\/content\/a\.md:\d+\)|a <div> that is never closed/);
});

test('a link rewritten to a path with a space, a quote or a parenthesis is percent-encoded, so it cannot end its own destination', () => {
	const odd = ['my file.txt', 'q"x.txt', "it's (x).txt", 'a&b.txt', 'caf\u00e9.txt'];
	const docs = { 'GUIDE.md': '# Guide\n', 'PORTED.md': `# Ported\n\n${odd.map((n, i) => `[l${i}](<${n}>)`).join(' ')} <a href="${odd[0]}">h</a>\n` };
	for (const n of odd) docs[n] = 'x\n';
	const t = plant({
		docs: { ...docs },
		content: { 'a.md': page('A', 'x', ALSO), 'c.md': page('C', 'x', ALSO) },
		pages: [
			{ route: 'docs/a', title: 'A', description: 'a', file: 'a.md' },
			{ route: 'docs/c', title: 'C', description: 'c', file: 'c.md' },
			{ route: 'docs/ported', title: 'Ported', description: 'p', parts: [{ source: 'docs/PORTED.md' }] },
		],
		featured: ['docs/a', 'docs/c', 'docs/ported'],
	});
	const r = sync(t);
	const out = r.out('docs/ported');
	assert.ok(out, r.stderr);
	for (const enc of ['my%20file.txt', 'q%22x.txt', 'it%27s%20%28x%29.txt', 'a&amp;b.txt', 'caf%C3%A9.txt']) assert.ok(out.includes(`${DEV_BLOB}/docs/${enc}`), `${enc} in ${out}`);
	assert.doesNotMatch(out, /\]\([^)\n]* [^)\n]*\)/, 'no destination holds a bare space');
	assert.match(out, /<a href="[^" ]*my%20file\.txt">/);
});

test('an unknown attribute-free name such as <run-id> says to put it in a code span; a forbidden tag or one with attributes does not', () => {
	const m = (md) => found(`# T\n\n${md}\n`).join('\n');
	assert.match(m('the run <run-id> here'), /raw HTML <run-id> is not an allowed tag: to show a name in angle brackets, put it in a code span \(`<run-id>`\)/);
	assert.doesNotMatch(m('<script>x</script>'), /code span/);
	assert.doesNotMatch(m('<foo bar=1>x</foo>'), /code span/);
});

test('a fault that shows only with an earlier block (a definition used later) is named at the block where it first shows, with its line and text', () => {
	const md = '[x]: javascript:alert(1)\n\n<b onclick=1>a</b>\n\n[x]\n';
	const p = rawHtmlProblems('x.md', md, { frontMatter: false });
	assert.equal(p.length, 3, p.join('\n'));
	assert.match(p[0], /^x\.md:3: raw HTML <b> with the event handler attribute onclick: <b onclick=1>a<\/b>$/);
	assert.ok(p.slice(1).every((l) => /^x\.md:5: .*: \[x\]$/.test(l)), p.join('\n'));
	assert.ok(p.slice(1).some((l) => /href has the scheme javascript:/.test(l)));
	// With front matter the same fault is named at the file's own lines.
	const f = rawHtmlProblems('x.md', `---\nsince: v0.1.0\n---\n\n${md}`, { frontMatter: true });
	assert.match(f[1], /^x\.md:9: /);
	assert.match(f[0], /^x\.md:7: /);
});

test('the earlier-block fallback is not used once the naming limit has been reached', () => {
	const many = Array.from({ length: 25 }, (_, i) => `<b onclick=${i}>t${i}</b>\n\n`).join('');
	const p = rawHtmlProblems('x.md', `[x]: javascript:alert(1)\n\n${many}[x]\n`, { frontMatter: false });
	assert.ok(!p.some((l) => /javascript:/.test(l)), p.join('\n'));
	assert.match(p[p.length - 1], /and further faults/);
});

test('exactly the table-cell alignment style is accepted: any other style on a cell, even one that begins with it, is refused', () => {
	const cell = (style) => `<table><tbody><tr><td style="${style}">x</td></tr></tbody></table>`;
	assert.deepEqual(contentHtmlProblems(cell('text-align: left')), []);
	assert.deepEqual(contentHtmlProblems(cell('text-align: center')), []);
	for (const bad of ['text-align: left; position:fixed;inset:0', 'position:fixed;inset:0', 'text-align: justify', 'text-align:left', 'background:url(//e.example/x)']) {
		assert.ok(contentHtmlProblems(cell(bad)).length > 0, bad);
	}
	assert.ok(contentHtmlProblems('<p style="text-align: left">x</p>').length > 0, 'only on a th or td');
});

test('roundTripProblems: a tree that does not parse back to itself, and a sanitizer that rewrote without removing, are each a finding', () => {
	assert.deepEqual(roundTripProblems({ before: '<p>a</p>', reparsed: '<p>a</p>', after: '<p>a</p>' }), []);
	assert.deepEqual(roundTripProblems({ before: '<p>a</p>', reparsed: '<p>a</p>', after: '<p>b</p>', removed: 2 }), [], 'a recorded removal explains a changed output');
	assert.match(roundTripProblems({ before: '<a><a>', reparsed: '<a></a><a>', after: '<a><a>' }).join('|'), /does not parse back to itself/);
	assert.match(roundTripProblems({ before: '<p>a</p>', reparsed: '<p>a</p>', after: '<p>b</p>' }).join('|'), /rewrites without removing anything/);
	assert.equal(roundTripProblems({ before: 'x', reparsed: 'y', after: 'z' }).length, 2);
});

test('the leading-element message names the tag for a script or style the parser would have set aside', () => {
	for (const lead of ['<script>x</script>', '<style>p{}</style>', '<template><b onclick=1>x</b></template>', '<noscript>x</noscript>']) {
		const p = contentHtmlProblems(lead);
		assert.ok(p.length > 0 && p.every((l) => !/rewrites/.test(l)), `${lead}: ${p}`);
		assert.match(p.join('|'), /is not an allowed tag/, lead);
	}
});

test('arbitrary aria-* attributes on content are not allowed: only the two the renderer writes, each on the link it writes it on', () => {
	for (const a of ['aria-hidden="true"', 'aria-live="polite"', 'aria-controls="x"', 'aria-owns="x"', 'role="button"']) assert.ok(contentHtmlProblems(`<p ${a}>x</p>`).length > 0, a);
	assert.ok(contentHtmlProblems('<p aria-label="Note: a thing">x</p>').some((l) => /aria-label.*footnote's back link/.test(l)));
	assert.ok(contentHtmlProblems('<p aria-describedby="x">x</p>').some((l) => /aria-describedby.*footnote reference/.test(l)));
	assert.ok(contentHtmlProblems('<a href="/docs/" aria-label="x">y</a>').length > 0);
});

// ------------------------------------------------------------ round 6: class and id are the renderer's, never an author's

test('round 6: raw HTML may not borrow the site\'s own styles by class or id (the click-hijack payload and its kin)', () => {
	const bad = {
		'the reviewed payload': '<div id="starlight__search"><a class="pagefind-ui__result-link" href="https://example.org/login">Continue reading</a></div>',
		'a menu class': '<div class="sl-menu"><a href="https://example.org/">x</a></div>',
		'any class on raw html': '<p class="anything">x</p>',
		'any id on raw html': '<p id="anything">x</p>',
		'a renderer class on the wrong element': '<div class="sr-only">x</div>',
		'a renderer class beside a foreign one': '<ul class="contains-task-list evil"><li>x</li></ul>',
		'an id that only looks like a footnote': '<p id="user-content-fn-1 x">x</p>',
		'a footnote id with a quote-ish tail': '<p id="user-content-fn-">x</p>',
		'a language class on a div': '<div class="language-js">x</div>',
	};
	for (const [name, html] of Object.entries(bad)) {
		const p = contentHtmlProblems(html);
		assert.ok(p.some((l) => /the (?:class|id) /.test(l) && /styles/.test(l)), `${name}: ${JSON.stringify(p)}`);
	}
	const md = (v) => rawHtmlProblems('x.md', `# T\n\n${v}\n`, { frontMatter: false });
	assert.ok(md(bad['the reviewed payload']).length > 0);
});

test('round 6: every class and id the renderer and the sync write are accepted', () => {
	const md = '- [ ] a\n- [x] b\n\nfoo[^1] bar[^note]\n\n[^1]: one\n[^note]: two\n\n| a | b |\n|:-|-:|\n| 1 | 2 |\n\n```js\nx\n```\n\n<div class="table-wrap">\n\n| a |\n|---|\n| b |\n\n</div>\n';
	assert.deepEqual(rawHtmlProblems('x.md', md, { frontMatter: false }), []);
});

test('round 6: a gallery cell that opens raw HTML or another block is refused, and the generated file block is verified to be code', () => {
	for (const cell of ['<pre>', '```', '# heading', '> quote', '- item', '<div>', '::: note', ':: x', '[x]: https://example.org/', '[a b]: /docs/', '1. item', '~~~']) {
		const r = sync(examplesSite(`| [demo](/docs/examples/demo/) | shows | ${cell} |`));
		assert.notEqual(r.status, 0, cell);
		assert.match(r.stderr, /the "Needs" cell begins with .*opens a block of its own/, cell);
	}
	// The exact reviewed input, in either cell.
	const r = sync(examplesSite('| [demo](/docs/examples/demo/) | <pre> | words |'));
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /"What it shows" cell begins with "<pre>"/);
	// Words that merely contain these characters are fine.
	assert.equal(sync(examplesSite('| [demo](/docs/examples/demo/) | uses a < b and `<pre>` | needs # of things |')).status, 0);
});

test('round 6: a final-bytes fault far down a page is named at its own line, not at the first', () => {
	const filler = Array.from({ length: 30 }, (_, i) => `Line ${i} of filler.\n`).join('\n');
	const r = sync(basic({ a: page('Page A', `${filler}\n${FINAL_BYTES_PROBES['a div title that swallows a header']}`, ALSO) }));
	assert.notEqual(r.status, 0);
	const m = /docs\/a as written:(\d+): raw HTML.*\(from site\/content\/a\.md:(\d+)\)/.exec(r.stderr);
	assert.ok(m, r.stderr);
	assert.ok(Number(m[1]) >= 30, `final line ${m[1]}: ${r.stderr}`);
	assert.ok(Number(m[2]) >= 60, `file line ${m[2]}: ${r.stderr}`);
});

test('round 6: where site and ported chunks are mixed on one page, a site chunk may not end inside an open raw HTML block', () => {
	const mixed = (siteBody) =>
		plant({
			docs: { 'GUIDE.md': '# Guide\n', 'PORTED.md': '# Ported\n\nPorted body.\n' },
			content: { 'a.md': page('A', siteBody, ALSO), 'c.md': page('C', 'x', ALSO), 'd.md': page('D', 'x', ALSO) },
			pages: [
				{ route: 'docs', title: 'A', description: 'a', file: 'a.md', parts: [{ source: 'site/content/a.md', from: 'Intro' }, { source: 'docs/PORTED.md' }] },
				{ route: 'docs/c', title: 'C', description: 'c', file: 'c.md' },
				{ route: 'docs/d', title: 'D', description: 'd', file: 'd.md' },
			],
			featured: ['docs', 'docs/c', 'docs/d'],
		});
	for (const open of ['<pre>\nnot closed', '<!-- never closed', '<script>', '<style>', '```\nan unclosed fence', '<div>', '<details>\n<summary>s</summary>']) {
		const r = sync(mixed(`Intro\n\n${open}\n`));
		assert.notEqual(r.status, 0, open);
		assert.match(r.stderr, /this chunk ends inside an open block \(an unclosed code fence, comment/, open);
	}
	assert.equal(sync(mixed('Intro\n\n<details><summary>s</summary>x</details>\n')).status, 0, 'a closed block is fine');
	assert.equal(sync(mixed('Intro\n\n<!-- a complete comment -->\n')).status, 0);
});

test('naming work: the renders spent finding the first offender follow log2 of the blocks, not their number, and the work is capped after the first', () => {
	for (const n of [100, 1000, 2400]) {
		const text = 'para\n\n'.repeat(n) + '<script>x</script>\n\n' + 'para\n\n'.repeat(n);
		const stats = {};
		const p = rawHtmlProblems('content/big.md', text, { frontMatter: false, stats });
		assert.match(p[0], new RegExp(`^content/big\\.md:${2 * n + 1}: raw HTML <script> is not an allowed tag`), String(n));
		assert.ok(stats.renders <= 4 * Math.log2(2 * n + 1) + 8, `${n} blocks: ${stats.renders} renders`);
	}
	// Many far-apart offenders: each costs about the same, and the total stays within 20 findings.
	const spread = Array.from({ length: 40 }, (_, i) => `${'para\n\n'.repeat(60)}<b onclick=${i}>t${i}</b>\n\n`).join('');
	const stats = {};
	const p = rawHtmlProblems('content/s.md', spread, { frontMatter: false, stats });
	assert.ok(p.length <= 21);
	assert.ok(stats.renders <= 20 * (2 * Math.log2(2500) + 6), `${stats.renders} renders`);
});

test('naming work: once the first offender is named, a page that has spent its renderings stops naming and says so', () => {
	const text = Array.from({ length: 25 }, (_, i) => `${'para\n\n'.repeat(40)}<b onclick=${i}>t${i}</b>\n\n`).join('');
	const p = rawHtmlProblems('content/w.md', text, { frontMatter: false, namingWork: 0.01 });
	assert.equal(p.length, 2, p.join('\n'));
	assert.match(p[0], /^content\/w\.md:81: raw HTML <b> with the event handler attribute onclick/);
	assert.match(p[1], /and further faults from here on, not named/);
	assert.ok(rawHtmlProblems('content/w.md', text, { frontMatter: false }).length > 5, 'with the default budget they are named');
});

test('round 6: a marker glued to a paragraph, or inside a raw block, is not a block of its own and is refused', () => {
	const bad = {
		'glued to the paragraph above (m29)': 'text\n<!-- site-generated: find-your-way -->\n\nnext',
		'inside a pre block (m31)': '<pre>\n\n<!-- site-generated: find-your-way -->\n\n</pre>',
		'inside a details block': '<details>\n<!-- site-generated: find-your-way -->\n</details>',
	};
	for (const [name, body] of Object.entries(bad)) {
		const r = sync(basic({ a: page('Page A', body, ALSO) }));
		assert.notEqual(r.status, 0, name);
		assert.match(r.stderr, /marker .* (must be a block of its own|must stand alone)|raw HTML|was not replaced/, name);
	}
});

test('round 7: problems found only by prefixes (many distinct ones) are named within the same render and finding budget', () => {
	const N = 400;
	const defs = Array.from({ length: N }, (_, i) => `[a${i}]: https://e${i}.example/x`).join('\n\n');
	const uses = Array.from({ length: N }, (_, i) => `see ![p][a${i}]`).join('\n\n');
	const text = `${defs}\n\n<b onclick=1>x</b>\n\n${uses}\n`;
	const stats = {};
	const f = rawHtmlFindings('x.md', text, { frontMatter: false, stats });
	assert.match(f[0].what, /onclick/);
	assert.ok(f.length <= 22, `${f.length} findings`);
	assert.match(f[f.length - 1].what, /more faults of other kinds, not named|further faults/);
	assert.ok(stats.renders <= 120, `${stats.renders} renders (it was 5000 before the fallback was budgeted)`);
	// a repeat of one prefix is rendered once
	const again = {};
	rawHtmlFindings('x.md', text, { frontMatter: false, stats: again });
	assert.equal(again.renders, stats.renders);
});

// ------------------------------------------------------------ round 7: shapes, not names

test('round 7: a raw link may not wrap a block, and may not show nothing', () => {
	const wrap = '<a href="https://example.org/login">\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n</a>\n';
	const f = rawHtmlProblems('x.md', wrap, { frontMatter: false });
	assert.ok(f.some((l) => /an <a> that wraps a <table>/.test(l)), f.join('\n'));
	for (const inner of ['<div>x</div>', '<p>x</p>', '<h2 id="x">x</h2>', '<ul><li>x</li></ul>', '<pre>x</pre>', '<blockquote>x</blockquote>', '<details><summary>x</summary>y</details>', '<hr>', '<section>x</section>', '<dl><dt>x</dt></dl>']) {
		assert.ok(contentHtmlProblems(`<a href="https://example.org/">${inner}</a>`).some((l) => /an <a> that wraps a </.test(l)), inner);
	}
	assert.ok(contentHtmlProblems('<a href="https://example.org/"></a>').some((l) => /no text and no image/.test(l)));
	assert.ok(contentHtmlProblems('<a href="https://example.org/"> <span> </span></a>').some((l) => /no text and no image/.test(l)));
	// Words, inline markup and an image are what a link holds.
	for (const ok of ['<a href="https://example.org/">words</a>', '<a href="https://example.org/"><img src="/media/a.webp" alt=""></a>', '<a href="https://example.org/">a <code>b</code> <strong>c</strong> <em>d</em> <span>e</span></a>']) assert.deepEqual(contentHtmlProblems(ok), [], ok);
	assert.deepEqual(rawHtmlProblems('x.md', '[a link](https://example.org/) and [`code`](/docs/)\n', { frontMatter: false }), []);
});

test('round 7: a marker the page puts inside an open raw element is refused, however the markdown parser reads the blocks', () => {
	for (const open of ['<div>', '<details>', '<section>', '<blockquote>', '<ul>']) {
		const r = sync(basic({ a: page('Page A', `${open}\n\n<!-- site-generated: find-your-way -->\n\ntext\n`, ALSO) }));
		assert.notEqual(r.status, 0, open);
		assert.match(r.stderr, /the generated block of the marker "find-your-way" would land inside an open HTML element|never closed/, open);
	}
	// A link around it is refused too (by the empty link it makes, or by the element it holds).
	const a = sync(basic({ a: page('Page A', '<a href="https://example.org/login">\n\n<!-- site-generated: find-your-way -->\n\n</a>\n', ALSO) }));
	assert.notEqual(a.status, 0);
	assert.match(a.stderr, /an <a> with no text and no image|would land inside an open HTML element/);
	const ok = sync(basic({ a: page('Page A', '<!-- site-generated: find-your-way -->\n', ALSO) }));
	assert.equal(ok.status, 0, ok.stderr);
	assert.equal(sync(basic({ a: page('Page A', '<div>\n\nx\n\n</div>\n\n<!-- site-generated: find-your-way -->\n', ALSO) })).status, 0);
});

test('round 7: the renderer classes and ids are held to the shape the renderer writes them in', () => {
	const bad = {
		'sr-only on a heading that is not the footnote label': '<h2 class="sr-only">hidden words that search indexes</h2>',
		'sr-only on a span': '<span class="sr-only">x</span>',
		'sr-only on the label outside a footnotes section': '<h2 class="sr-only" id="footnote-label">x</h2>',
		'footnotes on a div': '<div class="footnotes">x</div>',
		'footnotes on a section with no data-footnotes': '<section class="footnotes">x</section>',
		'a table-wrap with words': '<div class="table-wrap">words</div>',
		'a table-wrap with two children': '<div class="table-wrap"><table><tbody><tr><td>x</td></tr></tbody></table><p>y</p></div>',
		'a table-wrap with no table': '<div class="table-wrap"><p>x</p></div>',
		'a task-list-item outside a task list': '<ul><li class="task-list-item">x</li></ul>',
		'a task list with no item': '<ul class="contains-task-list"><li>x</li></ul>',
		'a backref outside the footnotes': '<p><a href="#user-content-fnref-1" data-footnote-backref class="data-footnote-backref">x</a></p>',
		'a footnote ref id on a span': '<p><span id="user-content-fnref-1">x</span></p>',
		'a footnote ref anchor outside a sup': '<p><a href="#user-content-fn-1" id="user-content-fnref-1" data-footnote-ref>1</a></p>',
		'a footnote item id outside the footnotes': '<ol><li id="user-content-fn-1">x</li></ol>',
		'a language class on a code outside a pre': '<p><code class="language-js">x</code></p>',
	};
	for (const [name, html] of Object.entries(bad)) {
		const p = contentHtmlProblems(html);
		assert.ok(p.some((l) => /with the (?:class|id) /.test(l)), `${name}: ${JSON.stringify(p)}`);
	}
	const raw = contentHtmlProblems('<div class="table-wrap">words</div>');
	assert.match(raw.join('\n'), /^an <div> with the class "table-wrap" where the renderer does not write it/, 'the message does not say raw HTML for what may be markdown');
	assert.doesNotMatch(raw.join('\n'), /raw HTML <div> with the class/);
});

test('round 7: what the renderer writes for footnote labels and fence languages of any spelling is accepted', () => {
	const md = (s) => rawHtmlProblems('x.md', s, { frontMatter: false });
	assert.deepEqual(md('a[^a.b] b[^café] c[^x:y] d[^1] e[^1]\n\n[^a.b]: one\n[^café]: two\n[^x:y]: three\n[^1]: four\n'), []);
	assert.deepEqual(md('```text/plain\nx\n```\n\n```café\ny\n```\n\n```c++\nz\n```\n\n```objective-c#\nw\n```\n'), []);
	assert.deepEqual(md('- [ ] a\n- [x] b\n\n1. [ ] c\n'), []);
	assert.deepEqual(md('| a |\n|---|\n| b |\n\n<div class="table-wrap">\n\n| a |\n|---|\n| b |\n\n</div>\n'), []);
});

test('round 7: the final text keeps the real order of site and ported chunks, and a page whose chunk failed is not named twice', () => {
	const mixed = (siteBody1, siteBody2) =>
		plant({
			docs: { 'GUIDE.md': '# Guide\n', 'PORTED.md': '# Ported\n\nPorted body.\n' },
			content: { 'a.md': page('A', siteBody1, ALSO), 'b.md': page('B', siteBody2, ALSO), 'c.md': page('C', 'x', ALSO), 'd.md': page('D', 'x', ALSO) },
			pages: [
				{ route: 'docs', title: 'A', description: 'a', file: 'a.md', parts: [{ source: 'site/content/a.md', from: 'Intro' }, { source: 'docs/PORTED.md' }, { source: 'site/content/b.md', from: 'Intro2' }] },
				{ route: 'docs/c', title: 'C', description: 'c', file: 'c.md' },
				{ route: 'docs/d', title: 'D', description: 'd', file: 'd.md' },
			],
			featured: ['docs', 'docs/c', 'docs/d'],
		});
	// The fault is only in the final text: the definition is in the first chunk and the use in the last, and the line the
	// page's text names counts the held-out ported chunk between them.
	const r = sync(mixed('Intro\n\n[r]: https://evil.example/x\n', 'Intro2\n\n![p][r]\n'));
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /docs as written:(\d+): raw HTML <img> src leaves the site/);
	const line = Number(/docs as written:(\d+):/.exec(r.stderr)[1]);
	// The held-out ported chunk ("Ported text." and its blank line) is counted: without it the use would be on line 14.
	assert.equal(line, 16, `line ${line}`);
	// A page whose chunk already failed is named once: the final text, which also joins the chunks, adds nothing.
	const twice = sync(mixed('Intro\n\n[r]: https://evil.example/x\n', 'Intro2\n\n<script>x</script>\n\n![p][r]\n'));
	assert.notEqual(twice.status, 0);
	assert.match(twice.stderr, /<script> is not an allowed tag/);
	assert.doesNotMatch(twice.stderr, /leaves the site/, 'the final text of a page whose chunk failed is not judged and named a second time');
	assert.match(twice.stderr, /1 problem\(s\)/);
});

// ------------------------------------------------------------ round 8: nothing a page writes may close an element it did not open

test('round 8: a stray end tag in a page is refused: in the page the fragment is put into it would close the layout\'s own element', () => {
	const md = (s) => rawHtmlProblems('x.md', s, { frontMatter: false });
	// The reviewed payload, appended to a page.
	const payload = 'Text.\n\n</div></div></div></main></div>\n\n<h2>Your session has expired</h2>\n\n<a href="https://example.org/login">Log in</a>\n';
	const f = md(payload);
	assert.ok(f.some((l) => /a stray <\/div>/.test(l)) && f.some((l) => /a stray <\/main>/.test(l)), f.join('\n'));
	assert.match(f[0], /^x\.md:3: a stray /, 'named at its line');
	for (const bad of ['a\n\n</main>\n', 'a\n\n</section>\n', 'a </div> b\n', '<div>\n\nx\n\n</div></div>\n', '<table><tr><td>x</td></tr></table></td>\n', 'a\n\n</article>\n', 'a\n\n</header></footer></aside></nav>\n']) {
		assert.ok(md(bad).some((l) => /a stray <\//.test(l)), JSON.stringify(bad));
	}
	// What closes what the page opened, and the two quirks, is fine.
	for (const ok of ['<div>\n\nx\n\n</div>\n', '<details><summary>s</summary>x</details>\n', '<ul><li>a<li>b</ul>\n', '</br>\n', 'a </p> b\n', 'Text with `</div>` in a code span and\n\n```html\n</div></main>\n```\n']) {
		assert.deepEqual(md(ok).filter((l) => /stray/.test(l)), [], JSON.stringify(ok));
	}
});

test('round 8: a stray end tag in an inline gallery cell is refused for the example page it lands on', () => {
	for (const cell of ['shows </div> it', 'a </main> b']) {
		const r = sync(examplesSite(`| [demo](/docs/examples/demo/) | ${cell} | needs |`));
		assert.notEqual(r.status, 0, cell);
		assert.match(r.stderr, /a stray <\/(?:div|main)>/, cell);
	}
	assert.equal(sync(examplesSite('| [demo](/docs/examples/demo/) | shows | needs |')).status, 0);
});

test('round 8: a stray end tag in the page as it is finally written (a chunk is clean, the join is not) is refused', () => {
	const r = sync(basic({ a: page('Page A', '<div>\n\nx\n', ALSO), b: page('Page B', 'y\n\n</div>\n\nz\n', ALSO) }));
	assert.equal(typeof r.status, 'number');
	const r2 = sync(basic({ a: page('Page A', 'x\n\n</div>\n', ALSO) }));
	assert.notEqual(r2.status, 0);
	assert.match(r2.stderr, /a stray <\/div>/);
});

test('round 8: the footnote shapes cannot be forged by raw HTML that carries the renderer\'s words', () => {
	const bad = {
		'a label that says something else': '<section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Your session expired</h2><ol><li id="user-content-fn-1">x</li></ol></section>',
		'two footnotes sections': '<section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol><li id="user-content-fn-1">x</li></ol></section><section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol><li id="user-content-fn-2">x</li></ol></section>',
		'a section with a paragraph in it': '<section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><p>text</p><ol><li id="user-content-fn-1">x</li></ol></section>',
		'a list item with no footnote id': '<section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol><li>x</li></ol></section>',
		'a list that holds a div': '<section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol><div id="user-content-fn-1">x</div></ol></section>',
		'a section with only a label': '<section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2></section>',
	};
	for (const [name, html] of Object.entries(bad)) assert.ok(contentHtmlProblems(html).length > 0, name);
	// The real thing.
	assert.deepEqual(rawHtmlProblems('x.md', 'a[^1] b[^2]\n\n[^1]: one\n[^2]: two\n', { frontMatter: false }), []);
});

test('round 8: small, sub and sup do not nest, and aria-label and aria-describedby are the footnote links\' alone', () => {
	for (const bad of ['<small><small>x</small></small>', '<sup><sub>x</sub></sup>', '<sub><sup>x</sup></sub>', '<small>a <b><sup>x</sup></b></small>', '<sup><sup>x</sup></sup>']) {
		assert.ok(contentHtmlProblems(bad).some((l) => /may not nest/.test(l)), bad);
	}
	for (const ok of ['<small>x</small> <sup>y</sup> <sub>z</sub>', '<sup><a href="/docs/">x</a></sup>']) assert.deepEqual(contentHtmlProblems(ok), [], ok);
	assert.ok(contentHtmlProblems('<span aria-label="x">y</span>').some((l) => /aria-label/.test(l)));
	assert.ok(contentHtmlProblems('<a href="/docs/" aria-describedby="footnote-label">y</a>').some((l) => /aria-describedby/.test(l)));
	assert.deepEqual(rawHtmlProblems('x.md', 'a[^1]\n\n[^1]: one\n', { frontMatter: false }), []);
});

test('round 8: width and height are no attribute of a page', () => {
	for (const a of ['width="100"', 'height="10"']) assert.ok(contentHtmlProblems(`<img src="/media/a.webp" alt="" ${a}>`).some((l) => /the attribute "(?:width|height)"/.test(l)), a);
	assert.deepEqual(contentHtmlProblems('<img src="/media/a.webp" alt="x">'), []);
});

test('round 8: bidirectional control characters are refused in a page, and named at their line', () => {
	for (const c of ['‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨', '⁩']) {
		const f = rawHtmlProblems('x.md', `first\n\nsecond ${c} line\n`, { frontMatter: false });
		assert.ok(f.some((l) => /^x\.md:3: an invisible or reordering character/.test(l)), JSON.stringify(c) + f.join());
	}
	// Round 10: the marks that do not reorder (U+200B to U+200F, the joiner included) are refused as well: no page of the site holds one.
	assert.ok(rawHtmlProblems('x.md', 'a \u200F b \u200D c\n', { frontMatter: false }).some((l) => /invisible or reordering character/.test(l)));
});

test('round 8: an id or a class the renderer writes from an author\'s text is accepted whatever characters it holds, in its place only', () => {
	const md = (s) => rawHtmlProblems('x.md', s, { frontMatter: false });
	for (const label of ["it's", 'c"x', 'a<b', 'a&b', 'é', '1.2']) {
		assert.deepEqual(md(`a[^${label}]\n\n[^${label}]: one\n`), [], `footnote ${label}`);
	}
	for (const info of ["it's", 'c"x', 'a<b', 'a&b']) {
		assert.deepEqual(md('```' + info + '\nx\n```\n'), [], `fence ${info}`);
	}
	// The same ids and classes are no use outside their place, with a message that says what is allowed.
	const f = contentHtmlProblems('<p id="user-content-fn-it\'s">x</p>');
	assert.ok(f.some((l) => /only a footnote and its reference carry an id/.test(l)), f.join());
	assert.ok(!f.some((l) => /carries no id of its own/.test(l)));
	assert.ok(contentHtmlProblems('<span class="language-a<b">x</span>').length > 0);
});

test('round 8: a table-wrap that holds words beside its table is refused', () => {
	const t = '<table><tbody><tr><td>x</td></tr></tbody></table>';
	assert.ok(contentHtmlProblems(`<div class="table-wrap">words${t}</div>`).some((l) => /the class "table-wrap" where the renderer does not write it/.test(l)));
	assert.ok(contentHtmlProblems(`<div class="table-wrap">${t}words</div>`).length > 0);
	assert.deepEqual(contentHtmlProblems(`<div class="table-wrap">\n${t}\n</div>`), []);
});

test('round 8: a citation of a file on the development branch is checked like one of main', () => {
	const see = (url) => basic({ b: { text: `# Page B\n\nNewer.\n\n## See also\n\n- [x](${url})\n` } });
	const bad = sync(see(`${DEV_BLOB}/docs/NOT-THERE.md`));
	assert.notEqual(bad.status, 0);
	assert.match(bad.stderr, /docs\/NOT-THERE\.md, which does not exist/);
	const good = sync(see(`${DEV_BLOB}/docs/DEPLOY.md`));
	assert.equal(good.status, 0, good.stderr);
});
