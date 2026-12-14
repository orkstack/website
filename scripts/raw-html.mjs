// The site's own pages (content/**) are published as written, so what they
// become is judged, not what they say. The text that will be written is
// rendered by the build's own renderer (satteri's markdownToHtml, the engine
// of Astro 7.4's default @astrojs/markdown-satteri, with the features Starlight
// turns on: GFM, smart punctuation, directives) and the RENDERED HTML is read
// by scripts/html-sanitize.mjs: DOMPurify as an allowlist (it must remove and
// change nothing) and the WHATWG URL parser for every URL. Nothing here reads
// markdown or HTML by hand: see the search-first note in html-sanitize.mjs for
// the candidates weighed. The only other parse (satteri's markdownToMdast, the same
// parser) finds which line to name when the check fails; the verdict never
// depends on it.
//
// `rawHtmlProblems` judges the text it is given and nothing else. A caller that
// rewrites a page (drops its title, rewrites links, wraps tables, replaces
// markers) must judge the text it WRITES; scripts/sync-docs.mjs does so, on the
// final text, with each generated block held out as an inert placeholder.
// Orkstack's own ported docs are not read here: they are the checkout's,
// pinned, and keep the HTML they legitimately carry; the built site is
// checked in full by scripts/check-dist-html.mjs.
import { markdownToHtml, markdownToMdast } from './satteri.mjs';
import { splitFrontMatter } from './citations.mjs';
import { directives } from './md-positions.mjs';
import { CONTENT_TAGS } from './html-sanitize.mjs';
import { judge } from './judge.mjs';
import { parseHtml, walkElements, attrsOf } from './html-rules.mjs';

/** The tags a page may use (re-exported for the tests that name them). */
export const ALLOWED_TAGS = new Set(CONTENT_TAGS);

/** The features of the build's renderer: what Astro's satteri() and Starlight enable for markdown. */
const FEATURES = { gfm: true, smartPunctuation: true, directive: true };

/** The HTML the build renders for `markdown`. */
export const renderMarkdown = (markdown) => markdownToHtml(markdown, { features: FEATURES }).html;

/**
 * The most a page the site writes (or one body it joins) may hold. The build's renderer (satteri 0.11.7 at the
 * time of writing: whichever astro -> @astrojs/markdown-satteri resolves, see scripts/satteri.mjs) is
 * superlinear on some inputs: measured in thread CPU at 65 KB, 2.3 s for repeated `:x[` and 1.6 s for `: `; an
 * older satteri (0.10.5) took 19 s and 15 s at 200 KB. The checks must judge the build's own renderer, so the size is
 * bounded instead: the largest real page is 13 KB (10 KB for an example page). A text over the cap is refused
 * before it is parsed, which keeps the worst case at a few seconds. Ported pages are not read here and have no cap.
 */
export const MAX_PAGE_BYTES = 32768;

/** The most offenders a failing page has named (each costs a bisection). */
export const MAX_NAMED = 20;
/** How many renderings of the whole page the naming of offenders may spend once the first is named. */
export const NAMING_WORK = 12;

/**
 * Whether a text ends inside a block that swallows or wraps what is written after it: an unclosed code fence,
 * comment, `<pre>` or `<script>` (the text after it becomes part of them), or an element left open (`<div>`,
 * `<details>`, `<a>`: the text after it lands inside). A paragraph appended after a blank line must be a direct child
 * of the page. A chunk of a page that other chunks follow must not do this, or it changes what they are.
 */
export function endsInOpenHtml(markdown) {
	const sentinel = 'Qzsentinelqz';
	const { root } = parseHtml(renderMarkdown(`${markdown}\n\n${sentinel}\n`));
	const text = (n) => (n.childNodes ?? []).map((c) => (c.nodeName === '#text' ? c.value : text(c))).join('');
	return !(root.childNodes ?? []).some((n) => n.nodeName === 'p' && text(n).trim() === sentinel);
}

/**
 * The placeholder comments (`<!-- site-block ... -->`) of a text that the browser's parser reads as inside another
 * element, not as direct children of the page: [their text]. Where the markdown parser sees a block of its own, the
 * HTML parser may see an unclosed `<a>` or `<div>` around it, and what the sync generates there would be swallowed.
 */
export function nestedPlaceholders(markdown) {
	const { root } = parseHtml(renderMarkdown(markdown));
	const out = [];
	const stack = (root.childNodes ?? []).flatMap((n) => (n.content ? n.content.childNodes : (n.childNodes ?? [])));
	while (stack.length > 0) {
		const n = stack.pop();
		if (n.nodeName === '#comment' && /^\s*site-block\b/.test(n.data)) out.push(n.data.trim());
		const kids = n.content ? n.content.childNodes : n.childNodes;
		if (kids) stack.push(...kids);
	}
	return out.reverse();
}

/**
 * The footnote markup the renderer writes (`data-footnote*`, `user-content-fn*`, the `footnote-label`) is written by it
 * from a `[^x]` reference. Raw HTML in the source (an mdast `html` node, block or inline) that carries it is a forgery of
 * a footnote, which the page's styles and scripts trust: refused outright, wherever it would otherwise pass the shapes.
 */
export function handWrittenFootnotes(markdown) {
	if (!/foot|user|&/i.test(markdown)) return [];
	const out = [];
	const stack = [markdownToMdast(markdown, { features: FEATURES })];
	while (stack.length > 0) {
		const n = stack.pop();
		// The raw HTML is read as a parser reads it: attribute names and values are DECODED (`user&#x2d;content-fn-b`), so the words
		// cannot be spelled around a pattern over the source.
		if (n.type === 'html' && forgesFootnote(n.value ?? '')) out.push('raw HTML that writes footnote markup by hand: write the footnote as [^name] and let the renderer make it');
		for (const c of n.children ?? []) stack.push(c);
	}
	return [...new Set(out)];
}
const FOOTNOTE_WORDS = /footnote|user-content-fn/i;
function forgesFootnote(html) {
	let found = false;
	walkElements(parseHtml(html).root, (el) => {
		for (const a of attrsOf(el)) if (FOOTNOTE_WORDS.test(a.name) || FOOTNOTE_WORDS.test(a.value)) found = true;
	});
	return found;
}

/** The first line in `from..to` (1-based) that holds the tag a finding names (`a stray </div>`, `a <td> start tag`), else `from`. */
function tagLine(what, lines, from, to) {
	const m = /^an? (?:stray <\/|<)([a-z][a-z0-9]*)/i.exec(what);
	if (!m) return from;
	const re = new RegExp(`<${/stray </.test(what) ? '/' : ''}${m[1]}[\\s/>]`, 'i');
	for (let i = from; i <= to; i++) if (re.test(lines[i - 1] ?? '')) return i;
	return from;
}

/** Problems with the HTML a markdown text renders to: [what]. */
export function renderedProblems(markdown) {
	if (memo.has(markdown)) return memo.get(markdown);
	const out = [...handWrittenFootnotes(markdown), ...judge('content', renderMarkdown(markdown))];
	memo.set(markdown, out);
	if (memo.size > 48) memo.delete(memo.keys().next().value);
	return out;
}
// The same text is judged more than once in a sync (as a chunk, as the page, as the file): its verdict is kept.
const memo = new Map();

/**
 * What is wrong with the HTML a site page's markdown renders to: [{ line, what, snippet, more }],
 * the line being the file's own (front matter counted, or `lineMap[n - 1]` where a caller says which line
 * of a file each line of `text` came from) as best it can be told: the first top-level block that fails on
 * its own, else the first line. `snippet` is the source line, `more` the other lines that read the same.
 * Empty when clean. `frontMatter: false` reads text that has none (a body about to be written).
 */
export function rawHtmlFindings(rel, text, { frontMatter = true, lineMap = null, stats = null, namingWork = NAMING_WORK } = {}) {
	let body = text;
	let offset = 0;
	if (frontMatter) {
		body = splitFrontMatter(text, rel).body;
		offset = (text.slice(0, text.length - body.length).match(/\n/g) ?? []).length;
	}
	// A line of `body` as a line of the file it is judged under.
	const fileLine = (n) => (lineMap ? (lineMap[n - 1] ?? n) : n + offset);
	if (body.length > MAX_PAGE_BYTES) return [{ line: fileLine(1), what: `the page is ${body.length} bytes, over the ${MAX_PAGE_BYTES} a site page may hold`, snippet: '', more: [] }];
	const bodyLines = body.split('\n');
	const snippet = (n) => bodyLines[n - 1]?.replace(/\s+/g, ' ').trim().slice(0, 60) ?? '';
	const tree = markdownToMdast(body, { features: FEATURES });
	// Directive syntax is refused outright: the renderer drops a directive it does not handle, and what is inside
	// one (`:::note` then HTML) is then invisible to every check that reads the rendered page. A time such as
	// "12:30" is one to this parser, so write it in a code span.
	const refused = directives(body).map((d) => ({
		line: fileLine(d.line),
		what: `directive syntax (${JSON.stringify(d.source.replace(/\s+/g, ' ').slice(0, 30))}) is not allowed in a site page: put the colon in a code span, or reword`,
		snippet: '',
		more: [],
	}));
	// A page with directives is refused on that alone: it is not rendered (and not bisected) at all.
	if (refused.length > 0) return refused;
	const whole = renderedProblems(body);
	if (whole.length === 0) return [];
	// The verdict is on the whole text. Below, only to say where: from the first block, prefixes of growing size
	// are rendered until one fails, and that step is bisected to the block that does it; the search goes on after
	// it, so each offender is named. It stops after MAX_NAMED offenders, however alike they are (a page of 2000
	// identical faults costs MAX_NAMED searches, not 2000), and says so. Offenders that read the same (the same
	// fault on the same text) are one finding, with the other lines they are on.
	const out = [];
	const blocks = tree.children;
	let from = 0;
	let count = 0;
	const named = new Set();
	const groups = new Map();
	// Work is counted in characters rendered. Once one offender is named, naming goes on only while it has
	// spent less than NAMING_WORK renderings of the whole page: past that the page is refused with what is known.
	let work = 0;
	// A prefix rendered once is not rendered again within this call (the fallback below asks for the same ones).
	const renders = new Map();
	const render = (i, j) => {
		const key = `${i}-${j}`;
		if (renders.has(key)) return renders.get(key);
		const piece = body.slice(blocks[i].position.start.offset, blocks[j].position.end.offset);
		work += piece.length;
		if (stats) stats.renders = (stats.renders ?? 0) + 1;
		const found = renderedProblems(piece);
		renders.set(key, found);
		return found;
	};
	const spent = () => count > 0 && work > namingWork * body.length;
	while (from < blocks.length && count < MAX_NAMED && !spent()) {
		// Gallop from `from` (1, 2, 4, ... blocks) until a prefix fails, then bisect inside the last step: the work
		// follows the distance to the next offender, not the size of the page.
		const last = blocks.length - 1;
		let lo = from;
		let hi = from;
		let step = 1;
		let found = false;
		while (!found && lo <= last) {
			hi = Math.min(last, lo + step - 1);
			if (render(from, hi).length > 0) found = true;
			else {
				lo = hi + 1;
				step *= 2;
			}
		}
		if (!found) break;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (render(from, mid).length > 0) hi = mid;
			else lo = mid + 1;
		}
		lo = hi;
		for (const what of render(from, lo)) {
			named.add(what);
			count++;
			// The line of the tag the finding is about, where the block holds it on a line of its own (a stray `</div>` on the third line of an HTML block).
			const n = tagLine(what, bodyLines, blocks[lo].position.start.line, blocks[lo].position.end.line);
			const key = `${what}\n${snippet(n)}`;
			const g = groups.get(key);
			if (g) g.more.push(fileLine(n));
			else {
				const entry = { line: fileLine(n), what, snippet: snippet(n), more: [] };
				groups.set(key, entry);
				out.push(entry);
			}
		}
		from = lo + 1;
	}
	if ((count >= MAX_NAMED || spent()) && from < blocks.length && render(from, blocks.length - 1).length > 0) {
		out.push({ line: fileLine(blocks[from].position.start.line), what: `and further faults from here on, not named (${blocks.length - from} more blocks follow): fix the ones above first`, snippet: '', more: [] });
	}
	// A problem that no search from the last offender shows (it needs earlier blocks, or blocks that read differently
	// together) is named at the first block where a prefix of the page shows that very problem. Each such problem counts
	// toward MAX_NAMED and the work budget like any other offender, and the rest are said to be left.
	let unnamed = 0;
	for (const what of whole) {
		if (named.has(what)) continue;
		if (count >= MAX_NAMED || spent()) {
			unnamed++;
			continue;
		}
		count++;
		let lo = 0;
		let hi = blocks.length - 1;
		if (hi < 0) {
			out.push({ line: fileLine(1), what, snippet: '', more: [] });
			continue;
		}
		if (render(0, hi).includes(what)) {
			while (lo < hi) {
				const mid = (lo + hi) >> 1;
				if (render(0, mid).includes(what)) hi = mid;
				else lo = mid + 1;
			}
		} else lo = 0;
		const n = blocks[lo].position.start.line;
		out.push({ line: fileLine(n), what, snippet: snippet(n), more: [] });
	}
	if (unnamed > 0 && !out.some((f) => f.what.startsWith('and further faults'))) {
		out.push({ line: fileLine(1), what: `and ${unnamed} more faults of other kinds, not named: fix the ones above first`, snippet: '', more: [] });
	}
	return out;
}

/** The finding as one line: "<rel>:<line>: <what>: <snippet> (the same on lines ...)". */
export function formatFinding(rel, { line, what, snippet, more }) {
	const same = more.length > 0 ? ` (the same on lines ${more.slice(0, 5).join(', ')}${more.length > 5 ? ` and ${more.length - 5} more` : ''})` : '';
	return `${rel}:${line}: ${what}${snippet ? `: ${snippet}` : ''}${same}`;
}

/** Problems with the HTML a site page's markdown renders to: ["<rel>:<line>: <what>"], one per finding (`rawHtmlFindings`). */
export function rawHtmlProblems(rel, text, options) {
	return rawHtmlFindings(rel, text, options).map((f) => formatFinding(rel, f));
}
