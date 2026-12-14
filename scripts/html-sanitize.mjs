// Judging HTML without writing a tokenizer.
//
// search-first (ecc:search-first), the candidates weighed for "is this HTML safe
// to publish as written":
//   - DOMPurify 3.5.1 (already pinned and used by scripts/check-svg.mjs): the
//     established HTML sanitizer, maintained against mutation-XSS and parser
//     differentials, runs on jsdom. ADOPTED, as an allowlist, and used as an
//     oracle: the HTML is safe only if sanitizing changes nothing.
//   - rehype-sanitize / hast-util-sanitize: the same idea on a hast tree, but
//     they judge the tree of the unified pipeline, not what the build renders.
//     Not used: the tree they see is not the build's.
//   - sanitize-html: htmlparser2-based, a second parser that is not the
//     browser's (a differential in itself). Not used.
//   - remark/remark-directive: a markdown parser the build does not run. Not
//     used to judge: the first CRITICAL was a directive that shifted a code
//     span in the build's renderer only.
//   - satteri markdownToHtml, as resolved by scripts/satteri.mjs the way
//     Astro's @astrojs/markdown-satteri resolves it. ADOPTED for rendering the text that will be
//     written, so what is judged is the HTML the site will serve.
//   - WHATWG URL (node's `URL`): ADOPTED for every URL decision; it already
//     strips tabs and newlines, trims, turns `\` into `/` and resolves
//     scheme-relative targets exactly as a browser does.
// Nothing here tokenises HTML or markdown by hand.
import { JSDOM } from 'jsdom';
import createDOMPurify from 'dompurify';
import { serialize } from 'parse5';
import { parseHtml, maxDepth, walkElements, attrsOf, agreementProblems } from './html-rules.mjs';
import { SITE } from '../site.config.mjs';


/** The tags a content page may carry: text, lists, tables, the details disclosure, an image, GFM's footnote section and task-list checkbox. */
export const CONTENT_TAGS = [
	'a', 'abbr', 'b', 'blockquote', 'br', 'code', 'del', 'details', 'dd', 'div', 'dl', 'dt', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
	'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 's', 'small', 'span', 'strong', 'sub', 'summary', 'sup', 'ul',
	'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'section', 'input',
];
/**
 * srcset is not here: nothing a page needs, and it carries URLs a parser must split. `style` is not
 * here either: the one use the renderer makes of it (text-align on a table cell) is checked and
 * removed in `neutralise`. The footnote and task-list attributes are the renderer's own.
 */
export const CONTENT_ATTRS = [
	'href', 'src', 'alt', 'title', 'class', 'id', 'lang', 'align', 'open', 'start', 'colspan', 'rowspan', 'scope',
	'data-footnotes', 'data-footnote-ref', 'data-footnote-backref', 'aria-describedby', 'aria-label', 'type', 'disabled', 'checked',
];

/** Never allowed, even where a list above might one day grow to hold them: named so a mistake shows. */
export const FORBID = ['select', 'option', 'optgroup', 'datalist', 'keygen', 'noscript', 'template', 'svg', 'math', 'style', 'form', 'button', 'textarea', 'script', 'iframe', 'object', 'embed', 'frame', 'frameset', 'applet', 'portal', 'base', 'meta', 'link', 'set', 'animate', 'animatemotion', 'animatetransform', 'video', 'audio', 'source', 'track', 'dialog', 'marquee'];

// One jsdom window serves the parses of a process, and its documents are kept by jsdom for the life of the
// window (and, measured, after it is closed): nothing here can bound memory. A caller that judges many pages
// does it through scripts/judge.mjs, which runs this module in a worker thread that is thrown away every few
// calls. Closing and re-making the window in process (as an earlier version did) was tried and bounds nothing.
let purifiers = new Map();
let shared = null;

function purify(name) {
	if (!purifiers.has(name)) {
		purifiers.set(name, createDOMPurify(new JSDOM('').window));
	}
	return purifiers.get(name);
}

// One jsdom window serves every parse; each parse makes a document on it.
function newDocument() {
	if (!shared) {
		shared = new JSDOM('').window;
	}
	return shared.document.implementation.createHTMLDocument('');
}

const BASE_CONFIG = {
	FORBID_TAGS: FORBID,
	FORBID_ATTR: ['style', 'srcset', 'srcdoc', 'formaction', 'ping'],
	ALLOW_DATA_ATTR: false,
	ALLOW_ARIA_ATTR: false,
	KEEP_CONTENT: false,
	// Free text, not URLs: without this a label with a colon in it ("Note: ...") reads as a URL scheme and is removed.
	ADD_URI_SAFE_ATTR: ['aria-label', 'aria-describedby', 'data-language'],
	// DOMPurify's SANITIZE_DOM removes an id or name that would shadow a property of `document` or `form` (DOM
	// clobbering), which matters where its output is put in a live page. Here nothing is: the verdict only says
	// whether the HTML the build emits would be changed at all. Left on, it refuses the id of a heading called
	// "name" or "role", which the build writes and a page legitimately has. Clobbering by the built site's own
	// ids is a question for the site's scripts, which are held to a hash list by scripts/check-dist-html.mjs.
	SANITIZE_DOM: false,
	SANITIZE_NAMED_PROPS: false,
	// A leading <script> or <style> is otherwise left to the parser's <head>, which DOMPurify drops unrecorded.
	FORCE_BODY: true,
};
const CONTENT_CONFIG = { ...BASE_CONFIG, ALLOWED_TAGS: [...CONTENT_TAGS, '#text'], ALLOWED_ATTR: CONTENT_ATTRS };

/**
 * The two shapes the renderer emits that the allowlist refuses on principle, each held to its exact form
 * and then removed so the sanitizer sees the rest: `style="text-align: left|right|center"` on th/td, and a
 * task list's `<input type=checkbox [checked] disabled>`. Returns what is wrong with any other use: [what].
 */
function neutralise(doc, { dist = false } = {}) {
	const out = [];
	for (const el of doc.body.querySelectorAll('[style]')) {
		const v = el.getAttribute('style');
		let ok = (el.localName === 'th' || el.localName === 'td') && /^text-align: (?:left|right|center)$/.test(v);
		// Built pages only: Expressive Code's token colours (custom properties) and a recording's aspect ratio.
		if (dist && el.localName === 'span') ok ||= /^(?:--[0-9a-z]+:[#a-zA-Z0-9]+;?)+$/.test(v);
		if (dist && el.localName === 'video') ok ||= /^aspect-ratio: \d+ \/ \d+$/.test(v);
		if (ok) el.removeAttribute('style');
	}
	// Expressive Code's copy button holds the block's own text (which may be any markup) in data-code: inert text for the clipboard.
	if (dist) for (const el of doc.body.querySelectorAll('button[data-code]')) el.removeAttribute('data-code');
	for (const el of doc.body.querySelectorAll('input')) {
		const names = el.getAttributeNames();
		let ok = el.getAttribute('type') === 'checkbox' && el.hasAttribute('disabled') && names.every((n) => ['type', 'disabled', 'checked'].includes(n));
		// The settings page's search box.
		if (dist) ok ||= el.getAttribute('type') === 'search' && names.every((n) => ['type', 'placeholder', 'data-settings-input', 'aria-label', 'id'].includes(n));
		if (!ok) out.push('raw HTML <input> that is not a disabled task-list checkbox');
	}
	return out;
}

/** Parse as the body of a page, drop the comments (a real parser says which are), and serialise. */
function normalize(html) {
	const doc = newDocument();
	doc.body.innerHTML = html;
	const stack = [doc.body];
	while (stack.length > 0) {
		const n = stack.pop();
		for (const c of [...n.childNodes]) {
			if (c.nodeType === 8) c.remove();
			else stack.push(c.localName === 'template' ? c.content : c);
		}
	}
	return doc;
}

/** No page nests deeper than this; the serialiser of the DOM is recursive, so a deeper text is refused unread. */
export const MAX_DEPTH = 128;

const LINK_SCHEMES = new Set(['https:', 'http:', 'mailto:', 'tel:']);

/**
 * Whether a URL attribute's value is acceptable at `tag`.`attr`: null, or why
 * not. Decided by the WHATWG URL parser (node's `URL`), which is the parser a
 * browser runs: it drops tabs and newlines, trims, reads `\` as `/`, resolves
 * a scheme-relative `//host` and decodes nothing a browser would not. Where a
 * page's link may go anywhere on the web (a link's href), the scheme decides;
 * everything a browser fetches or embeds from the page must stay on this site.
 * `base` is the page's own URL, which a relative value resolves against.
 */
export function urlProblem(tag, attr, value, base = new URL('/docs/x/', SITE)) {
	let u;
	try {
		u = new URL(value, base);
	} catch {
		return 'is not a URL';
	}
	if ((tag === 'a' || tag === 'area') && attr === 'href') return LINK_SCHEMES.has(u.protocol) ? null : `has the scheme ${u.protocol}`;
	if (u.origin !== new URL(SITE).origin) return `leaves the site (${u.protocol === 'data:' || u.protocol === 'javascript:' ? u.protocol : u.href.slice(0, 60)})`;
	return null;
}

/**
 * The two checks that nothing the allowlist removed explains, for markup judged clean: [what].
 *   - `before` (the serialised, comment-free tree) must parse back to itself (`reparsed`): markup that does not is
 *     the mutation-XSS shape (the browser would read the published bytes differently from the tree judged);
 *   - where the sanitizer recorded no removal (`removed` is how many it recorded, including those a caller
 *     tolerates), its output (`after`) must equal `before`: one that changed it unrecorded is rewriting what
 *     it was asked to judge.
 * Measured on 60,000 generated inputs over every tag the allowlist names and the tags it forbids, neither is reached while
 * nothing was removed (every input that parses back differently, or comes out changed, also had a removal recorded),
 * so both are guards against a future parser or DOMPurify, held by a test that calls this with the strings.
 */
export function roundTripProblems({ before, reparsed, after, removed = 0 }) {
	const out = [];
	if (reparsed !== before) out.push('raw HTML that does not parse back to itself (the published bytes would read differently from the page judged)');
	if (removed === 0 && after !== before) out.push('raw HTML that the allowlist rewrites without removing anything');
	return out;
}

const URL_ATTRS_CONTENT = ['href', 'src'];
/**
 * The characters that change how text is ordered, hide where it stops or say something a reader cannot see, judged by
 * Unicode property with the regex engine's own tables (so a character added to Unicode is covered with the engine), not
 * by a list that must be extended each time one is found: Default_Ignorable_Code_Point (soft hyphen, fillers, variation
 * selectors, tag characters, ...), Cf (the format characters: the bidi controls, the joiners, the invisible operators),
 * Co (private use), Cn (unassigned, noncharacters), Zl and Zp (line and paragraph separators). Judged on the DECODED text
 * and attribute values, so a character reference (`&#x202E;`) is read as the character it is.
 * No exception is made: the zero-width joiner (U+200D) and the emoji presentation selector (U+FE0F) are refused too. No page
 * of the site holds either (checked over the content, the ported docs and the 493 built pages), so the cost is an emoji
 * sequence written as separate emoji or as words; plain emoji, combining marks (\p{M}) and every script's letters pass.
 * `dir` is no attribute of a page for the same reason.
 */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/v;
/** Problems with invisible or reordering characters in the text and attribute values under `root`: [what]. */
export function invisibleProblems(root) {
	const out = [];
	const bad = (v) => INVISIBLE.test(v);
	if (bad(root.textContent ?? '')) out.push('an invisible or reordering character in the text (a Unicode default-ignorable, format, private-use, unassigned, or line or paragraph separator character), which can hide what a page says or make it read in another order than it is written');
	for (const el of [root, ...root.querySelectorAll('*')]) {
		for (const a of el.attributes ?? []) if (bad(a.value) || bad(a.name)) out.push(`an invisible or reordering character in the ${JSON.stringify(a.name).slice(0, 30)} attribute of an <${el.localName}>`);
	}
	return out;
}

/**
 * The classes and ids the site's own CSS and scripts read are the layout's, not an author's: raw HTML that
 * carries `id="starlight__search"` and a `pagefind-ui__result-link` class borrows rules that stretch a link
 * over the whole page. A page therefore carries no class or id of its own. What the renderer writes (GFM's task
 * lists and footnotes) and the sync writes (the table wrapper) is accepted only in the exact shape it is written
 * in, and a code fence's `language-*` only on a `code` inside a `pre`: the same class on another element, or
 * where its parent is not what the renderer makes it, is an author's and is refused.
 */
const FOOTNOTES = 'section.footnotes[data-footnotes]';
const isList = (el) => el?.localName === 'ul' || el?.localName === 'ol';
/** The heading wrapper Starlight puts around a heading of a built page (its anchor link comes after the heading). */
const isHeadingWrapper = (el) => el?.localName === 'div' && el.classList.contains('sl-heading-wrapper') && el.classList.contains('level-h2');
/** The footnote label: the section's own first child, or in a built page the heading inside Starlight's wrapper that is the section's first child. */
const isFootnoteLabel = (el) =>
	el.localName === 'h2' && el.getAttribute('id') === 'footnote-label' && el.textContent === 'Footnotes' &&
	(el.parentElement?.matches(FOOTNOTES) || (isHeadingWrapper(el.parentElement) && el.parentElement.firstElementChild === el && el.parentElement.parentElement?.matches(FOOTNOTES) && el.parentElement.parentElement.firstElementChild === el.parentElement));
/** The footnotes section the renderer writes: the only one of the page, an `h2` label then an `ol` of items that each carry a footnote id. */
const isFootnotesSection = (el) =>
	el.localName === 'section' &&
	el.hasAttribute('data-footnotes') &&
	el.classList.contains('footnotes') &&
	el.getRootNode().querySelectorAll('section.footnotes, section[data-footnotes]').length === 1 &&
	// The label is the first child (`h2`; in a built page Starlight's heading wrapper that holds it), then the list.
	[...el.children].map((c) => c.localName).join().replace(/^div,ol$/, 'h2,ol') === 'h2,ol' &&
	(el.children[0].localName === 'h2' || (isHeadingWrapper(el.children[0]) && el.children[0].firstElementChild?.getAttribute('id') === 'footnote-label')) &&
	[...el.children[1].children].every((li) => li.localName === 'li' && /^user-content-fn-\S+$/.test(li.getAttribute('id') ?? ''));
/**
 * A footnote's back link: in its own item (`li#user-content-fn-X`), going to a reference of the page that is one (`a#user-content-fnref-X`
 * or `-X-2`, with `data-footnote-ref`), so the class is not a way to dress any link.
 */
function isFootnoteBackref(el) {
	if (el.localName !== 'a' || !el.hasAttribute('data-footnote-backref') || !el.closest(FOOTNOTES)) return false;
	const href = el.getAttribute('href') ?? '';
	if (!href.startsWith('#user-content-fnref-')) return false;
	const id = href.slice(1);
	const li = el.closest('li');
	const label = (li?.getAttribute('id') ?? '').replace(/^user-content-fn-/, '');
	const own = `user-content-fnref-${label}`;
	if (label === '' || !(id === own || (id.startsWith(`${own}-`) && /^\d+$/.test(id.slice(own.length + 1))))) return false;
	return [...el.getRootNode().querySelectorAll('a[data-footnote-ref]')].some((a) => a.getAttribute('id') === id);
}
const SHAPES = {
	'contains-task-list': (el) => isList(el) && [...el.children].some((c) => c.localName === 'li' && c.classList.contains('task-list-item')),
	'task-list-item': (el) => el.localName === 'li' && isList(el.parentElement) && el.parentElement.classList.contains('contains-task-list'),
	footnotes: isFootnotesSection,
	'sr-only': isFootnoteLabel,
	'data-footnote-backref': isFootnoteBackref,
	// The sync wraps each table in one, and nothing else is in it.
	'table-wrap': (el) => el.localName === 'div' && el.children.length === 1 && el.children[0].localName === 'table' && [...el.childNodes].every((n) => n.nodeType === 1 || (n.nodeType === 3 && n.textContent.trim() === '')),
};
// What follows the prefix is the author's footnote label, decoded as the renderer emits it (`[^it's]` gives `it's`): any run of
// non-space characters. The control is the shape the id is tied to (the element, its parent, the footnotes section), not the character class.
const FN_ID = /^user-content-fn(ref)?-\S+$/;
/** Whether the id of `el` is one the renderer writes, on the element it writes it on. */
function contentIdOk(el) {
	const id = el.getAttribute('id');
	if (id === 'footnote-label') return isFootnoteLabel(el);
	const m = FN_ID.exec(id);
	if (!m) return false;
	// A footnote's own item, or a reference to it: `<li id="user-content-fn-N">` in the footnotes list, `<a id="user-content-fnref-N" data-footnote-ref>` in a `sup`.
	if (m[1]) return el.localName === 'a' && el.hasAttribute('data-footnote-ref') && (el.getAttribute('href') ?? '').startsWith('#user-content-fn-') && el.parentElement?.localName === 'sup';
	return el.localName === 'li' && el.parentElement?.localName === 'ol' && el.parentElement.parentElement === el.closest(FOOTNOTES);
}
// The info string of a fence, decoded (```it's, ```c"x, ```a<b): the control is that it is on a `code` in a `pre`, not what the author typed.
const LANGUAGE = /^language-\S+$/;
const classProblem = (el, token, shapes, tags) => {
	const tag = el.localName;
	if (shapes[token]) return shapes[token](el) ? null : `an <${tag}> with the class ${JSON.stringify(token).slice(0, 40)} where the renderer does not write it, and the site's styles may read it`;
	if (tags[token]?.includes(tag)) return null;
	if (tag === 'code' && el.parentElement?.localName === 'pre' && LANGUAGE.test(token)) return null;
	return `an <${tag}> with the class ${JSON.stringify(token).slice(0, 40)}, which the site's styles may read: a page carries no class of its own (it may come from raw HTML, or from markdown that renders to one)`;
};
/** Problems with the class and id of one element: [what]. `shapes` are the classes held to an exact shape, `tags` the rest (class -> elements). */
function styleHooks(el, { shapes, tags = {}, idOk }) {
	const out = [];
	for (const token of (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)) {
		const why = classProblem(el, token, shapes, tags);
		if (why) out.push(why);
	}
	if (el.hasAttribute('id') && !idOk(el)) out.push(`an <${el.localName}> with the id ${JSON.stringify(el.getAttribute('id')).slice(0, 40)}, which the site's styles and scripts may read: only a footnote and its reference carry an id, each in the place the renderer writes it`);
	return out;
}

/** The phrasing content a link may hold: nothing that lays out a block, so a link stays the words or the image it is. */
const LINK_CONTENT = new Set(['abbr', 'b', 'br', 'code', 'del', 'em', 'i', 'img', 'ins', 'kbd', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'input']);
/** Problems with one link (`a[href]`): [what]. A link that wraps a block (a table, a heading, a generated grid) links all of it, and one that holds no text and no image is a click target with nothing to see. */
function linkProblems(el, extra = new Set()) {
	const out = [];
	for (const d of el.querySelectorAll('*')) {
		if (!LINK_CONTENT.has(d.localName) && !extra.has(d.localName)) {
			out.push(`an <a> that wraps a <${d.localName}>: a link holds only text, an image and inline markup, so that it links no more than it shows`);
			break;
		}
	}
	if (el.hasAttribute('href') && el.textContent.trim() === '' && !el.querySelector('img')) out.push('an <a> with no text and no image: a link must show what it links');
	return out;
}

const describe = (r) => {
	if (r.element) {
		const name = r.element.nodeName.toLowerCase();
		const hint = r.element.attributes?.length === 0 && !FORBID.includes(name) ? `: to show a name in angle brackets, put it in a code span (\`<${name.slice(0, 30)}>\`)` : '';
		return `raw HTML <${name}> is not an allowed tag${hint}`;
	}
	if (r.attribute) {
		const name = r.attribute.name.toLowerCase();
		const from = (r.from?.nodeName ?? '').toLowerCase();
		if (name.startsWith('on')) return `raw HTML <${from}> with the event handler attribute ${name}`;
		return `raw HTML <${from}> with the attribute ${JSON.stringify(name).slice(0, 40)}, which a page may not carry`;
	}
	return 'raw HTML the allowlist removed';
};
const IGNORED_REMOVALS = new Set(['BODY', '#text', 'REMOVE']);

/**
 * Problems with the HTML of a page as it will be served: [what]. The HTML is
 * safe when DOMPurify's allowlist removes nothing and changes nothing, and
 * every URL it holds passes the WHATWG URL decision above. An empty render is clean.
 */
export function contentHtmlProblems(html) {
	if (html.trim() === '') return [];
	const out = [];
	const parsed = parseHtml(html);
	const depth = maxDepth(parsed.root);
	if (depth > MAX_DEPTH) return [`raw HTML nested ${depth} elements deep (a page may nest ${MAX_DEPTH})`];
	// The tokens and the tree must agree: what the fragment parser drops, implies or reconstructs acts on the page.
	out.push(...agreementProblems(html));
	const doc = normalize(html);
	out.push(...neutralise(doc));
	out.push(...invisibleProblems(doc.body));
	const A = doc.body.innerHTML;
	if (A.trim() === '') return out;
	const p = purify('content');
	const B = p.sanitize(A, CONTENT_CONFIG);
	for (const r of p.removed) if (!r.element || !IGNORED_REMOVALS.has(r.element.nodeName)) out.push(describe(r));
	// Nothing recorded, so the two comparisons below must hold: see `roundTripProblems`.
	if (out.length === 0) {
		const again = newDocument();
		again.body.innerHTML = A;
		out.push(...roundTripProblems({ before: A, reparsed: again.body.innerHTML, after: B, removed: p.removed.length }));
	}
	for (const el of doc.body.querySelectorAll('*')) {
		const tag = el.localName;
		out.push(...styleHooks(el, { shapes: SHAPES, idOk: contentIdOk }));
		if (tag === 'a') out.push(...linkProblems(el));
		// Attributes only the renderer's footnote links carry, and inline text that nests no further than the renderer nests it.
		if (el.hasAttribute('aria-label') && tag === 'a' && el.hasAttribute('data-footnote-backref') && !/^Back to reference \S+$/.test(el.getAttribute('aria-label'))) out.push(`a footnote back link whose label is ${JSON.stringify(el.getAttribute('aria-label')).slice(0, 40)}, not the renderer's "Back to reference N"`);
		if (el.hasAttribute('aria-label') && !(tag === 'a' && el.hasAttribute('data-footnote-backref'))) out.push(`an <${tag}> with the attribute "aria-label", which only a footnote's back link carries`);
		if (el.hasAttribute('aria-describedby') && !(tag === 'a' && el.hasAttribute('data-footnote-ref'))) out.push(`an <${tag}> with the attribute "aria-describedby", which only a footnote reference carries`);
		if ((tag === 'small' || tag === 'sub' || tag === 'sup') && el.parentElement?.closest('small, sub, sup')) out.push(`a <${tag}> inside a <small>, <sub> or <sup>: they may not nest`);
		for (const attr of URL_ATTRS_CONTENT) {
			if (!el.hasAttribute(attr)) continue;
			const why = urlProblem(tag, attr, el.getAttribute(attr));
			if (why) out.push(`raw HTML <${tag}> ${attr} ${why}`);
		}
	}
	// A parser complaint is named only when nothing more specific is.
	if (out.length === 0) for (const code of parsed.errors) out.push(`malformed HTML (${code})`);
	return [...new Set(out)];
}

// ---------------------------------------------------------------- the built page's content region

/**
 * What Starlight and the ported docs add to the allowlist for the content region of a built page. These
 * are part of the DOMPurify config itself, so an element on this list is kept and its CHILDREN and its
 * attributes are judged by the same allowlist (a hidden `<dialog>` in a `<figure>`, a `data-pagefind-meta`
 * on a `<span>` in a `<header>` are findings). Each entry names the shape that needs it.
 */
export const DIST_EXTRA_TAGS = [
	'figure', 'figcaption', // Expressive Code frames and a recording's caption
	'video', 'source', 'track', // a recording of this site (every URL of it is held to this site by the global rules)
	'header', // the settings page's rows
	'label', // the settings page's search box
	'button', // Expressive Code's copy button
	'svg', 'path', // the heading anchor icon
];
export const DIST_EXTRA_ATTRS = [
	// `dir="auto"` on the code of a highlighted block is the code renderer's own; any other value is refused in regionProblems.
	'dir',
	'aria-hidden', 'aria-label', 'role', 'hidden', 'tabindex', 'viewbox', 'd', 'fill', 'xmlns', 'focusable', 'placeholder',
	'width', 'height', 'data-pagefind-ignore', 'data-setting', 'data-settings-filter', 'data-settings-count', 'data-settings-input', 'data-copied', 'data-language', 'aria-live', 'srcset', 'sizes', 'loading', 'decoding', 'controls', 'poster', 'preload', 'playsinline', 'muted', 'loop', 'autoplay', 'kind', 'srclang', 'label', 'default', 'type',
];
/**
 * The classes the content region of the built site carries, each with the elements that carry it: read off the
 * real build (Starlight's heading anchors and Expressive Code's frames, the sync's table wrapper, the settings page,
 * the gallery and theme figures), merged with the renderer's own. A class outside this list, or on another element,
 * is one the layout's or the search UI's styles may read (`.pagefind-ui__result-link`, `.sl-menu`).
 */
export const DIST_CLASS_TAGS = {
	// Expressive Code's line marks (on a line of a code block) and its terminal frame.
	highlight: ['div'], mark: ['div'], ins: ['div'], del: ['div'], 'is-terminal': ['figure'],
	card: ['div'], 'ia-card': ['div'], ia: ['div'], gen: ['a', 'span'], 'gen-note': ['div'], gens: ['ul'],
	code: ['div'], 'ec-line': ['div'], indent: ['span'], copy: ['div'], 'expressive-code': ['div'], frame: ['figure'], 'has-title': ['figure'],
	header: ['figcaption'], title: ['span'], tag: ['span'],
	'level-h1': ['div'], 'level-h2': ['div'], 'level-h3': ['div'], 'level-h4': ['div'], 'level-h5': ['div'], 'level-h6': ['div'],
	'not-content': ['div', 'figure', 'ul'],
	search: ['span'], setting: ['div'], 'settings-filter': ['div'],
	'sl-anchor-icon': ['span'], 'sl-anchor-link': ['a'], 'sl-heading-wrapper': ['div'],
	'theme-clip': ['figure'], 'theme-diagram': ['figure'], 'theme-figure': ['figure'], 'theme-pair': ['div'], 'theme-shot': ['figure'],
};
/** The renderer's shapes in a built page, and the one more: Starlight's hidden text of a heading's anchor link, and of the settings page's `summary`. */
const DIST_SHAPES = {
	...SHAPES,
	'sr-only': (el) => SHAPES['sr-only'](el) || (el.localName === 'span' && ((el.parentElement?.localName === 'a' && el.parentElement.classList.contains('sl-anchor-link')) || (el.parentElement?.localName === 'summary' && el.parentElement.parentElement?.localName === 'details'))),
};
/** A heading's id the layout's names would also match (a heading called "Starlight overview" has the slug `starlight-overview`), none of which has two underscores or a trailing hyphen. */
const HEADING_SLUG = /^(?:starlight|pagefind|sl)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** What a link of a built page holds besides phrasing content: the heading anchor's icon. */
const DIST_LINK_TAGS = new Set(['svg', 'path']);
/** An id the built page's layout owns: Starlight's, the search UI's. Any other id that the page also holds outside its content region is refused too. */
const LAYOUT_ID = /^(?:starlight|pagefind|sl-|__)/i;

const DIST_CONFIG = {
	...BASE_CONFIG,
	// The shapes above are no longer forbidden here; everything else in FORBID still is.
	FORBID_TAGS: FORBID.filter((t) => !DIST_EXTRA_TAGS.includes(t)),
	FORBID_ATTR: ['srcdoc', 'formaction', 'ping'],
	ALLOWED_TAGS: [...CONTENT_TAGS, ...DIST_EXTRA_TAGS, '#text'],
	ALLOWED_ATTR: [...CONTENT_ATTRS, ...DIST_EXTRA_ATTRS],
};
/** Judged elsewhere (the script allowlist and hashes, the link rule): their removal here is no finding. */
const DIST_JUDGED_ELSEWHERE = new Set(['script', 'link', '#comment', ...IGNORED_REMOVALS.keys()].map((n) => n.toLowerCase()));

/**
 * What a built page gives the region check: its content region (`.sl-markdown-content`) serialised, and the ids the
 * rest of the page holds (the layout's, which the region may not reuse). Read with parse5 alone (linear, flat in
 * memory), so that only the region, and not the whole page, is ever given to jsdom: jsdom keeps about a megabyte of
 * every document it parses for as long as the process lives, window closed or not (measured on node 26 and jsdom 31).
 * `region` is null for a page with none (the landing page, an error page): code the site owns, nothing to judge.
 */
export function regionInput(html, parsed = parseHtml(html, { document: true })) {
	let region = null;
	walkElements(parsed.root, (el) => {
		if (!region && attrsOf(el).some((a) => a.name === 'class' && a.value.split(/\s+/).includes('sl-markdown-content'))) region = el;
	});
	if (!region) return { region: null, outsideIds: [] };
	const inRegion = new Set();
	walkElements(region, (e) => inRegion.add(e));
	const outsideIds = new Set();
	walkElements(parsed.root, (e) => {
		if (inRegion.has(e)) return;
		for (const a of attrsOf(e)) if (a.name === 'id') outsideIds.add(a.value);
	});
	return { region: serialize(region), outsideIds: [...outsideIds] };
}

/**
 * The content region of a built page, read through the allowlist: [what]. An
 * attribute-free element that is not on the forbidden list (a doc's `<run-id>`, `<owner>`, `<time>`) is
 * inert and is unwrapped first, so its children are still judged. `input` is a page's HTML or what `regionInput` made of it.
 */
export function regionProblems(input) {
	const { region, outsideIds: outside } = typeof input === 'string' ? regionInput(input) : input ?? {};
	// Anything but a page's HTML or what `regionInput` returns is a caller's mistake, never a page with nothing to judge.
	if (region !== null && typeof region !== 'string') throw new TypeError('regionProblems: expected a page or a regionInput');
	if (region === null) return [];
	if (!Array.isArray(outside)) throw new TypeError('regionProblems: the ids outside the region are not a list');
	const outsideIds = new Set(outside);
	const container = newDocument().createElement('div');
	container.innerHTML = region;
	const forbidden = new Set(FORBID);
	for (const el of [...container.querySelectorAll('*')]) {
		if (el.attributes.length === 0 && !forbidden.has(el.localName) && !DIST_EXTRA_TAGS.includes(el.localName) && !CONTENT_TAGS.includes(el.localName)) el.replaceWith(...el.childNodes);
	}
	const out = neutralise({ body: container }, { dist: true });
	out.push(...invisibleProblems(container).map((m) => `content region: ${m}`));
	const idOk = (el) => {
		const id = el.getAttribute('id');
		if (outsideIds.has(id)) return false;
		if (/^h[1-6]$/.test(el.localName) && HEADING_SLUG.test(id)) return true;
		if (FN_ID.test(id) || id === 'footnote-label') return contentIdOk(el);
		return !LAYOUT_ID.test(id);
	};
	for (const el of container.querySelectorAll('*')) {
		if (el.hasAttribute('dir') && !(el.localName === 'code' && el.getAttribute('dir') === 'auto')) out.push(`content region: an <${el.localName}> with dir=${JSON.stringify(el.getAttribute('dir')).slice(0, 20)}: only the code renderer's dir="auto" on a <code> is allowed, since a direction can reorder what a reader sees`);
		out.push(...styleHooks(el, { shapes: DIST_SHAPES, tags: DIST_CLASS_TAGS, idOk }).map((m) => `content region: ${m}`));
		if (el.localName === 'a') out.push(...linkProblems(el, DIST_LINK_TAGS).map((m) => `content region: ${m}`));
	}
	const p = purify('dist');
	const before = container.innerHTML;
	const after = p.sanitize(before, DIST_CONFIG);
	for (const r of p.removed) {
		if (r.element) {
			const name = r.element.nodeName.toLowerCase();
			if (!DIST_JUDGED_ELSEWHERE.has(name)) out.push(`content region: <${name}> is not an allowed tag`);
		} else if (r.attribute) {
			const name = r.attribute.name.toLowerCase();
			out.push(`content region: <${(r.from?.nodeName ?? '').toLowerCase()}> has the attribute ${JSON.stringify(name).slice(0, 40)}, which a page may not carry`);
		}
	}
	// Nothing recorded: the page's own bytes must read back as themselves and the sanitizer must have left them alone.
	if (out.length === 0) {
		const again = newDocument().createElement('div');
		again.innerHTML = before;
		out.push(...roundTripProblems({ before, reparsed: again.innerHTML, after, removed: p.removed.length }).map((m) => `content region: ${m}`));
	}
	return [...new Set(out)];
}
