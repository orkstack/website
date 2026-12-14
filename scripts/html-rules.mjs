// The parse5 layer under the dist check (scripts/check-dist-html.mjs) and the
// page-content check (scripts/html-sanitize.mjs): parsing with scripting
// enabled (so <noscript> holds raw text, as in a browser that runs scripts),
// a non-recursive walk of the real tree (template contents and noscript text
// included), the parser's own errors, nesting depth, and the CSS url() rules.
// URLs are NOT decided here: scripts/html-sanitize.mjs `urlProblem` asks the
// WHATWG URL parser. search-first note: parse5 is the parser jsdom and
// DOMPurify already sit on; no HTML is tokenised by hand. Every scan is linear.
import { parse, parseFragment, Tokenizer, TokenizerMode, html as parse5Html } from 'parse5';

/** Parse errors that are no sign of a hidden construct (the tree builder's own complaints about tidy-up). */
const BENIGN_PARSE_ERRORS = new Set([
	'end-tag-without-matching-open-element',
	'non-void-html-element-start-tag-with-trailing-solidus',
	'unknown-named-character-reference',
	'missing-doctype',
	'control-character-in-input-stream',
	'noncharacter-in-input-stream',
	'surrogate-in-input-stream',
]);

/** Parse `html` as a fragment (or a document), returning the tree and the problems the parser itself reported. */
export function parseHtml(html, { document = false } = {}) {
	const errors = [];
	const options = { scriptingEnabled: true, sourceCodeLocationInfo: true, onParseError: (e) => !BENIGN_PARSE_ERRORS.has(e.code) && errors.push(e.code) };
	const root = document ? parse(html, options) : parseFragment(html, options);
	return { root, errors: [...new Set(errors)] };
}

/**
 * Every element of a tree in document order, with a callback for text found
 * where a browser would also parse it: <template> contents, and the text of a
 * <noscript> (raw text under scripting, parsed again here as a fragment).
 */
export function walkElements(node, visit) {
	// An explicit stack: a page nested 20,000 deep must be read, not overflow the call stack.
	const childrenOf = (n) => (n.content ? n.content.childNodes : n.childNodes) ?? [];
	const stack = [...childrenOf(node)].reverse();
	while (stack.length > 0) {
		const k = stack.pop();
		if (!k.tagName) continue;
		visit(k);
		const next = [];
		if (k.tagName === 'noscript') {
			const text = (k.childNodes ?? []).map((c) => c.value ?? '').join('');
			if (text) next.push(...childrenOf(parseHtml(text).root));
		}
		next.push(...childrenOf(k));
		for (let i = next.length - 1; i >= 0; i--) stack.push(next[i]);
	}
}

/** The deepest nesting of elements in a tree, counted without recursion. */
export function maxDepth(node) {
	const childrenOf = (n) => (n.content ? n.content.childNodes : n.childNodes) ?? [];
	let deepest = 0;
	const stack = [[node, 0]];
	while (stack.length > 0) {
		const [n, d] = stack.pop();
		if (d > deepest) deepest = d;
		for (const k of childrenOf(n)) if (k.tagName) stack.push([k, d + 1]);
	}
	return deepest;
}

/** The attributes of a parse5 element as [{name, value}], names lower-cased (parse5 does so for HTML, keeps `xlink:href`). */
export const attrsOf = (el) => (el.attrs ?? []).map((a) => ({ name: (a.prefix ? `${a.prefix}:${a.name}` : a.name).toLowerCase(), value: a.value }));

/** The attributes whose value is a URL (or a list of them). */
export const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'srcset', 'data', 'background', 'cite', 'longdesc', 'manifest', 'codebase']);

/** Attribute names no author writes: a quote, `<` or `=` inside a name is a parser trick. */
export const oddAttrName = (n) => /["'<=]/.test(n);

/**
 * Problems with the CSS of a <style> or style attribute: [what]. `localUrl(u)`
 * says whether a url() target stays on the site. Linear: url( is found with
 * indexOf and read to the next `)`.
 */
export function cssProblems(css, localUrl) {
	const out = [];
	const s = css;
	const lower = s.toLowerCase();
	if (s.includes('\\')) out.push('a backslash (a CSS escape)');
	if (lower.includes('@import')) out.push('an @import');
	if (/expression\s*\(|behavior\s*:|-moz-binding/.test(lower)) out.push('a style expression, behavior or binding');
	for (const fn of ['image-set(', '-webkit-image-set(', 'src(', 'cross-fade(', '-webkit-cross-fade(', 'paint(', 'element(']) {
		if (lower.includes(fn)) out.push(`${fn.replace(/^-webkit-/, '')} in a style`);
	}
	let from = 0;
	for (;;) {
		const i = lower.indexOf('url(', from);
		if (i < 0) break;
		const close = lower.indexOf(')', i + 4);
		if (close < 0) {
			out.push('an unreadable url()');
			break;
		}
		const inner = s.slice(i + 4, close).trim().replace(/^(['"])(.*)\1$/s, '$2').trim();
		if (!localUrl(inner)) out.push(`a url(${inner.slice(0, 50)}) to another origin`);
		from = close + 1;
	}
	return [...new Set(out)];
}

/** The elements whose content the tokenizer reads as text, not markup, until their own end tag. */
const TEXT_ELEMENTS = new Map([
	['script', TokenizerMode.SCRIPT_DATA], ['style', TokenizerMode.RAWTEXT], ['xmp', TokenizerMode.RAWTEXT], ['iframe', TokenizerMode.RAWTEXT],
	['noembed', TokenizerMode.RAWTEXT], ['noframes', TokenizerMode.RAWTEXT], ['noscript', TokenizerMode.RAWTEXT],
	['textarea', TokenizerMode.RCDATA], ['title', TokenizerMode.RCDATA], ['plaintext', TokenizerMode.PLAINTEXT],
]);

/** The elements that have no end tag: a start tag alone is the whole element. */
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const HTML_NS = 'http://www.w3.org/1999/xhtml';

/** What the page puts a block of content in: a `div`. The fragment is parsed in that context, so a table part with no table around it (`<td>`, `<tr>`, `<caption>`, `<col>`) is dropped here as the page drops it. */
const CONTEXT = parseFragment('<div></div>').childNodes[0];

/** The elements the layout of a page holds, which a stray end tag of the same name would close (the content sits inside them). */
const LAYOUT_NAMES = new Set(['div', 'main', 'section', 'article', 'header', 'footer', 'aside', 'nav', 'body', 'html']);

/** The mode a start tag switches the tokenizer to: only an element of the HTML namespace holds text (an SVG `title` or `style` holds markup). */
const textModeOf = (el) => (el && el.namespaceURI === HTML_NS ? TEXT_ELEMENTS.get(el.tagName) : undefined);

/** The text around a token, to say where it is: a single line, 40 characters. */
const near = (html, at, len) => JSON.stringify(html.slice(Math.max(0, at - 12), at + len + 12).replace(/\s+/g, ' ')).slice(0, 44);

/**
 * Where the tokens of `html` and the tree parse5 builds from it disagree: [what]. A text is judged as a fragment, but
 * the page reads it inside a whole document, so whatever the fragment parser drops, implies or reconstructs still acts
 * on the page: a stray `<body style=...>` or `<html ...>` copies its attributes onto the page's own, a stray end tag
 * closes a container of the layout, and an unclosed `<s><mark><sup>` at the end of a text is reconstructed outside it.
 * One invariant holds all of that: the token stream and the tree agree.
 *   - every start tag creates, at its own offset, an element of that name (so a dropped, ignored or renamed start tag
 *     is refused: `<body>`, `<html>`, `<head>`, `<frameset>`, `<image>`, a `<td>` with no table). The fragment is parsed
 *     in a `div`, as the page holds it. A tag the parser foster-parents out of a table (`<table><div>`) is still
 *     created at its own offset, so it is not a finding: it lands before the table, in the content;
 *   - every end tag closes an element of the tree at that offset (`</p>` and `</br>`, which the parser reads as an
 *     empty paragraph and a `<br>`, are the only exceptions);
 *   - every element that is not void has an explicit end tag (a self-closing tag counts for foreign content only), so
 *     an `<li>` or a `<p>` closed by what follows is refused as well.
 * Elements whose content is text (script, style, textarea, title ...) are tokenised as the tree builder switches the
 * tokenizer into them: only when the tree's element at that offset is in the HTML namespace (inside an `<svg>`, a
 * `title` or `style` holds markup, which the tree reads and the tokenizer must too), and whether or not the tag is
 * written self-closing (an HTML parser ignores the slash).
 *
 * search-first (reuse.md): weighed DOMPurify (already the allowlist here: it sanitises a fragment in a body and cannot
 * know what the page around it does with a token it drops), sanitize-html and rehype-sanitize (htmlparser2 and a
 * fragment parse of their own: the same blind spot, and not the parser a browser runs), and parse5 itself, whose
 * exported Tokenizer and located tree are the one parser a browser agrees with. None offers "the tokens and the tree
 * agree", so this is a few lines of glue on parse5's own pieces, and nothing is tokenised by hand.
 * The elements the renderer and the corpus need implied are listed in IMPLIED_END (none: the markdown renderer writes every
 * end tag, and the 89 real pages and the 493 built pages hold with an empty list). One documented exception, for a built
 * page's region only (`unknownOpenOk`): an attribute-free element no HTML parser knows, which the ported CLI reference has
 * as prose (`<hex>`, `<id>`, `<owner>`): the parser does not reconstruct it and the region's own end tag closes it.
 */
export function agreementProblems(html, { unknownOpenOk = false } = {}) {
	const byStart = new Map();
	const closedAt = new Set();
	const stack = [parseFragment(CONTEXT, html, { sourceCodeLocationInfo: true, scriptingEnabled: true })];
	while (stack.length > 0) {
		const n = stack.pop();
		const loc = n.sourceCodeLocation;
		if (n.tagName && loc?.startTag) byStart.set(loc.startTag.startOffset, n);
		if (loc?.endTag) closedAt.add(loc.endTag.startOffset);
		for (const c of n.childNodes ?? []) stack.push(c);
		if (n.content) stack.push(n.content);
	}
	const out = [];
	const tokens = new Map();
	const tz = new Tokenizer({ sourceCodeLocationInfo: true }, {
		onStartTag(t) {
			const at = t.location.startOffset;
			tokens.set(at, t);
			const el = byStart.get(at);
			const name = t.tagName.toLowerCase();
			if (!el) {
				out.push(DROPPED.has(name)
					? `a <${t.tagName}> start tag the parser ignores or changes: the page's own parser acts on it (a <body> or <html> tag copies its attributes onto the page itself) (near ${near(html, at, t.location.endOffset - at)})`
					: `a <${t.tagName}> start tag the parser ignores here, where no such element can be (a table cell or row outside a table, for instance): remove it or put it where it belongs (near ${near(html, at, t.location.endOffset - at)})`);
			} else if (el.tagName.toLowerCase() !== name) {
				out.push(`a <${t.tagName}> start tag, which the parser reads as <${el.tagName.toLowerCase()}>: write <${el.tagName.toLowerCase()}> (near ${near(html, at, t.location.endOffset - at)})`);
			}
			const mode = textModeOf(el);
			if (mode !== undefined) {
				tz.state = mode;
				tz.lastStartTagName = t.tagName;
			}
		},
		onEndTag(t) {
			const name = t.tagName;
			if (!closedAt.has(t.location.startOffset) && name !== 'p' && name !== 'br') {
				const ctx = near(html, t.location.startOffset, name.length + 3);
				out.push(LAYOUT_NAMES.has(name)
					? `a stray </${name}> (near ${ctx}): it closes no element of this text, so in the built page it would close an element of the layout and let what follows escape the checks: remove it, or write the start tag it closes`
					: `a stray </${name}> (near ${ctx}): it closes no open element of this text, and the parser does not undo a misnested tag: close the inner element first (<b><i>x</i></b>), or remove it`);
			}
		},
		onComment() {}, onDoctype() {}, onCharacter() {}, onNullCharacter() {}, onWhitespaceCharacter() {}, onEof() {}, onParseError() {},
	});
	tz.write(html, true);
	const textEnd = html.trimEnd().length;
	for (const [at, el] of byStart) {
		const name = el.tagName.toLowerCase();
		const loc = el.sourceCodeLocation;
		if (loc.endTag || IMPLIED_END.has(name)) continue;
		const foreign = el.namespaceURI !== HTML_NS;
		if (!foreign && VOID_ELEMENTS.has(name)) continue;
		if (foreign && tokens.get(at)?.selfClosing) continue;
		// A region that is bounded by its own end tag (a built page's) may hold an attribute-free element no HTML parser knows
		// (`<hex>` in the CLI reference's prose): the parser does not reconstruct it and the region's end tag closes it.
		if (unknownOpenOk && !foreign && (el.attrs ?? []).length === 0 && !KNOWN_TAGS.has(name)) continue;
		const where = near(html, at, 4);
		out.push(loc.endOffset < textEnd
			? `a <${name}> that is never closed (near ${where}): the parser ends it at the tag that follows, which is not what the author wrote: write the explicit </${name}>`
			: `a <${name}> that is never closed (near ${where}): the page's own parser would carry it past the end of this text: write the explicit </${name}>`);
	}
	return [...new Set(out)];
}
/** Start tags the fragment parser drops that act on the page itself: its attributes are merged onto the page's own, or it changes what the page is. */
const DROPPED = new Set(['body', 'html', 'head', 'frameset', 'frame']);
const KNOWN_TAGS = new Set(Object.values(parse5Html.TAG_NAMES));
/** Elements whose end tag may be left out, by what the real corpus needs: none. */
const IMPLIED_END = new Set();

/**
 * How many start tags of each of `names` the token stream of `html` holds (a document's own, as the tokenizer sees them), and every start tag's name in
 * `.all`. The tokenizer is switched into text by the tree builder's own text elements: `root` is the located tree of `html`
 * (parsed here when it is not given), and only an HTML-namespace element there holds text (an SVG `title` holds markup).
 */
export function startTagCounts(html, names, root = parse(html, { sourceCodeLocationInfo: true, scriptingEnabled: true })) {
	const textAt = new Map();
	const stack = [root];
	while (stack.length > 0) {
		const n = stack.pop();
		const loc = n.sourceCodeLocation;
		if (n.tagName && loc?.startTag) {
			const mode = textModeOf(n);
			if (mode !== undefined) textAt.set(loc.startTag.startOffset, mode);
		}
		for (const c of n.childNodes ?? []) stack.push(c);
		if (n.content) stack.push(n.content);
	}
	const counts = Object.fromEntries(names.map((n) => [n, 0]));
	const seen = [];
	const tz = new Tokenizer({ sourceCodeLocationInfo: true }, {
		onStartTag(t) {
			if (t.tagName in counts) counts[t.tagName]++;
			seen.push(t.tagName);
			const mode = textAt.get(t.location.startOffset);
			if (mode !== undefined) {
				tz.state = mode;
				tz.lastStartTagName = t.tagName;
			}
		},
		onEndTag() {}, onComment() {}, onDoctype() {}, onCharacter() {}, onNullCharacter() {}, onWhitespaceCharacter() {}, onEof() {}, onParseError() {},
	});
	tz.write(html, true);
	counts.all = seen;
	return counts;
}
