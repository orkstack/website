// scripts/check-svg.mjs: an SVG the site ships must be plain drawing. Each
// refusal is planted and seen to bite; a clean drawing passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { threadCpuSeconds } from './helpers/cpu.mjs';
import { mkdirSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { svgProblems, svgFilesUnder } from '../scripts/check-svg.mjs';

const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const wrap = (inner, attrs = '') => `<svg ${NS} viewBox="0 0 10 10" ${attrs}>${inner}</svg>`;

const clean = wrap('<title>t</title><defs><linearGradient id="g"><stop offset="0" stop-color="#000"/></linearGradient></defs><rect width="5" height="5" fill="url(#g)"/><use href="#g"/><text font-family="Inter, sans-serif">hi</text>');

test('a plain drawing passes', () => {
	assert.deepEqual(svgProblems(clean), []);
});

// Each refusal is asserted by its own words, so a refusal that fires for the wrong
// reason (or an unrelated one) does not pass for the right one.
const refused = {
	'a script element': [wrap('<script>alert(1)</script>'), /a script element/],
	// Built case-varied, never lower-cased: the check reads local names as the browser folds them.
	'a SCRIPT element in any case': [wrap('<ScRiPt>1</ScRiPt>'), /a script element/],
	'an event attribute': [wrap('<rect onload="x()" width="1" height="1"/>'), /an event attribute \(onload\)/],
	'an event attribute in any case': [wrap('<rect OnClick="x()" width="1" height="1"/>'), /an event attribute \(OnClick\)/],
	'a foreignObject': [wrap('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>'), /a foreignobject element/],
	'an iframe': [wrap('<iframe xmlns="http://www.w3.org/1999/xhtml" src="x"/>'), /an iframe element/],
	'an embed': [wrap('<embed xmlns="http://www.w3.org/1999/xhtml" src="x"/>'), /an embed element/],
	'an object': [wrap('<object xmlns="http://www.w3.org/1999/xhtml" data="x"/>'), /an object element/],
	'an external href': [wrap('<image href="https://example.com/a.png" width="1" height="1"/>'), /a href that leaves the document/],
	'an external xlink:href': [wrap('<use xlink:href="//example.com/a.svg#x"/>'), /a xlink:href that leaves the document/],
	'a javascript: href': [wrap('<a href="javascript:alert(1)"><rect width="1" height="1"/></a>'), /a href that leaves the document|holds a script or data URL/],
	'an entity-encoded javascript: href': [wrap('<a href="&#106;avascript:alert(1)"><rect width="1" height="1"/></a>'), /holds a script or data URL/],
	'a whitespace-padded javascript: href': [wrap('<a href=" \n java\tscript:alert(1)"><rect width="1" height="1"/></a>'), /holds a script or data URL/],
	'a data: href': [wrap('<image xlink:href="data:image/svg+xml;base64,PHN2Zy8+" width="1" height="1"/>'), /holds a script or data URL/],
	'an animate on href': [wrap('<a href="#x"><animate attributeName="href" values="javascript:alert(1)"/></a>'), /an animation of href/],
	'a set on xlink:href': [wrap('<a href="#x"><set attributeName="xlink:href" to="javascript:alert(1)"/></a>'), /an animation of xlink:href/],
	'a style @import': [wrap('<style>@import url(https://example.com/a.css);</style>'), /an @import rule/],
	'a style @namespace': [wrap('<style>@namespace svg url(http://www.w3.org/2000/svg);</style>'), /an @namespace rule/],
	'a style @charset': [wrap('<style>@charset "utf-8";</style>'), /an @charset rule/],
	'a style @font-face': [wrap('<style>@font-face{font-family:x;src:url(data:font/woff2;base64,AA)}</style>'), /an @font-face rule/],
	'a style url() to another host': [wrap('<style>rect{fill:url(https://example.com/a)}</style>'), /a url\(https:\/\/example\.com\/a\) that leaves the document/],
	'a style attribute url() to another host': [wrap('<rect style="fill:url(//example.com/a)" width="1" height="1"/>'), /a url\(\/\/example\.com\/a\) that leaves the document/],
	'a style expression()': [wrap('<rect style="width:expression(alert(1))" width="1" height="1"/>'), /a style expression\(\)/],
	'a CSS escape in a style element': [wrap('<style>rect{fill:u\\72l(https://example.com/a)}</style>'), /a backslash \(a CSS escape\)/],
	'a CSS escape in a style attribute': [wrap('<rect style="fill:\\75rl(https://e.example/a)" width="1" height="1"/>'), /a backslash \(a CSS escape\)/],
	'image-set() in a style': [wrap('<style>rect{fill:image-set("a.png" 1x)}</style>'), /an image-set\(\) function/],
	'src() in a style attribute': [wrap('<rect style="fill:src(&quot;a.png&quot;)" width="1" height="1"/>'), /a src\(\) function/],
	'element() in a style': [wrap('<style>rect{background:element(#x)}</style>'), /an element\(\) function/],
	'a presentation attribute url() to another origin': [wrap('<rect fill="url(https://example.com/a#g)" width="1" height="1"/>'), /\[fill\]: a url\(https:\/\/example\.com\/a#g\) that leaves the document/],
	'a filter url() with no fragment': [wrap('<rect filter="url(a.svg)" width="1" height="1"/>'), /\[filter\]: a url\(a\.svg\) that leaves the document/],
	'a mask url() quoted to another origin': [wrap('<rect mask="url(\'//example.com/m.svg#m\')" width="1" height="1"/>'), /\[mask\]: a url\(\/\/example\.com\/m\.svg#m\) that leaves the document/],
	'a cursor url()': [wrap('<rect cursor="url(//example.com/c.cur), auto" width="1" height="1"/>'), /\[cursor\]: a url\(\/\/example\.com\/c\.cur\)/],
	'a marker-end url()': [wrap('<path marker-end="url(data:image/svg+xml,x)" d="M0 0"/>'), /\[marker-end\]: a url\(data:image\/svg\+xml,x\)/],
	'a processing instruction before the root': [`<?xml-stylesheet href="https://example.com/a.css" type="text/css"?>${clean}`, /a processing instruction \(xml-stylesheet\)/],
	'a processing instruction inside the drawing': [wrap('<g><?php echo 1 ?></g>'), /a processing instruction \(php\)/],
	'a processing instruction after the root': [`${clean}<?xml-stylesheet href="x"?>`, /a processing instruction \(xml-stylesheet\)/],
	'a DOCTYPE': [`<!DOCTYPE svg [<!ENTITY x "y">]>${clean}`, /a DOCTYPE or ENTITY declaration/],
	'an ENTITY declaration': [`<!ENTITY x "y">${clean}`, /a DOCTYPE or ENTITY declaration/],
	'a root that is not svg': ['<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>', /the root is not an svg element/],
	'malformed XML': ['<svg xmlns="http://www.w3.org/2000/svg"><rect></svg>', /not well-formed XML/],
	'an empty file': ['', /empty file/],
};
for (const [name, [text, re]] of Object.entries(refused)) {
	test(`refuses ${name}`, () => {
		const found = svgProblems(text);
		assert.ok(found.some((p) => re.test(p)), `${name}: wanted ${re}, got ${JSON.stringify(found)}`);
	});
}

test('text held in CDATA is text: the sanitizer comparison sees it, and a script in CDATA is still a script element', () => {
	assert.deepEqual(svgProblems(wrap('<text><![CDATA[plain words]]></text>')), []);
	assert.ok(svgProblems(wrap('<script><![CDATA[alert(1)]]></script>')).some((p) => /a script element/.test(p)));
});

test('the XML declaration is the one processing instruction allowed', () => {
	assert.deepEqual(svgProblems(`<?xml version="1.0" encoding="UTF-8"?>\n${clean}`), []);
});

test('an @media rule, and a url(#fragment) anywhere, are fine', () => {
	assert.deepEqual(svgProblems(wrap('<style>@media (prefers-color-scheme: dark){rect{fill:url(#g)}}</style><rect fill="url(#g)" filter="url( &quot;#g&quot; )" width="1" height="1"/>')), []);
});

test('a url(#fragment) paint and a #fragment href are fine', () => {
	assert.deepEqual(svgProblems(wrap('<style>rect{fill:url(#g)}</style><rect style="stroke:url(#g)" width="1" height="1"/><a href="#top"><rect width="1" height="1"/></a>')), []);
});

test('the walk finds every svg, and refuses a symlink and a file that is not regular', () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'svg-walk-'));
	mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
	writeFileSync(path.join(dir, 'one.svg'), clean);
	writeFileSync(path.join(dir, 'a', 'b', 'two.SVG'), clean);
	writeFileSync(path.join(dir, 'a', 'note.txt'), 'x');
	assert.deepEqual(svgFilesUnder(dir).map((f) => path.relative(dir, f)).sort(), ['a/b/two.SVG', 'one.svg']);
	symlinkSync(path.join(dir, 'one.svg'), path.join(dir, 'link.svg'));
	assert.throws(() => svgFilesUnder(dir), /symlink|not a regular/i);
});

test('the command exits 1 naming the file and the problem, 0 for a clean tree, 2 for a missing directory or an empty scan', () => {
	const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-svg.mjs');
	const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
	const good = mkdtempSync(path.join(tmpdir(), 'svg-good-'));
	writeFileSync(path.join(good, 'ok.svg'), clean);
	assert.equal(run(good).status, 0);
	const bad = mkdtempSync(path.join(tmpdir(), 'svg-bad-'));
	writeFileSync(path.join(bad, 'evil.svg'), wrap('<script>1</script>'));
	const r = run(bad);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /evil\.svg/);
	assert.equal(run(path.join(good, 'nope')).status, 2);
	// An empty scan passes nothing: a build that lost its SVGs is not a clean one.
	assert.equal(run(mkdtempSync(path.join(tmpdir(), 'svg-empty-'))).status, 2);
});

test('the SVGs the site ships and takes from the checkout all pass', () => {
	const roots = [path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public'), path.join(process.env.ORKSTACK_DIR, 'docs', 'images'), path.join(process.env.ORKSTACK_DIR, 'ui', 'static')];
	for (const root of roots) {
		const files = svgFilesUnder(root);
		assert.ok(files.length > 0, `no SVG under ${root}`);
		for (const f of files) assert.deepEqual(svgProblems(readFileSync(f, 'utf8')), [], f);
	}
});

test('timing: 200 KB of repeated `url(` is read in under a second of thread CPU', () => {
	for (const unit of ['url(', 'url( ', 'a{b:url(x}']) {
		const text = wrap(`<style>${unit.repeat(Math.ceil(200000 / unit.length))}</style>`);
		const secs = threadCpuSeconds(() => svgProblems(text));
		assert.ok(secs < 1, `${JSON.stringify(unit)}: ${secs}s`);
	}
});
