// scripts/check-dist-html.mjs: the built site, read as a browser reads it. Each
// refusal is planted in a small dist tree and asserted by its own words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { threadCpuSeconds } from './helpers/cpu.mjs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { distProblems, htmlProblems, readAllowed, ALLOWED_EXT } from '../scripts/check-dist-html.mjs';

/** A built page as Starlight lays it out, with `body` as the content region and `before` ahead of the layout. */
const intact = (body, before = '') => `<!doctype html><html><head><title>t</title></head><body>${before}<div class="main-pane"><main data-pagefind-body><div class="content-panel"><div class="sl-container"><div class="sl-markdown-content">${body}</div></div></div><div class="content-panel"><div class="sl-container"><footer class="sl-flex"></footer></div></div></main></div></body></html>`;
const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(here, 'scripts', 'check-dist-html.mjs');
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const page = (body, head = '') => `<!doctype html><html><head><title>t</title>${head}</head><body>${body}</body></html>`;
const problems = (html, allowed = new Set()) => htmlProblems(html, 'p.html', allowed);

function dist(t, files) {
	const d = mkdtempSync(path.join(tmpdir(), 'dist-html-'));
	t.after(() => rmSync(d, { recursive: true, force: true }));
	for (const [rel, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
		writeFileSync(path.join(d, rel), text);
	}
	return d;
}

test('a plain page, same-origin links, JSON-LD, an /_astro script and a hashed inline script pass', () => {
	const inline = 'document.title = "x";';
	const html = page(
		`<a href="/docs/">d</a><a href="https://example.com/x">e</a><img src="/media/a.webp" srcset="/media/a.webp 1x, /media/b.webp 2x"><form class="search" action="/docs/" method="get"><input name="search"></form>
		<script type="module" src="/_astro/page.abc123.js"></script><script>${inline}</script>
		<script type="application/ld+json">{"@context":"https://schema.org"}</script>`,
		'<link rel="canonical" href="https://orkstack.io/docs/"><link rel="stylesheet" href="/_astro/a.css"><link rel="icon" href="#"><meta http-equiv="refresh" content="0;url=/docs/new/"><meta name="robots" content="noindex"><style>a{background:url(/x.png)}b{fill:url(#g)}</style>',
	);
	assert.deepEqual(problems(html, new Set([sha(inline)])), []);
});

const refused = {
	'an event attribute': [page('<div onclick="x()">y</div>'), /an event attribute \(onclick\) on <div>/],
	'an event attribute in any case': [page('<img src=x OnError=alert(1)>'), /an event attribute \(onerror\) on <img>/],
	'a javascript: href': [page('<a href="javascript:alert(1)">y</a>'), /<a> href has the scheme javascript:/],
	'a padded, mixed-case javascript: href': [page('<a href=" \n JaVa\tScRiPt:alert(1)">y</a>'), /<a> href has the scheme javascript:/],
	'an entity-encoded javascript: href': [page('<a href="&#106;avascript:alert(1)">y</a>'), /<a> href has the scheme javascript:/],
	'a vbscript: src': [page('<img src="vbscript:x">'), /<img> src leaves the site \(vbscript:/],
	'a data:text/html src': [page('<iframe src="data:text/html,x"></iframe>'), /a <iframe> element/],
	'a javascript: action': [page('<form action="javascript:x()"></form>'), /<form> action leaves the site \(javascript:/],
	'a javascript: formaction': [page('<form action="/x"><button formaction="javascript:x()">b</button></form>'), /<button> formaction leaves the site \(javascript:/],
	'a javascript: xlink:href': [page('<svg xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="javascript:x()"><text>t</text></a></svg>'), /xlink:href has the scheme javascript:/],
	'a javascript: poster': [page('<video poster="javascript:x()"></video>'), /<video> poster leaves the site \(javascript:/],
	'a javascript: srcset candidate': [page('<img srcset="/a.png 1x, javascript:x() 2x">'), /<img> srcset leaves the site \(javascript:/],
	'an iframe': [page('<iframe src="/x"></iframe>'), /a <iframe> element/],
	'an object': [page('<object data="/x"></object>'), /a <object> element/],
	'an embed': [page('<embed src="/x">'), /a <embed> element/],
	'a frameset': [`<!doctype html><html><head></head><frameset><frame src="/x"></frameset></html>`, /a <frameset> element|a <frame> element/],
	'an applet': [page('<applet code="x"></applet>'), /an? <applet> element/],
	'a portal': [page('<portal src="/x"></portal>'), /a <portal> element/],
	'a base': [page('', '<base href="https://evil.example/">'), /a <base> element/],
	'a POST form': [page('<form action="/x" method="post"></form>'), /a <form> that is not a same-origin GET \(method post/],
	'a form to another origin': [page('<form action="https://evil.example/s" method="get"></form>'), /a <form> that is not a same-origin GET/],
	'a form to a protocol-relative action': [page('<form action="//evil.example/s"></form>'), /a <form> that is not a same-origin GET/],
	'a meta http-equiv set-cookie': [page('', '<meta http-equiv="set-cookie" content="a=b">'), /a <meta http-equiv=set-cookie>/],
	'a meta refresh to another origin': [page('', '<meta http-equiv="refresh" content="0;url=https://evil.example/">'), /a <meta http-equiv=refresh>/],
	'a meta refresh to a protocol-relative URL': [page('', '<meta http-equiv="refresh" content="0;url=//evil.example/">'), /a <meta http-equiv=refresh>/],
	'a meta content-security-policy': [page('', '<meta http-equiv="Content-Security-Policy" content="default-src *">'), /a <meta http-equiv=content-security-policy>/],
	'a link to another origin': [page('', '<link rel="stylesheet" href="https://evil.example/a.css">'), /a <link> to another origin \(https:\/\/evil\.example\/a\.css\)/],
	'a protocol-relative link': [page('', '<link rel="stylesheet" href="//evil.example/a.css">'), /a <link> to another origin/],
	'a link to the site\'s name on another host': [page('', '<link rel="canonical" href="https://orkstack.io.evil.example/">'), /a <link> to another origin/],
	'a style @import': [page('<style>@import "/x.css";</style>'), /a <style> with an @import/],
	'a style url() to another origin': [page('<style>a{background:url(https://evil.example/a.png)}</style>'), /a <style> with a url\(https:\/\/evil\.example\/a\.png\) to another origin/],
	'a style attribute url() to a protocol-relative URL': [page('<div style="background:url(//evil.example/a.png)">x</div>'), /<div> style attribute with a url\(\/\/evil\.example\/a\.png\) to another origin/],
	'a style attribute @import': [page('<p style="@import url(/x.css)">x</p>'), /<p> style attribute with an @import/],
	'a style data: url()': [page('<style>a{background:url(data:image/svg+xml,x)}</style>'), /a url\(data:image\/svg\+xml,x\) to another origin/],
	'a script with an external src': [page('<script src="https://evil.example/a.js"></script>'), /an executable script with src https:\/\/evil\.example\/a\.js, not under \/_astro\//],
	'a script src outside /_astro/': [page('<script type="module" src="/other/a.js"></script>'), /not under \/_astro\//],
	'a script src with a dot-dot segment': [page('<script src="/_astro/../x.js"></script>'), /not under \/_astro\//],
	'a protocol-relative script src': [page('<script src="//evil.example/_astro/a.js"></script>'), /not under \/_astro\//],
	'an inline script not on the list': [page('<script>alert(1)</script>'), /an inline script not in scripts\/dist-inline-scripts\.json \(sha256 [0-9a-f]{64}, starts: alert\(1\)\)/],
	'an inline module script not on the list': [page('<script type="module">import("/x.js")</script>'), /an inline script not in scripts\/dist-inline-scripts\.json/],
	'an inline text/javascript script not on the list': [page('<script type="text/javascript">1</script>'), /an inline script not in/],
	'an inline script differing by one byte from a listed one': [page('<script>document.title = "x"; </script>'), /an inline script not in/],
	'an svg script with an href': [page('<svg><script href="https://evil.example/a.js"></script></svg>'), /an executable script with src https:\/\/evil\.example\/a\.js/],
};
for (const [name, [html, re]] of Object.entries(refused)) {
	test(`refuses ${name}`, () => {
		const found = problems(html, new Set([sha('document.title = "x";')]));
		assert.ok(found.some((p) => re.test(p)), `${name}: wanted ${re}, got ${JSON.stringify(found)}`);
	});
}

test('every file under dist must have an extension the build emits', (t) => {
	const d = dist(t, { 'index.html': page('x'), 'a.xhtml': '<html/>', 'b.HTM': '<html/>', 'c.php': 'x', 'noext': 'x', 'ok/data.json': '{}', 'sitemap-0.xml': '<urlset/>' });
	const { problems: p } = distProblems(d, new Set());
	assert.deepEqual(p.sort(), [
		'a.xhtml: the extension .xhtml is not one the build emits',
		'b.HTM: the extension .htm is not one the build emits',
		'c.php: the extension .php is not one the build emits',
		'noext: a file with no extension is not one the build emits',
	]);
	assert.ok(!ALLOWED_EXT.has('xhtml') && !ALLOWED_EXT.has('htm'));
});

test('an upper-case .HTML is still read as a page', (t) => {
	const d = dist(t, { 'A.HTML': page('<div onclick="x()">y</div>') });
	assert.match(distProblems(d, new Set()).problems.join('\n'), /A\.HTML(?::\d+:\d+)?: an event attribute \(onclick\)/);
});

test('an xml file with a stylesheet instruction, a DOCTYPE, a foreign element or an event attribute is refused', (t) => {
	const cases = [
		['<?xml-stylesheet href="a.xsl"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>', /a stylesheet instruction or a DOCTYPE/],
		['<!DOCTYPE urlset [<!ENTITY a "b">]><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>', /a stylesheet instruction or a DOCTYPE/],
		['<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><x:script xmlns:x="http://www.w3.org/1999/xhtml">1</x:script></urlset>', /<script> in the namespace http:\/\/www\.w3\.org\/1999\/xhtml/],
		['<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><svg xmlns="http://www.w3.org/2000/svg"/></urlset>', /<svg> in the namespace http:\/\/www\.w3\.org\/2000\/svg/],
		['<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" onload="x()"/>', /an event attribute \(onload\) on <urlset>/],
		['<urlset', /not well-formed XML/],
	];
	for (const [body, re] of cases) {
		const d = dist(t, { 'sitemap.xml': body });
		assert.match(distProblems(d, new Set()).problems.join('\n'), re, body);
	}
	const ok = dist(t, { 'sitemap.xml': '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"><url><loc>https://orkstack.io/</loc></url></urlset>' });
	assert.deepEqual(distProblems(ok, new Set()).problems, []);
});

// ------------------------------------------------------------ round 2: payloads a browser tokenises differently
const C1 = {
	'a comment ended by <!-->': ['<!--> <script type="text/javascript1.5">window.__x=1</script> -->', /a <script> of type "text\/javascript1\.5"/],
	'a comment ended by <!--->': ['<!---> <script type="text/javascript1.5">window.__x=1</script> -->', /a <script> of type "text\/javascript1\.5"/],
	'a comment ended by --!>': ['<!-- x --!> <script type="text/javascript1.5">window.__x=1</script> -->', /a <script> of type "text\/javascript1\.5"/],
	'a quote in an attribute name': ['<div a"=x><script type="text/javascript1.5">x</script>"</div>', /odd attribute name "a\\""/],
	'a noscript holding a closing tag in an attribute': ['<noscript><p title="</noscript><img src=x onerror=x>"></p></noscript>', /a <noscript> element/],
	'the img a noscript hides': ['<noscript><p title="</noscript><img src=x onerror=x>"></p></noscript>', /an event attribute \(onerror\) on <img>/],
	'a declarative shadow root': ['<div><template shadowrootmode="open"><img src=x onerror=x></template></div>', /a <template> element/],
	'the img a template hides': ['<div><template shadowrootmode="open"><img src=x onerror=x></template></div>', /an event attribute \(onerror\) on <img>/],
	'a shadowrootmode attribute': ['<div shadowrootmode="open">x</div>', /has a shadowrootmode attribute/],
	'an svg set on href': ['<svg><a><set attributeName="href" to="javascript:alert(1)"/></a></svg>', /a <set> element/],
	'an svg animate values': ['<svg><a><animate attributeName="href" values="javascript:alert(1)"/></a></svg>', /an? <animate> element/],
	'an svg animate from': ['<svg><a><animate attributeName="href" from="javascript:alert(1)"/></a></svg>', /an? <animate> element/],
	'an svg animateTransform': ['<svg><animateTransform attributeName="transform"/></svg>', /an? <animatetransform> element/],
	'an importmap': ['<script type="importmap">{"imports":{}}</script>', /a <script> of type "importmap"/],
	'speculation rules': ['<script type="speculationrules">{}</script>', /a <script> of type "speculationrules"/],
	'text/x-javascript': ['<script type="text/x-javascript">1</script>', /a <script> of type "text\/x-javascript"/],
	'a script with a language attribute and a data type': ['<script type="text/ecmascript">1</script>', /a <script> of type "text\/ecmascript"/],
	'an img from another origin': ['<img src="https://t.example/p.png">', /<img> src leaves the site \(https:\/\/t\.example\/p\.png\)/],
	'an img srcset from another origin': ['<img srcset="/a.png 1x, //t.example/p.png 2x">', /<img> srcset leaves the site/],
	'a ping attribute': ['<a href="/x" ping="https://t.example/">x</a>', /<a> has a ping attribute/],
	'a style with a CSS escape': ['<style>a{background:u\\72l(https://evil.example/x)}</style>', /a <style> with a backslash/],
	'a style attribute with a CSS escape': ['<p style="b:\\75rl(//e.example/a)">x</p>', /style attribute with a backslash/],
	'image-set()': ['<style>a{background:image-set("//e.example/a.png" 1x)}</style>', /image-set\( in a style/],
	'src() in a style': ['<p style="background:src(&quot;//e.example/a&quot;)">x</p>', /src\( in a style/],
	'cross-fade()': ['<style>a{background:cross-fade(url(/a) 50%)}</style>', /cross-fade\( in a style/],
	'paint()': ['<style>a{background:paint(x)}</style>', /paint\( in a style/],
	'a url() that never closes': ['<style>a{background:url(/x</style>', /an unreadable url\(\)/],
};
for (const [name, [html, re]] of Object.entries(C1)) {
	test(`dist refuses ${name}`, () => {
		const found = problems(page(html));
		assert.ok(found.some((p) => re.test(p)), `wanted ${re}, got ${JSON.stringify(found)}`);
	});
}

test('dist: a <script language> with no type is executable and held to the same hash rule', () => {
	assert.ok(problems(page('<script language="javascript">alert(1)</script>')).some((p) => /an inline script not in/.test(p)));
});

test('dist: the page parts that scripting turns into text are read as a browser reads them', () => {
	// Under scripting a <noscript>'s content is raw text; a tag it ends in an attribute is a tag of the page.
	const html = '<!doctype html><html><body><noscript><p title="</noscript><img src=x onerror=x>"></p></noscript></body></html>';
	assert.ok(problems(html).some((p) => /an event attribute \(onerror\) on <img>/.test(p)));
});

test('dist: timing, 200 KB of repeated `url(` or `<!--` is read in under a second of thread CPU', () => {
	for (const unit of ['url(', '<!--', '<p style="background:url(', '<a ', 'a{b:url(x}']) {
		const body = unit.repeat(Math.ceil(200000 / unit.length));
		const secs = threadCpuSeconds(() => problems(page(`<style>${body}</style><p style="${unit.includes('<') ? '' : body}">x</p>`)));
		assert.ok(secs < 1, `${JSON.stringify(unit)}: ${secs}s`);
	}
});

test('the allow-list file is a list of sha256 hashes, and rejects anything else', (t) => {
	const d = dist(t, { 'a.json': JSON.stringify({ sha256: ['abc'] }), 'b.json': JSON.stringify({ nope: 1 }) });
	assert.throws(() => readAllowed(path.join(d, 'a.json')), /64-digit hex/);
	assert.throws(() => readAllowed(path.join(d, 'b.json')), /64-digit hex/);
	assert.ok(readAllowed().size > 0);
});

const cli = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('CLI: a clean tree exits 0; a refusal exits 1 naming file and reason; an empty or missing tree exits 2', (t) => {
	const inlineOk = readFileSync(path.join(here, 'scripts/dist-inline-scripts.json'), 'utf8');
	assert.ok(inlineOk.includes('sha256'));
	const good = dist(t, { 'index.html': page('<a href="/docs/">d</a>') });
	assert.equal(cli(good).status, 0);
	const bad = dist(t, { 'index.html': page('<div onclick="x()">y</div>') });
	const r = cli(bad);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /index\.html:\d+:\d+: an event attribute \(onclick\) on <div>/);
	assert.equal(cli(dist(t, {})).status, 2);
	assert.equal(cli(path.join(good, 'nope')).status, 2);
});

test('CLI --print-hashes prints every inline script\'s hash as the allow-list\'s JSON and writes nothing', (t) => {
	const s1 = 'a();';
	const d = dist(t, { 'index.html': page(`<script>${s1}</script><script type="application/ld+json">{}</script><script src="/_astro/a.js"></script>`) });
	const before = readFileSync(path.join(here, 'scripts/dist-inline-scripts.json'), 'utf8');
	const r = cli('--print-hashes', d);
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(JSON.parse(r.stdout).sha256, [sha(s1)]);
	assert.equal(readFileSync(path.join(here, 'scripts/dist-inline-scripts.json'), 'utf8'), before);
});

test('dist URL decisions: what a page legitimately holds passes', () => {
	for (const h of ['<a href="https://github.com/x/y">g</a>', '<a href="mailto:a@b.example">m</a>', '<a href="#top">t</a>', '<a href="../x/">r</a>', '<img src="/media/a.webp" alt="">', '<img src="https://orkstack.io/media/a.webp" alt="">', '<img srcset="/a.png 1x, /b.png 2x" alt="">', '<svg><use href="#icon"/></svg>', '<link rel="canonical" href="https://orkstack.io/docs/x/">', '<p style="color:red">x</p>', '<form action="/search" method="get"></form>']) {
		assert.deepEqual(problems(page(h)), [], h);
	}
});

test('dist: a script with more than one of src, href and xlink:href has each one judged', () => {
	const f = problems(page('<script src="/_astro/a.js" href="https://evil.example/x.js"></script>'));
	assert.ok(f.some((p) => /an executable script with src https:\/\/evil\.example/.test(p)), JSON.stringify(f));
	assert.deepEqual(problems(page('<script src="/_astro/a.js"></script>')), []);
});

test('dist: a problem names the page, line and column of the element', () => {
	const html = '<!doctype html><html><head><title>t</title></head><body>\n<p>ok</p>\n  <div onclick="x()">y</div></body></html>';
	const f = htmlProblems(html, 'docs/a/index.html', new Set());
	assert.match(f[0], /^docs\/a\/index\.html:3:3: an event attribute \(onclick\)/);
});

test('dist: a relative URL is judged against the page it is on', () => {
	assert.deepEqual(htmlProblems(page('<img src="x.png" alt="">'), 'docs/a/index.html', new Set()), []);
	assert.ok(htmlProblems(page('<img src="\\\\evil.example/x.png" alt="">'), 'docs/a/index.html', new Set()).some((p) => /<img> src leaves the site/.test(p)));
});

test('dist: a data attribute, a hidden select and a parse error are findings on their own', () => {
	const doc = (body) => intact(body);
	assert.ok(htmlProblems(doc('<p data-x="1">x</p>'), 'a.html', new Set()).some((p) => /content region: <p> has the attribute "data-x"/.test(p)));
	assert.ok(htmlProblems(doc('<!--><select><img src=x onerror=alert(1)></select>-->'), 'a.html', new Set()).length > 0);
	assert.ok(htmlProblems('<!doctype html><title>t</title><div a"=x>', 'a.html', new Set()).some((p) => /odd attribute name|malformed HTML/.test(p)));
});

test('dist: the content region is held to the page allowlist, with its tolerated elements named', () => {
	const doc = (body) => intact(body);
	assert.deepEqual(htmlProblems(doc('<h2 id="a">x</h2><p>t <code>c</code></p><figure><button>copy</button></figure><span aria-hidden="true"><svg viewBox="0 0 1 1"><path d="M0 0"/></svg></span><id>placeholder</id>'), 'a.html', new Set()), []);
	for (const bad of ['<textarea>x</textarea>', '<audio></audio>', '<p style="x">y</p>', '<dialog open>x</dialog>']) {
		assert.ok(htmlProblems(doc(bad), 'a.html', new Set()).some((p) => /content region/.test(p)), bad);
	}
});

test('dist: a page nested past the bound is refused by depth, quickly, and its other findings are still named', () => {
	const deep = '<div>'.repeat(20000) + '<img src=x onerror=x>' + '</div>'.repeat(20000);
	let f;
	const secs = threadCpuSeconds(() => {
		f = problems(page(deep));
	});
	assert.ok(f.some((p) => /nests elements \d+ deep/.test(p)), f.slice(0, 3).join('|'));
	assert.ok(f.some((p) => /an event attribute \(onerror\) on <img>/.test(p)));
	assert.ok(secs < 3, `${secs}s`);
});

// ------------------------------------------------------------ round 4

import { gzipSync } from 'node:zlib';
import { pagefindProblems, MAX_FRAGMENT_BYTES } from '../scripts/check-dist-html.mjs';

const region = (body) => intact(body);
const regionFound = (body) => htmlProblems(region(body), 'docs/a/index.html', new Set());

test('round 4: descendants of a tolerated wrapper are judged, not dropped with it', () => {
	const bad = {
		'figure holding a dialog': ['<figure><dialog open>x</dialog></figure>', /<dialog>/],
		'figure holding an input and a textarea': ['<figure><input><textarea>x</textarea></figure>', /<textarea>|<input>/],
		'header holding a data-pagefind-meta span': ['<header><span data-pagefind-meta="url:javascript:alert(document.domain)//">x</span></header>', /search-index attribute data-pagefind-meta/],
		'figure holding a data-pagefind-meta span': ['<figure><span data-pagefind-meta="url:javascript:alert(1)//">zqxjkv</span></figure>', /search-index attribute data-pagefind-meta/],
		'button holding an img with onerror': ['<button><img src="/a.png" onerror="alert(1)"></button>', /onerror/],
		'svg holding a javascript: link': ['<svg><a href="javascript:alert(1)"><text>x</text></a></svg>', /href has the scheme javascript:/],
		'label holding a select': ['<label><select><option>a</option></select></label>', /<select>|<option>|a <select> element/],
		'figure holding an iframe': ['<figure><iframe src="/x"></iframe></figure>', /<iframe>/],
	};
	for (const [name, [html, re]] of Object.entries(bad)) {
		const f = regionFound(html);
		assert.ok(f.some((p) => re.test(p)), `${name}: ${JSON.stringify(f)}`);
	}
});

test('round 4: every data-pagefind attribute but the two the templates use is refused anywhere', () => {
	for (const a of ['data-pagefind-meta="url:x"', 'data-pagefind-filter="a:b"', 'data-pagefind-sort="a:1"', 'data-pagefind-weight="9"', 'data-pagefind-default-meta="url:x"']) {
		assert.ok(problems(page(`<p ${a}>x</p>`)).some((p) => /search-index attribute/.test(p)), a);
	}
	assert.ok(problems(page('<div data-pagefind-body>x</div>')).some((p) => /data-pagefind-body/.test(p)), 'body only on main');
	assert.deepEqual(problems(page('<main data-pagefind-body><span data-pagefind-ignore>x</span></main>')), []);
});

const fragment = (obj) => gzipSync(Buffer.concat([Buffer.from('pagefind_dcd'), Buffer.from(JSON.stringify(obj))]));
test('round 4: a search-index fragment with a script url, a foreign url or a script meta url is refused; a normal one passes', () => {
	assert.deepEqual(pagefindProblems(fragment({ url: '/docs/a/', content: 'x', meta: { title: 'T', image: '/media/a.webp' } }), 'f.pf_fragment'), []);
	for (const bad of [{ url: 'javascript:alert(1)' }, { url: '/docs/a/', meta: { url: 'javascript:alert(1)//' } }, { url: '//evil.example/x' }, { url: 'https://evil.example/' }, { url: '/docs/a/', meta: { image: 'data:text/html,x' } }, { url: '/docs/a/', meta: { image: ' java\tscript:alert(1)' } }, { url: 5 }]) {
		assert.ok(pagefindProblems(fragment(bad), 'f.pf_fragment').length > 0, JSON.stringify(bad));
	}
	assert.match(pagefindProblems(Buffer.from('not gzip'), 'f.pf_fragment')[0], /cannot be read/);
});

test('round 4: a planted fragment in a dist tree is found by the tree walk', (t) => {
	const d = dist(t, { 'index.html': page('<p>x</p>'), 'pagefind/fragment/en_1.pf_fragment': fragment({ url: 'javascript:alert(1)//' }) });
	assert.match(distProblems(d, new Set()).problems.join('\n'), /pagefind\/fragment\/en_1\.pf_fragment: url "javascript:/);
});

test('round 4: ids and names that DOM clobbering would care about are fine in a content region', () => {
	for (const id of ['before', 'name', 'role', 'target', 'images', 'submit', 'location', 'cookie', 'forms', 'title']) {
		assert.deepEqual(regionFound(`<h2 id="${id}">${id}</h2>`), [], id);
	}
});

test('round 4: attribute-free unknown or placeholder elements in a ported doc are inert, and their children are still judged', () => {
	assert.deepEqual(regionFound('<p>a <run-id>x</run-id> <owner>y</owner> <time>z</time> <data>d</data> <var>v</var> <output>o</output></p><address>a</address>'), []);
	assert.ok(regionFound('<run-id><img src="/a.png" onerror="x()"></run-id>').some((p) => /onerror/.test(p)));
});

test('round 4: what the renderer legitimately emits passes the region check', () => {
	const ok = [
		'<table><thead><tr><th style="text-align: left">a</th><th style="text-align: right">b</th></tr></thead><tbody><tr><td style="text-align: center">1</td></tr></tbody></table>',
		'<p>t<sup><a href="#user-content-fn-1" id="user-content-fnref-1" data-footnote-ref aria-describedby="footnote-label">1</a></sup></p><section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol><li id="user-content-fn-1">n <a href="#user-content-fnref-1" data-footnote-backref aria-label="Back to reference 1" class="data-footnote-backref">↩</a></li></ol></section>',
		'<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" disabled> t</li><li class="task-list-item"><input type="checkbox" checked disabled> d</li></ul>',
	];
	for (const h of ok) assert.deepEqual(regionFound(h), [], h.slice(0, 50));
	for (const bad of ['<p style="text-align: left">x</p>', '<table><tbody><tr><td style="text-align: left; background:url(//e.example/a)">x</td></tr></tbody></table>', '<input type="text">', '<input type="checkbox">', '<input type="checkbox" disabled onclick="x()">']) {
		assert.ok(regionFound(bad).length > 0, bad);
	}
});

// ------------------------------------------------------------ round 5: each tolerated shape is exact

const cellRegion = (style) => `<table><tbody><tr><td style="${style}">x</td></tr></tbody></table>`;

test('round 5: a table cell style is exactly the renderer\'s alignment: nothing may follow it, and it is only on a th or td', () => {
	assert.deepEqual(regionFound(cellRegion('text-align: left')), []);
	for (const bad of ['text-align: left; position:fixed;inset:0', 'position:fixed;inset:0', 'text-align: left;', 'color:red']) {
		assert.ok(regionFound(cellRegion(bad)).length > 0, bad);
	}
	assert.ok(regionFound('<div style="text-align: left">x</div>').length > 0);
});

test('round 5: the token-colour style is only on a span and only custom properties of plain values; the aspect-ratio style only on a video and only as one ratio', () => {
	assert.deepEqual(regionFound('<span style="--0:#bd93f9;--1:#6d28d9">x</span>'), []);
	assert.deepEqual(regionFound('<span style="--a:red">x</span>'), []);
	for (const bad of ['--0:#fff;position:fixed', 'color:red', '--0:#fff;--1:url(//e.example/x)', '--0:#fff; --1:#000', 'position:fixed;--0:#fff']) {
		assert.ok(regionFound(`<span style="${bad}">x</span>`).length > 0, bad);
	}
	assert.ok(regionFound('<div style="--0:#fff">x</div>').length > 0, 'a custom property on a div');
	assert.ok(regionFound('<p style="--0:#fff">x</p>').length > 0, 'a custom property on a p');
	const video = (style, tag = 'video') => `<${tag} style="${style}" src="/media/a.mp4"></${tag}>`;
	assert.deepEqual(regionFound(video('aspect-ratio: 16 / 9')), []);
	for (const bad of ['aspect-ratio: 16 / 9; position:fixed', 'aspect-ratio: 16/9', 'aspect-ratio: auto', 'position:fixed', 'aspect-ratio: 16 / 9;']) {
		assert.ok(regionFound(video(bad)).length > 0, bad);
	}
	assert.ok(regionFound('<div style="aspect-ratio: 16 / 9">x</div>').length > 0, 'an aspect ratio on a div');
});

test('round 5: data-code is only on the copy button', () => {
	assert.deepEqual(regionFound('<button data-code="a &lt;b&gt;">x</button>'), []);
	for (const el of ['<div data-code="x">x</div>', '<span data-code="x">x</span>', '<a href="/a/" data-code="x">x</a>', '<p data-code>x</p>']) assert.ok(regionFound(el).length > 0, el);
});

test('round 5: the settings search box is exactly that: type search and its five attributes, nothing else', () => {
	const input = (attrs) => `<input ${attrs}>`;
	const ok = 'type="search" placeholder="Filter" data-settings-input aria-label="Filter" id="settings-filter"';
	assert.deepEqual(regionFound(input(ok)), []);
	for (const bad of [`${ok} class="x"`, `${ok} disabled`, `${ok} hidden`, `${ok} tabindex="1"`, `${ok} role="button"`, `${ok} title="x"`, `${ok} autofocus`, `${ok} onfocus="x()"`, `${ok} value="x"`, `${ok} name="q"`, `${ok} formaction="/x"`, 'type="text" placeholder="Filter"', 'type="password"', 'type="file"', 'type="image" src="/a.png"', '', 'type="checkbox"', `${ok} data-pagefind-meta="url:x"`]) {
		assert.ok(regionFound(input(bad)).length > 0, bad);
	}
});

test('round 5: a fragment\'s image must be this site\'s; an image on another origin or a bare host is refused, a path of the site passes', () => {
	assert.deepEqual(pagefindProblems(fragment({ url: '/docs/a/', meta: { image: '/media/a.webp' } }), 'f'), []);
	for (const image of ['https://evil/x.png', '//evil/x.png', 'x.png', 'data:image/png;base64,AA', 'javascript:1']) {
		const f = pagefindProblems(fragment({ url: '/docs/a/', meta: { image } }), 'f.pf_fragment');
		assert.ok(f.some((p) => /meta\.image/.test(p) && /not a root-relative path/.test(p)), `${image}: ${f}`);
		assert.ok(f.every((p) => /\(document "\/docs\/a\/"\)$/.test(p)), 'each finding names its document');
	}
});

test('round 5: a gzip bomb is refused by its inflated size, not inflated', () => {
	const bomb = gzipSync(Buffer.concat([Buffer.from('pagefind_dcd{"url":"/docs/a/"}'), Buffer.alloc(MAX_FRAGMENT_BYTES + 4096, 0x20)]));
	assert.ok(bomb.length < 200000, 'the fixture is small compressed');
	const secs = threadCpuSeconds(() => {
		const f = pagefindProblems(bomb, 'bomb.pf_fragment');
		assert.match(f[0], /^bomb\.pf_fragment: a search-index fragment that cannot be read \(/);
	});
	assert.ok(secs < 5, `${secs}s`);
});

test('round 5: a fragment\'s words, filters and anchors that would run markup are refused; ordinary words naming a tag are not', () => {
	const ok = { url: '/docs/a/', content: 'run orkctl stats usage -s <period> and the <svg> element; a <task> id', filters: {}, meta: { title: 'T' }, anchors: [{ element: 'h2', id: 'a-b_c.d:e', text: 'About <input> boxes', location: 0 }] };
	assert.deepEqual(pagefindProblems(fragment(ok), 'f'), []);
	const bad = {
		'an event handler in the content': { ...ok, content: 'x <img src=x onerror=alert(1)>' },
		'a tag with a handler after other attributes': { ...ok, content: 'x <a href="/" class="c" onclick="x()">y</a>' },
		'a handler in a hyphenated tag': { ...ok, content: '<my-tag onfoo=1>' },
		'markup in a filter value': { ...ok, filters: { kind: ['<b>x</b>'] } },
		'markup in a filter name': { ...ok, filters: { '<b>': ['x'] } },
		'markup in a filter': { ...ok, filters: { kind: ['<b>'] } },
		'an anchor id with a quote': { ...ok, anchors: [{ element: 'h2', id: 'a" onclick="x', text: 't', location: 0 }] },
		'an anchor id with an angle bracket': { ...ok, anchors: [{ element: 'h2', id: 'a<b', text: 't', location: 0 }] },
		'an anchor element that is not a tag name': { ...ok, anchors: [{ element: 'h2><img', id: 'a', text: 't', location: 0 }] },
		'a script URL as the meta image': { ...ok, meta: { image: ' java\tscript:alert(1)' } },
		'a script URL as the url': { ...ok, url: 'javascript:alert(1)' },
		'a handler in an anchor text': { ...ok, anchors: [{ element: 'h2', id: 'a', text: '<b onmouseover=x()>t', location: 0 }] },
		'content that is not text': { ...ok, content: { a: 1 } },
	};
	for (const [name, doc] of Object.entries(bad)) assert.ok(pagefindProblems(fragment(doc), 'f.pf_fragment').length > 0, name);
});

test('round 5: the region round-trip check does not mistake a tolerated removal for a rewrite (its failing case is unreachable from markup, so it is held by the roundTripProblems unit test)', () => {
	// The real dist has <link> and <script> inside the expressive-code wrapper: tolerated (judged elsewhere), so no finding.
	assert.deepEqual(regionFound('<div class="expressive-code"><link rel="stylesheet" href="/_astro/ec.css"><script type="module" src="/_astro/ec.js"></script><figure class="frame"><pre data-language="yaml"><code>x</code></pre></figure></div>'), []);
});

// ------------------------------------------------------------ round 6: the region borrows no layout class or id

test('round 6: a content region element with a class or id the layout or the search UI styles read is refused', () => {
	const bad = {
		'the click-hijack payload': '<div id="starlight__search"><a class="pagefind-ui__result-link" href="https://example.org/login">x</a></div>',
		'a menu class': '<div class="sl-menu"><a href="/a/">x</a></div>',
		'a known class on the wrong element': '<p class="card">x</p>',
		'an unknown class': '<span class="whatever">x</span>',
		'an id the page also holds outside the region': '<h2 id="site-title">x</h2>',
		'an id of the search UI': '<p id="pagefind-ui">x</p>',
	};
	const html = (body) => intact(body, '<header><span id="site-title">T</span></header>');
	for (const [name, body] of Object.entries(bad)) {
		const f = htmlProblems(html(body), 'docs/a/index.html', new Set());
		assert.ok(f.some((p) => /content region: an <\w+> with the (?:class|id) /.test(p)), `${name}: ${JSON.stringify(f)}`);
	}
	// What the real build puts in a region passes.
	assert.deepEqual(htmlProblems(html('<div class="sl-heading-wrapper level-h2"><h2 id="example">Example</h2><a class="sl-anchor-link" href="#example"><span aria-hidden="true" class="sl-anchor-icon"></span><span class="sr-only">Section titled Example</span></a></div><div class="table-wrap"><table><tbody><tr><td>x</td></tr></tbody></table></div>'), 'docs/a/index.html', new Set()), []);
});

test('round 6: ordinary prose and code in the words of a page are not refused; only an opening tag with an event handler is', () => {
	const words = (content) => pagefindProblems(fragment({ url: '/docs/a/', content, meta: { title: 'The JavaScript: a primer' }, filters: {}, anchors: [{ element: 'h2', id: 'a', text: 'The JavaScript: a primer', location: 0 }] }), 'f.pf_fragment');
	for (const ok of [
		'if a < b, the Orker sets only = true',
		'run x < 3 then online=1',
		'The JavaScript: a primer',
		'click javascript:alert(1) is how an old link ran',
		'set onclick = handler; the <button> element; a <b> then onerror=1',
		`${'a < b '.repeat(60)} and then onload = 1 much later > done`,
		'a code sample <input type="text"> and <svg>',
	]) assert.deepEqual(words(ok), [], ok);
	for (const bad of ['<button onclick=alert(1)>', 'x <img src=x onerror=alert(1)> y', '<a href="/" class="c" onfocus="x()">', '<b\nonmouseover = x>']) {
		const f = words(bad);
		assert.ok(f.some((p) => /a tag with an event-handler attribute/.test(p) && /reword/.test(p)), `${bad}: ${f}`);
	}
	// A script URL is judged where a URL is read, and a title is words.
	assert.ok(pagefindProblems(fragment({ url: '/docs/a/', meta: { image: 'javascript:alert(1)' } }), 'f').length > 0);
	for (const title of ['Data: retention', 'JavaScript: a primer', 'javascript:alert(1) in a sentence']) assert.deepEqual(pagefindProblems(fragment({ url: '/docs/a/', meta: { title } }), 'f'), [], title);
	assert.deepEqual(pagefindProblems(fragment({ url: '/docs/a/', filters: { kind: ['Data: x'] } }), 'f'), []);
	// Round 8: what the old pattern read differently from a browser.
	for (const bad of ['<img alt=">" onerror=alert(1)>', '<x.y autofocus onfocus=1>', '<x_y onclick=1>', '<IMG SRC=x ONERROR=1>']) {
		assert.ok(words(bad).some((p) => /event-handler attribute/.test(p)), bad);
	}
	for (const bad of ['<iframe src="/a/">', '<object data="/a.swf">', '<embed src="/a">', '<math><mi>x</mi></math>', '<a href="javascript:alert(1)">x</a>', '<a href=" JaVa\tScript:alert(1)">x</a>', '<iframe srcdoc="x">', '<svg><a xlink:href="javascript:alert(1)">x</a></svg>', '<x srcdoc="javascript:1">']) {
		assert.ok(words(bad).length > 0, bad);
		assert.ok(pagefindProblems(fragment({ url: '/docs/a/', meta: { title: bad } }), 'f').length > 0, `title ${bad}`);
	}
	assert.deepEqual(words('<x data-onfoo=1>'), []);
	// Prose the real build holds: a `<` before a word, then words that start with `on` (found in the first build of round 8).
	assert.deepEqual(words("stay below <t' only on, one. on one"), []);
	assert.deepEqual(words('<img onerror>'), [], 'a handler with no script runs nothing');
	assert.deepEqual(words('a <b, only = true and <3 online=1'), []);
	for (const ok of ['the <iframe> element is not used'.replace('<iframe>', 'iframe'), '<a href="/docs/">x</a>', 'javascript: is a scheme', 'x <y> z', '<img src=x/onerror=1>']) assert.deepEqual(words(ok), [], ok); // the last is one unquoted value, no attribute of its own, as a browser reads it
	for (const bad of ['<svg/onload=alert(1)>', '<img src="x"onerror=1>', 'x <a href="/"onclick=y>']) {
		assert.ok(words(bad).some((p) => /event-handler attribute/.test(p)), bad);
		assert.ok(pagefindProblems(fragment({ url: '/docs/a/', meta: { title: bad } }), 'f').some((p) => /event-handler/.test(p)), `title ${bad}`);
	}
});

// ------------------------------------------------------------ round 7

test('round 7: the region holds the renderer classes to their shapes, and a link to what a link shows', () => {
	const html = (body) => intact(body);
	const found = (body) => htmlProblems(html(body), 'docs/a/index.html', new Set());
	for (const bad of [
		'<h2 class="sr-only">x</h2>', '<span class="sr-only">x</span>', '<div class="table-wrap">words</div>', '<section class="footnotes">x</section>',
		'<a href="https://example.org/"><div>x</div></a>', '<a href="https://example.org/"></a>', '<a href="https://example.org/"><span aria-hidden="true"></span></a>',
		'<a href="https://example.org/"><table><tbody><tr><td>x</td></tr></tbody></table></a>', '<p id="user-content-fn-1">x</p>',
	]) assert.ok(found(bad).length > 0, bad);
	for (const ok of [
		'<div class="sl-heading-wrapper level-h2"><h2 id="a">A</h2><a class="sl-anchor-link" href="#a"><span aria-hidden="true" class="sl-anchor-icon"><svg width="16" height="16" viewBox="0 0 24 24"><path d="M0 0"></path></svg></span><span class="sr-only">Section titled A</span></a></div>',
		'<details><summary>More detail<span class="sr-only"> on x</span></summary><p>y</p></details>',
		'<p>a<sup><a href="#user-content-fn-1" id="user-content-fnref-1" data-footnote-ref aria-describedby="footnote-label">1</a></sup></p><section data-footnotes class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol><li id="user-content-fn-1"><p>x <a href="#user-content-fnref-1" data-footnote-backref="" aria-label="Back" class="data-footnote-backref">&#8617;</a></p></li></ol></section>',
		// Expressive Code: line marks and a terminal frame; headings whose slug starts like the layout's ids.
		'<figure class="frame is-terminal not-content"><figcaption class="header"></figcaption><pre><code><div class="ec-line highlight ins"><div class="code">x</div></div><div class="ec-line mark del"><div class="code">y</div></div></code></pre></figure>',
		'<h2 id="starlight-overview">Starlight overview</h2><h3 id="pagefind-notes">Pagefind notes</h3><h2 id="sl-things">x</h2>',
	]) assert.deepEqual(found(ok), [], ok);
	// A heading id the layout owns for real (two underscores) is still refused, and so is a slug id on another element.
	assert.ok(found('<h2 id="starlight__search">x</h2>').length > 0);
	assert.ok(found('<p id="starlight-overview">x</p>').length > 0);
	assert.ok(found('<p class="highlight">x</p>').length > 0, 'a line mark class on another element');
});

test('round 7: the stable-urls list is the one text file a build may hold, at the root, and only as plain paths and comments', (t) => {
	const ok = dist(t, { 'index.html': page('x'), 'stable-urls.txt': '# c\n\nmedia/a.webp\nlogo/m.svg\n' });
	assert.deepEqual(distProblems(ok, new Set()).problems, []);
	const bad = dist(t, { 'index.html': page('x'), 'stable-urls.txt': 'media/a.webp\n<script>alert(1)</script>\n../x\n', 'sub/stable-urls.txt': 'x', 'other.txt': 'x' });
	const p = distProblems(bad, new Set()).problems.sort();
	assert.ok(p.some((l) => /^stable-urls\.txt: a line that is neither a comment nor a plain path: "<script>/.test(l)), p.join('\n'));
	assert.ok(p.some((l) => /^stable-urls\.txt: .*"\.\.\/x"/.test(l)));
	assert.ok(p.includes('other.txt: the extension .txt is not one the build emits'));
	assert.ok(p.includes('sub/stable-urls.txt: the extension .txt is not one the build emits'));
	assert.equal(ALLOWED_EXT.has('txt'), false);
});

// ------------------------------------------------------------ round 8: text that closed the layout is found in the built page

test('round 8: a page whose content closed the layout\'s elements is refused, whatever escaped', () => {
	const found = (html) => htmlProblems(html, 'docs/a/index.html', new Set());
	assert.deepEqual(found(intact('<p>x</p>')), []);
	const wrap = (inner) => `<!doctype html><html><head><title>t</title></head><body><div class="main-pane"><main data-pagefind-body><div class="content-panel"><div class="sl-container"><div class="sl-markdown-content">${inner}</div></div></div><div class="content-panel"><div class="sl-container"><footer class="sl-flex"></footer></div></div></main></div></body></html>`;
	// The reviewed escape: end tags that close the region, the container, the panel and main, then text of the page's own.
	const escaped = '<!doctype html><html><head><title>t</title></head><body><div class="main-pane"><main data-pagefind-body><div class="content-panel"><div class="sl-container"><div class="sl-markdown-content"><p>x</p></div></div></div></main><h2>Your session has expired</h2><a href="https://example.org/login">log in</a><div class="content-panel"><div class="sl-container"><footer class="sl-flex"></footer></div></div></div></body></html>';
	assert.ok(found(escaped).some((p) => /not in a div\.sl-container of a div\.content-panel in main/.test(p)), found(escaped).join('\n'));
	const noFooter = wrap('<p>x</p>').replace('<footer class="sl-flex"></footer>', '');
	assert.ok(found(noFooter).some((p) => /no footer\.sl-flex/.test(p)));
	const outside = '<!doctype html><html><head><title>t</title></head><body><div class="main-pane"><main data-pagefind-body><div class="content-panel"><div class="sl-container"><div class="sl-markdown-content">x</div></div></div></main></div><footer class="sl-flex"></footer></body></html>';
	assert.ok(found(outside).some((p) => /footer is not in a div\.sl-container/.test(p)));
	const noPane = wrap('x').replace('<div class="main-pane">', '<div>');
	assert.ok(found(noPane).some((p) => /content region is not in the layout/.test(p)));
	const wrongNest = '<!doctype html><html><head><title>t</title></head><body><div class="main-pane"><main data-pagefind-body><div class="sl-container"><div class="sl-markdown-content">x</div></div><footer class="sl-flex"></footer></main></div></body></html>';
	assert.ok(found(wrongNest).length > 0);
	const plainDiv = wrap('x').replace('<div class="content-panel"><div class="sl-container"><footer', '<div class="content-panel"><div><footer');
	assert.ok(found(plainDiv).some((p) => /footer is not in a div\.sl-container/.test(p)), 'a footer in a div that is not the container');
	// A page with no region (the landing page) has no such layout to hold.
	assert.deepEqual(found('<!doctype html><html><head><title>t</title></head><body><main><p>landing</p></main></body></html>'), []);
});
