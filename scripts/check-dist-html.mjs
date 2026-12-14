// The built site, read as a browser reads it. What astro build emits is the
// published artifact, and what the markdown pipeline or a component turned
// text into is only seen here. Over every dist/**/*.html (parsed with jsdom,
// never executed) it refuses:
//   - any on* attribute;
//   - any URL-bearing attribute (href, src, srcset (every candidate), action,
//     formaction, xlink:href, poster, data, background, cite ...) that the
//     WHATWG URL parser (node's URL, a browser's own rules for tabs, newlines,
//     backslashes, scheme-relative and entity-decoded values) does not resolve
//     to an allowed place: a link's href may be http, https, mailto or tel;
//     everything a page fetches or embeds must stay on this site;
//   - iframe, object, embed, frame, frameset, applet, portal, base; select,
//     option, optgroup and keygen (none is in the built site: the theme picker
//     is a set of buttons); a form that is not a same-origin GET; a
//     meta[http-equiv] other than a same-origin refresh (the redirects the
//     site makes); a link whose href leaves the origin;
//   - in the content region of a page, anything DOMPurify's allowlist would
//     remove, beyond the tolerated list in scripts/html-sanitize.mjs;
//   - a <style> or style="" with an @import or a url() that is not a
//     fragment, a root-relative path or this site's own origin;
//   - an executable <script> (no type, module, or a JavaScript type) that is
//     neither src="/_astro/..." (src, href and xlink:href are each judged) nor an
//     inline script whose sha256 (of its exact text) is in
//     scripts/dist-inline-scripts.json. Non-executable types
//     (application/ld+json) are allowed; an importmap, speculationrules or any other type is refused.
// And over every file: its extension must be one the build emits (.xhtml,
// .htm and the like are refused), and a .xml file holds no stylesheet
// instruction, script or DOCTYPE.
//   node scripts/check-dist-html.mjs [dir]       default dist
//   node scripts/check-dist-html.mjs --print-hashes [dir]
//                                                prints the inline scripts' hashes
//                                                as the allow-list's JSON; writes nothing
// The allow-list is code-owned: changing it is reviewed.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parseHtml, walkElements, attrsOf, maxDepth, URL_ATTRS, oddAttrName, cssProblems, agreementProblems, startTagCounts } from './html-rules.mjs';
import { urlProblem, regionInput } from './html-sanitize.mjs';
import { judge } from './judge.mjs';
import { SITE } from '../site.config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ALLOW_FILE = path.join(here, 'dist-inline-scripts.json');

/** The site's list of stable URLs, published as a plain text file at the root of the build. */
export const STABLE_URLS = 'stable-urls.txt';
/** The extensions the build emits (read off a real build); Pagefind's own index files included. */
export const ALLOWED_EXT = new Set(['html', 'css', 'js', 'json', 'svg', 'png', 'webp', 'gif', 'mp4', 'vtt', 'woff2', 'xml', 'pagefind', 'pf_fragment', 'pf_index', 'pf_meta']);

const FORBIDDEN_ELEMENTS = new Set(['iframe', 'object', 'embed', 'frame', 'frameset', 'applet', 'portal', 'base', 'noscript', 'template', 'select', 'option', 'optgroup', 'keygen', 'set', 'animate', 'animatemotion', 'animatetransform', 'animatecolor']);
/** Script types a browser runs as JavaScript; `application/ld+json` is data; every other type is refused. */
const EXECUTABLE_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript']);
const DATA_TYPES = new Set(['application/ld+json']);

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const SITE_ORIGIN = new URL(SITE).origin;
export const MAX_DIST_DEPTH = 512;
/** Whether a URL (as a page at `base` reads it) stays on this site. */
export const sameOrigin = (v, base = new URL('/docs/x/', SITE)) => {
	try {
		return new URL(v, base).origin === SITE_ORIGIN;
	} catch {
		return false;
	}
};

/** The candidates of a srcset: every comma-separated piece's first word; a piece that is only commas is skipped. */
const srcsetUrls = (v) => v.split(',').map((c) => c.trim().split(/\s+/)[0]).filter(Boolean);

/**
 * Problems with the attributes and name of one parsed element: [what]. This is
 * the rule set the differential test holds markdown output to. `base` is the
 * URL of the page the element is on.
 */
export function elementProblems(el, base = new URL('/docs/x/', SITE)) {
	const out = [];
	const name = el.tagName.toLowerCase();
	if (FORBIDDEN_ELEMENTS.has(name)) out.push(`a <${name}> element`);
	for (const { name: an, value } of attrsOf(el)) {
		if (oddAttrName(an)) out.push(`<${name}> has the odd attribute name ${JSON.stringify(an).slice(0, 30)}`);
		if (an.startsWith('on')) out.push(`an event attribute (${an}) on <${name}>`);
		// Pagefind builds its index from these: `data-pagefind-meta` sets a result's url (a javascript: URL there is
		// followed by the search UI). Only the two the site's templates use exist; any other is refused anywhere.
		if (an.startsWith('data-pagefind-') && !(an === 'data-pagefind-ignore' || (an === 'data-pagefind-body' && name === 'main'))) out.push(`<${name}> has the search-index attribute ${an}, which only the site's own templates may set`);
		if (an.startsWith('shadowroot')) out.push(`<${name}> has a ${an} attribute`);
		if (an === 'ping') out.push(`<${name}> has a ping attribute`);
		if (URL_ATTRS.has(an)) {
			for (const u of an === 'srcset' ? srcsetUrls(value) : [value]) {
				const why = urlProblem(name, an === 'xlink:href' ? 'href' : an, u, base);
				if (why) out.push(`<${name}> ${an} ${why}`);
			}
		}
		if (an === 'style') for (const p of cssProblems(value, (u) => sameOrigin(u, base))) out.push(`<${name}> style attribute with ${p}`);
	}
	const get = (n) => attrsOf(el).find((a) => a.name === n)?.value;
	if (name === 'style') for (const p of cssProblems((el.childNodes ?? []).map((c) => c.value ?? '').join(''), (u) => sameOrigin(u, base))) out.push(`a <style> with ${p}`);
	if (name === 'form') {
		const method = (get('method') ?? 'get').toLowerCase();
		const action = get('action') ?? '';
		if (method !== 'get' || !sameOrigin(action, base)) out.push(`a <form> that is not a same-origin GET (method ${method}, action ${action.slice(0, 40)})`);
	}
	if (name === 'meta' && get('http-equiv') !== undefined) {
		const he = get('http-equiv').toLowerCase();
		const refresh = /^\d+\s*;\s*url=(\/(?![/\\])[^\s]*)$/i.test((get('content') ?? '').trim());
		if (!(he === 'refresh' && refresh)) out.push(`a <meta http-equiv=${he}> (only a same-origin refresh is the site's)`);
	}
	if (name === 'link') {
		const href = get('href');
		if (href !== undefined && !sameOrigin(href, base)) out.push(`a <link> to another origin (${href.slice(0, 50)})`);
	}
	return out;
}

/** Whether a <script> runs: its `type` (or language) says. Returns 'run', 'data' or the refused type. */
function scriptKind(el) {
	const attrs = attrsOf(el);
	const type = (attrs.find((a) => a.name === 'type')?.value ?? '').trim().toLowerCase();
	if (EXECUTABLE_TYPES.has(type)) return 'run';
	if (DATA_TYPES.has(type)) return 'data';
	return type;
}

const hasClass = (el, name) => attrsOf(el).some((a) => a.name === 'class' && a.value.split(/\s+/).includes(name));
const tagIs = (el, name, cls) => el?.tagName === name && (cls === undefined || hasClass(el, cls));

/**
 * A page with a content region (`.sl-markdown-content`) is laid out as Starlight lays it out: the region in a
 * `div.sl-container` of a `div.content-panel` in `<main>`, which sits in `div.main-pane`, and the page's footer
 * (`footer.sl-flex`) in a `div.sl-container` inside `<main>` too. Text that closed those elements (a stray end tag
 * in a doc, which the content check also refuses) lands outside the region the page is judged by; its footer then
 * lands outside them. [what]
 */
export function layoutProblems(root) {
	let region = null;
	const footers = [];
	walkElements(root, (el) => {
		if (!region && hasClass(el, 'sl-markdown-content')) region = el;
		if (el.tagName === 'footer' && hasClass(el, 'sl-flex')) footers.push(el);
	});
	if (!region) return [];
	const out = [];
	const container = region.parentNode;
	const panel = container?.parentNode;
	const main = panel?.parentNode;
	if (!tagIs(container, 'div', 'sl-container') || !tagIs(panel, 'div', 'content-panel') || !tagIs(main, 'main') || !tagIs(main.parentNode, 'div', 'main-pane')) {
		out.push('the content region is not in the layout Starlight gives it (div.sl-container in div.content-panel in main in div.main-pane): text of the page has closed an element of the layout');
	}
	if (footers.length === 0) out.push('the page has no footer.sl-flex: text of the page has closed an element of the layout');
	for (const f of footers) {
		const c = f.parentNode;
		if (!tagIs(c, 'div', 'sl-container') || !tagIs(c.parentNode, 'div', 'content-panel') || !tagIs(c.parentNode.parentNode, 'main')) out.push('the page footer is not in a div.sl-container of a div.content-panel in main: text of the page has closed an element of the layout');
	}
	return out;
}

/**
 * Problems with one built page, as ["<file>: <what>"]. `allowed` is the set of
 * inline-script hashes; `seen` (a Map) collects every executable inline
 * script's hash with its count when given.
 */
export function htmlProblems(html, file, allowed, seen) {
	const { root, errors } = parseHtml(html, { document: true });
	const out = [];
	// The route is the page's own URL; a problem names it, with the line and column of the element.
	const route = `/${file.replace(/(?:^|\/)index\.html$/, '/').replace(/\.html$/, '').replace(/^\//, '')}`.replace(/^\/\//, '/');
	const base = new URL(route, SITE);
	let at = '';
	const add = (msg) => out.push(`${file}${at}: ${msg}`);
	for (const code of errors) if (code !== 'non-conforming-doctype') add(`malformed HTML (${code})`);
	walkElements(root, (el) => {
		const loc = el.sourceCodeLocation;
		at = loc ? `:${loc.startLine}:${loc.startCol}` : '';
		for (const p of elementProblems(el, base)) add(p);
		if (el.tagName.toLowerCase() !== 'script') return;
		const kind = scriptKind(el);
		if (kind === 'data') return;
		if (kind !== 'run') {
			add(`a <script> of type ${JSON.stringify(kind).slice(0, 40)}, which is neither JavaScript the site ships nor JSON-LD`);
			return;
		}
		const attrs = attrsOf(el);
		// A script may carry src, href and xlink:href at once: each one is judged, not the first.
		const srcs = attrs.filter((a) => ['src', 'href', 'xlink:href'].includes(a.name)).map((a) => a.value);
		if (srcs.length > 0) {
			for (const src of srcs) {
				if (!/^\/_astro\/[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/.test(src) || src.split('/').includes('..')) add(`an executable script with src ${src.slice(0, 60)}, not under /_astro/`);
			}
		} else {
			const text = (el.childNodes ?? []).map((c) => c.value ?? '').join('');
			const h = sha256(text);
			seen?.set(h, (seen.get(h) ?? 0) + 1);
			if (!allowed.has(h)) add(`an inline script not in scripts/dist-inline-scripts.json (sha256 ${h}, starts: ${text.trim().slice(0, 40).replace(/\s+/g, ' ')})`);
		}
	});
	at = '';
	out.push(...layoutProblems(root).map((m) => `${file}: ${m}`));
	// The layout writes one <html> and one <body>: a second start tag of either (a document's attributes are merged from it) is not the layout's.
	const starts = startTagCounts(html, ['html', 'body'], root);
	for (const n of ['html', 'body']) if (starts[n] > 1) out.push(`${file}: a second <${n}> start tag in the file: its attributes would be merged onto the page's own`);
	// The region's own source is judged as the fragment the page's parser reads it as: its tokens and its tree must agree.
	{
		let region = null;
		walkElements(root, (el) => {
			if (!region && hasClass(el, 'sl-markdown-content')) region = el;
		});
		const loc = region?.sourceCodeLocation;
		if (region && !loc?.endTag) out.push(`${file}: content region not closed by its own end tag: it is closed implicitly, so its source cannot be read against its tree`);
		if (loc?.startTag && loc.endTag) for (const m of agreementProblems(html.slice(loc.startTag.endOffset, loc.endTag.startOffset), { unknownOpenOk: true })) out.push(`${file}: content region: ${m}`);
	}
	// jsdom (which DOMPurify runs on) is quadratic in nesting depth: a page nested deeper than any this site
	// has (the deepest real page is about 40) is refused by depth, and its content region is not read again.
	const depth = maxDepth(root);
	if (depth > MAX_DIST_DEPTH) add(`the page nests elements ${depth} deep (the most a page of this site may is ${MAX_DIST_DEPTH})`);
	else {
		// Only the region and the ids outside it go to the judge: the page itself is read here, by parse5.
		const input = regionInput(html, { root, errors });
		if (input.region !== null) for (const p of judge('region', input)) add(p);
	}
	return out;
}

/**
 * Problems with one built search-index fragment (gzip of `pagefind_dcd` and a JSON document): [what]. Its
 * `url` and every meta value that is a URL must be this site's own, and no value may be a script URL.
 */
export function pagefindProblems(buf, file) {
	let doc;
	try {
		// A bounded output: a gzip bomb is refused, not inflated (64 MiB is far over any fragment this site makes).
		const raw = gunzipSync(buf, { maxOutputLength: MAX_FRAGMENT_BYTES }).toString('utf8');
		doc = JSON.parse(raw.slice(raw.indexOf('{')));
	} catch (e) {
		return [`${file}: a search-index fragment that cannot be read (${String(e.message).slice(0, 60)})`];
	}
	const out = [];
	// Each finding names the document it is about.
	const at = typeof doc?.url === 'string' ? ` (document ${JSON.stringify(doc.url.slice(0, 60))})` : '';
	const add = (msg) => out.push(`${file}: ${msg}${at}`);
	const url = (where, v) => {
		if (typeof v !== 'string') return add(`${where} is not text`);
		const why = urlProblem('a', 'href', v);
		if (why || !/^\/(?![/\\])/.test(v)) add(`${where} ${JSON.stringify(v.slice(0, 60))} is not a root-relative path of this site${why ? ` (${why})` : ''}`);
	};
	// Pagefind shows `content` and an anchor's text as text and escapes them (today); this holds a future version, or a
	// hand-written index, to the same line without refusing prose. The words of a page may hold `<`, `>`, `javascript:` and
	// an `onclick=` of a sentence: `if a < b, it sets only = true`, `The JavaScript: a primer`. The one thing refused in
	// them is an opening tag that carries an event-handler attribute (`<button onclick=x>`): a code sample in a doc that
	// shows one trips this by design, and the fix is to reword the sample or to put it in the page as an image of code.
	// Script URLs are judged where a URL is read: `url` and the meta `url` and `image`; a title that starts with `Data:` is words.
	const words = (where, v) => {
		if (typeof v !== 'string') return add(`${where} is not text`);
		for (const f of runningMarkup(v)) add(`${where} holds ${f}; a doc that shows such a sample must reword it`);
	};
	url('url', doc.url);
	for (const [k, v] of Object.entries(doc.meta ?? {})) {
		if (k === 'url' || k === 'image') url(`meta.${k}`, v);
		// Any other meta value (a title, an alt text) is words, not a URL: `Data: retention` is a fine title.
		else if (typeof v !== 'string') add(`meta.${k} is not text`);
		else words(`meta.${k}`, v);
	}
	words('content', doc.content ?? '');
	for (const [name, vals] of Object.entries(doc.filters ?? {})) {
		for (const v of [name, ...[].concat(vals)]) if (typeof v !== 'string' || /[<>]/.test(v)) add(`filter ${JSON.stringify(name).slice(0, 30)} holds a value with markup`);
	}
	for (const a of doc.anchors ?? []) {
		if (typeof a?.id !== 'string' || !/^[A-Za-z0-9_.:-]+$/.test(a.id)) add(`an anchor id ${JSON.stringify(a?.id).slice(0, 40)} is not a plain id`);
		if (typeof a?.element !== 'string' || !/^[a-z][a-z0-9-]*$/.test(a.element)) add(`an anchor element ${JSON.stringify(a?.element).slice(0, 30)} is not a tag name`);
		words('an anchor text', a?.text ?? '');
	}
	return out;
}

/** The most a search-index fragment may inflate to. */
export const MAX_FRAGMENT_BYTES = 1 << 26;
/**
 * What in the words of a page a browser would run if it ever read them as markup, by what parse5 (the parser every
 * browser's is specified by) makes of them, never by a pattern over the text (a regular expression is read differently
 * from a parser: `<img alt=">" onerror=x>`, `<x.y autofocus onfocus=1>`, `<x_y onclick=1>`): [what]. Prose that only
 * looks like markup (`if a < b, only = true`, `<x data-onfoo=1>`, `<t' only on one`) is no element with such an attribute and passes:
 * an event handler is an `on` and letters, with a script for a value (a bare `on` or `one` is a word, and a handler with no
 * value runs nothing).
 * Refused: an event-handler attribute with a value; the elements in RUNNING_ELEMENTS (frames, objects, `meta`, `base`, `link`,
 * `style`, `form`, SVG animation ...), by their start tag as well as by the tree; a `script` with a source or with text;
 * `javascript:`, `vbscript:` or `data:` as the start of a URL attribute, `srcdoc`, or an SVG `values`, `to`, `from`, `by`.
 * Not judged: anything the page's own parser would do with the words as TEXT, which is all Pagefind makes of them.
 */
export function runningMarkup(text) {
	if (!/</.test(text)) return [];
	const out = [];
	// A start tag the tree drops (`<frame>` in a body) is still a tag: the tokens are read too.
	for (const n of new Set(startTagCounts(text, []).all)) if (RUNNING_ELEMENTS.has(n)) out.push(`an <${n}> element`);
	const { root } = parseHtml(text);
	walkElements(root, (el) => {
		const tag = el.tagName.toLowerCase();
		if (RUNNING_ELEMENTS.has(tag)) out.push(`an <${tag}> element`);
		if (tag === 'script' && (el.attrs.some((a) => a.name === 'src') || (el.childNodes ?? []).some((c) => (c.value ?? '').trim() !== ''))) out.push('a <script> with a script or a src');
		for (const a of attrsOf(el)) {
			if (/^on[a-z]+$/.test(a.name) && a.value !== '') out.push(`a tag with an event-handler attribute (${JSON.stringify(`<${tag} ${a.name}`.slice(0, 40))})`);
			else if (SVG_VALUE_ATTRS.has(a.name) && a.value.split(';').some((v) => SCRIPT_SCHEME.test(v.replace(/[\t\n\r]/g, '')))) out.push(`a script URL in the ${a.name} of an <${tag}>`);
			else if ((URL_ATTRS.has(a.name) || a.name === 'srcdoc') && SCRIPT_SCHEME.test(a.value.replace(/[\t\n\r]/g, ''))) out.push(`a script URL in the ${a.name} of an <${tag}>`);
		}
	});
	return [...new Set(out)].slice(0, 5);
}
/** The schemes that run or carry code when followed: what a URL in the words may not start with. */
const SCRIPT_SCHEME = /^[\s\0-\x20]*(?:javascript|vbscript|data):/i;
const RUNNING_ELEMENTS = new Set(['iframe', 'object', 'embed', 'math', 'meta', 'base', 'link', 'style', 'form', 'portal', 'frame', 'frameset', 'animate', 'set', 'animatemotion', 'animatetransform']);
/** The svg attributes that hold a URL or a list of them (an animation sets an href to them). */
const SVG_VALUE_ATTRS = new Set(['values', 'to', 'from', 'by']);

const XML_OK_NS = new Set(['http://www.sitemaps.org/schemas/sitemap/0.9', 'http://www.w3.org/2005/Atom', '']);

/** Problems with one .xml file (a sitemap or a feed): [what]. Read as XML, never as HTML. */
export function xmlProblems(text, file) {
	const out = [];
	let doc;
	try {
		doc = new JSDOM(text, { contentType: 'text/xml' }).window.document;
	} catch (e) {
		return [`${file}: not well-formed XML (${String(e.message).slice(0, 60)})`];
	}
	if (/<\?xml-stylesheet|<!DOCTYPE|<!ENTITY/i.test(text)) out.push(`${file}: an xml file with a stylesheet instruction or a DOCTYPE`);
	for (const el of doc.getElementsByTagName('*')) {
		if (!XML_OK_NS.has(el.namespaceURI ?? '')) out.push(`${file}: an element <${el.localName}> in the namespace ${el.namespaceURI}, which is neither a sitemap's nor a feed's`);
		for (const a of Array.from(el.attributes)) if (a.name.toLowerCase().startsWith('on')) out.push(`${file}: an event attribute (${a.name}) on <${el.localName}>`);
	}
	return out;
}

/** Every file under dir, as dir-relative paths; a link or special file is refused by scripts/check-tree.mjs, and skipped here. */
function files(dir) {
	const out = [];
	const walk = (d) => {
		for (const name of readdirSync(d).sort()) {
			const p = path.join(d, name);
			const st = lstatSync(p);
			if (st.isDirectory()) walk(p);
			else if (st.isFile()) out.push(path.relative(dir, p).split(path.sep).join('/'));
		}
	};
	walk(dir);
	return out;
}

/** All problems of a built tree, and the hash census of its inline scripts. */
export function distProblems(dir, allowed) {
	const problems = [];
	const seen = new Map();
	const list = files(dir);
	for (const rel of list) {
		const ext = /\.([^./]+)$/.exec(rel)?.[1].toLowerCase() ?? '';
		// The one text file the site publishes: its list of stable URLs (public/stable-urls.txt), plain paths and comments.
		if (rel === STABLE_URLS) {
			for (const line of readFileSync(path.join(dir, rel), 'utf8').split('\n')) {
				if (line.trim() !== '' && !line.startsWith('#') && !/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/.test(line)) problems.push(`${rel}: a line that is neither a comment nor a plain path: ${JSON.stringify(line.slice(0, 40))}`);
			}
			continue;
		}
		if (!ALLOWED_EXT.has(ext)) {
			problems.push(`${rel}: ${ext ? `the extension .${ext}` : 'a file with no extension'} is not one the build emits`);
			continue;
		}
		const abs = path.join(dir, rel);
		if (ext === 'html') problems.push(...htmlProblems(readFileSync(abs, 'utf8'), rel, allowed, seen));
		else if (ext === 'pf_fragment') problems.push(...pagefindProblems(readFileSync(abs), rel));
		else if (ext === 'xml') {
			problems.push(...xmlProblems(readFileSync(abs, 'utf8'), rel));
		}
	}
	return { problems, seen, count: list.length };
}

export function readAllowed(file = ALLOW_FILE) {
	const j = JSON.parse(readFileSync(file, 'utf8'));
	if (!Array.isArray(j.sha256) || !j.sha256.every((h) => /^[0-9a-f]{64}$/.test(h))) throw new Error(`${file}: "sha256" must be a list of 64-digit hex hashes`);
	return new Set(j.sha256);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	const print = args.includes('--print-hashes');
	const dir = args.find((a) => !a.startsWith('--')) ?? 'dist';
	try {
		if (print) {
			// Everything inline is listed, allowed or not: the person who writes the file reads it first.
			const { seen } = distProblems(dir, new Set());
			const list = [...seen.keys()].sort();
			console.log(JSON.stringify({ $comment: 'sha256 of the exact text of every executable inline script the build may emit; code-owned: a change is reviewed. Regenerate with: node scripts/check-dist-html.mjs --print-hashes', sha256: list }, null, '\t'));
			console.error(`check-dist-html: ${list.length} inline script(s) in ${dir}; nothing written`);
		} else {
			const { problems, count } = distProblems(dir, readAllowed());
			if (count === 0) throw new Error(`no file under ${dir}: a build that emitted nothing is not a clean one`);
			if (problems.length) {
				console.error(`check-dist-html: ${problems.length} problem(s)\n  ${problems.slice(0, 60).join('\n  ')}${problems.length > 60 ? `\n  ... and ${problems.length - 60} more` : ''}`);
				process.exit(1);
			}
			console.log(`check-dist-html: ${count} file(s) of ${dir} hold to the allowlist`);
		}
	} catch (e) {
		console.error(`check-dist-html: ${e.message}`);
		process.exit(2);
	}
}
