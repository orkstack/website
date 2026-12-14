// An SVG the site ships must be plain drawing: no script, no event handler, no
// foreign content, no reference to another origin, no embedded document, and
// nothing a sanitizer would take out. Run over a directory (the built dist/):
//
//   node scripts/check-svg.mjs dist
//
// Two layers, because neither alone is enough:
//   1. a closed refusal list over the parsed XML (never a regex over the text,
//      so entity-encoded and whitespace-padded forms are caught as the browser
//      would read them);
//   2. the file must equal what DOMPurify (SVG profile, pinned) keeps of it,
//      compared as a tree with comments and processing instructions set aside.
// It never rewrites a file. An empty scan is a failure: a build that lost its
// SVGs is not a clean one. Favicons and diagrams copied from the pinned
// orkstack checkout go through the same check; the pin is trusted for what it
// says, not for what it ships.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import createDOMPurify from 'dompurify';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Elements that carry no drawing. Compared by lower-cased local name, so a
// foreign namespace cannot hide one.
const FORBIDDEN_ELEMENTS = new Set(['script', 'foreignobject', 'iframe', 'embed', 'object', 'applet', 'frame', 'frameset', 'meta', 'link', 'base', 'audio', 'video', 'canvas', 'handler', 'listener']);

// A value a browser would run or fetch: scheme after the characters a URL
// parser drops (controls, spaces) and case folded.
const stripUrl = (v) => v.replace(/[\u0000- \u007f-\u009f]/g, '').toLowerCase();
const DANGEROUS_SCHEME = /^(javascript|vbscript|data|livescript|mocha):/;

/** A reference that stays inside the document: `#fragment` only. */
const isLocalRef = (v) => /^#[^\s]*$/.test(v.trim());

const an = (word) => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;

/**
 * Every `url(...)` in a value (a style, or any attribute: fill, filter, mask,
 * clip-path, marker-*, cursor ...) that is not `url(#fragment)`.
 */
function urlProblems(value, where) {
	const out = [];
	const lower = value.toLowerCase();
	// Linear: each url( is read to the next `)`, never by a backtracking pattern.
	for (let from = 0; ; ) {
		const i = lower.indexOf('url(', from);
		if (i < 0) break;
		const close = value.indexOf(')', i + 4);
		if (close < 0) {
			out.push(`${where}: an unreadable url()`);
			break;
		}
		const target = value.slice(i + 4, close).trim().replace(/^(['"])(.*)\1$/s, '$2').trim();
		if (!isLocalRef(target)) out.push(`${where}: a url(${target.slice(0, 60)}) that leaves the document`);
		from = close + 1;
	}
	return out;
}

/** What a style (an element's text or an attribute) may not hold. */
function cssProblems(css, where) {
	const out = [];
	// A CSS escape can spell any of what is refused below (u\72l(, \40import).
	if (css.includes('\\')) out.push(`${where}: a backslash (a CSS escape) in style text`);
	for (const m of css.matchAll(/@([a-z-]*)/gi)) {
		if (m[1].toLowerCase() !== 'media') out.push(`${where}: an @${m[1].toLowerCase()} rule`);
	}
	if (/expression\s*\(/i.test(css)) out.push(`${where}: a style expression()`);
	if (/behavior\s*:|-moz-binding/i.test(css)) out.push(`${where}: a style behavior or binding`);
	for (const m of css.matchAll(/\b(?:-webkit-)?(image-set|src|element|cross-fade|paint)\s*\(/gi)) out.push(`${where}: ${an(`${m[1].toLowerCase()}() function`)}`);
	out.push(...urlProblems(css, where));
	return out;
}

/** Problems with one SVG text; [] when it is plain drawing. */
export function svgProblems(text) {
	if (typeof text !== 'string' || text.trim() === '') return ['empty file'];
	if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) return ['a DOCTYPE or ENTITY declaration'];

	let doc;
	try {
		doc = new JSDOM(text, { contentType: 'image/svg+xml' }).window.document;
	} catch (e) {
		return [`not well-formed XML: ${String(e.message).split('\n')[0]}`];
	}
	const root = doc.documentElement;
	if (!root || root.namespaceURI !== SVG_NS || root.localName !== 'svg') return ['the root is not an svg element in the SVG namespace'];

	const problems = [];
	// A processing instruction is a way to load a stylesheet or run a parser's
	// extension: none is allowed anywhere (the XML declaration is no node).
	const pis = (node, trail) => {
		for (const c of node.childNodes) {
			if (c.nodeType === 7) problems.push(`${trail || '/'}: a processing instruction (${c.target})`);
			else if (c.nodeType === 1) pis(c, `${trail}/${c.localName.toLowerCase()}`);
		}
	};
	pis(doc, '');
	const walk = (el, trail) => {
		const name = el.localName.toLowerCase();
		const here = `${trail}/${name}`;
		if (FORBIDDEN_ELEMENTS.has(name)) problems.push(`${here}: ${an(`${name} element`)}`);
		if (el.namespaceURI !== SVG_NS) problems.push(`${here}: an element outside the SVG namespace (${el.namespaceURI})`);
		if (name === 'style') problems.push(...cssProblems(el.textContent ?? '', `${here}`));
		if (name === 'animate' || name === 'set' || name === 'animatetransform' || name === 'animatemotion') {
			const target = (el.getAttribute('attributeName') ?? '').toLowerCase();
			if (/href/.test(target) || /^on/.test(target)) problems.push(`${here}: an animation of ${target}`);
		}
		for (const attr of Array.from(el.attributes)) {
			const aname = attr.name.toLowerCase();
			const local = attr.localName.toLowerCase();
			const value = attr.value;
			if (aname.startsWith('on') || local.startsWith('on')) problems.push(`${here}: an event attribute (${attr.name})`);
			if (local === 'href' && !isLocalRef(value)) problems.push(`${here}: a ${attr.name} that leaves the document (${value.slice(0, 40)})`);
			if (DANGEROUS_SCHEME.test(stripUrl(value))) problems.push(`${here}: ${attr.name} holds a script or data URL`);
			if (aname === 'style') problems.push(...cssProblems(value, `${here}[style]`));
			else problems.push(...urlProblems(value, `${here}[${attr.name}]`));
			if (['src', 'action', 'formaction', 'poster', 'data', 'srcset'].includes(local) && value.trim() !== '') problems.push(`${here}: a ${attr.name} attribute`);
		}
		for (const child of el.children) walk(child, here);
	};
	walk(root, '');
	if (problems.length > 0) return problems;

	// Layer 2: nothing a sanitizer would remove.
	const purify = createDOMPurify(new JSDOM('').window);
	const clean = purify.sanitize(text, {
		USE_PROFILES: { svg: true, svgFilters: true },
		// DOMPurify drops <use> wholesale because it can pull in another document;
		// layer 1 already refuses every href that is not a #fragment.
		ADD_TAGS: ['use'],
		// `role` is accessibility markup the drawings carry (role="img"); the profile drops it.
		ADD_ATTR: ['role'],
		PARSER_MEDIA_TYPE: 'image/svg+xml',
	});
	const want = canonical(text);
	const got = canonical(clean);
	if (want !== got) {
		const a = new Set(want.split('\n'));
		const b = new Set(got.split('\n'));
		const removed = [...a].filter((l) => !b.has(l)).slice(0, 3);
		return [`not what the sanitizer keeps; removed: ${removed.join(' | ') || '(structure)'}`];
	}
	return [];
}

/** One line per element and attribute, in document order; comments set aside, CDATA counted as text (processing instructions were already refused). */
function canonical(text) {
	let doc;
	try {
		doc = new JSDOM(text, { contentType: 'image/svg+xml' }).window.document;
	} catch {
		return '(unparsable)';
	}
	const lines = [];
	const walk = (el, trail) => {
		const here = `${trail}/${el.localName}`;
		const attrs = Array.from(el.attributes)
			.map((a) => `${a.name}=${a.value}`)
			.sort()
			.join(' ');
		lines.push(`${here} ${attrs}`);
		let text = '';
		for (const n of el.childNodes) if (n.nodeType === 3 || n.nodeType === 4) text += n.nodeValue;
		const t = text.replace(/\s+/g, ' ').trim();
		if (t) lines.push(`${here}#text ${t}`);
		for (const c of el.children) walk(c, here);
	};
	if (doc.documentElement) walk(doc.documentElement, '');
	return lines.join('\n');
}

/** Every .svg under dir (any case), refusing a symlink or anything not a plain file or directory. */
export function svgFilesUnder(dir) {
	const out = [];
	const walk = (d) => {
		for (const name of readdirSync(d).sort()) {
			const p = path.join(d, name);
			const st = lstatSync(p);
			if (st.isSymbolicLink()) throw new Error(`${p} is a symlink`);
			if (st.isDirectory()) walk(p);
			else if (st.isFile()) {
				if (/\.svg$/i.test(name)) out.push(p);
			} else throw new Error(`${p} is not a regular file`);
		}
	};
	walk(dir);
	return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const dirs = process.argv.slice(2);
	if (dirs.length === 0) {
		console.error('usage: node scripts/check-svg.mjs <dir>...');
		process.exit(2);
	}
	let files = [];
	try {
		for (const d of dirs) files = files.concat(svgFilesUnder(d));
	} catch (e) {
		console.error(`check-svg: ${e.message}`);
		process.exit(2);
	}
	if (files.length === 0) {
		console.error(`check-svg: no SVG found under ${dirs.join(', ')}`);
		process.exit(2);
	}
	let bad = 0;
	for (const f of files) {
		const problems = svgProblems(readFileSync(f, 'utf8'));
		for (const p of problems) {
			bad++;
			console.error(`${f}: ${p}`);
		}
	}
	if (bad > 0) {
		console.error(`check-svg: ${bad} problem(s) in ${files.length} file(s)`);
		process.exit(1);
	}
	console.log(`check-svg: ${files.length} SVG file(s) clean`);
}
