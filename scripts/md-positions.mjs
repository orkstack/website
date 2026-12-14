// Where things are in a markdown text: code, headings, link targets.
//
// These positions come from a real parse, never from patterns over lines or
// brackets. search-first (ecc:search-first), the candidates weighed:
//   - satteri markdownToMdast (the one scripts/satteri.mjs resolves: the parser the build renders with,
//     Astro 7.4's @astrojs/markdown-satteri), so a span it calls code is code
//     in the published page too (including where a directive shifts a code
//     span). ADOPTED: node types and offsets (UTF-16, as JS strings index).
//   - remark-parse + unist-util-visit (already used by scripts/raw-html.mjs to
//     name a line): same node shapes, but a second parser that reads
//     `:x[`]` differently from the renderer. Not used for positions.
//   - micromark's tokens (resourceDestination has an exact span): not exported
//     through unified, a third parser. Not used.
//   - parse5 (already pinned, scripts/html-rules.mjs): ADOPTED for the
//     attributes of an `html` node, whose attribute spans it reports.
// One small piece is still read by hand, and only inside one link node's own
// text: no mdast carries the span of a link's destination, so the tail of
// `[text](dest "title")` is read backwards (title, then destination). It is
// bounded by the node, linear, and checked against the node's own `url`.
import { markdownToMdast } from './satteri.mjs';
import { parseFragment } from 'parse5';
import { decodeHTMLStrict } from 'entities';

/** A span that could not be located or did not read back from the source: `line` is 1-based within the text read; the message carries none (a caller names it). */
export class PositionError extends Error {
	constructor(message, line) {
		super(`md-positions: ${message}`);
		this.name = 'PositionError';
		this.line = line;
	}
}

// Directives on (the build's renderer reads them), smart punctuation off (a heading's text is read as written).
const FEATURES = { gfm: true, directive: true };

/** Every node of a tree, in document order, without recursion (a page nested 20,000 deep is read). */
function* nodes(root) {
	const stack = [root];
	while (stack.length > 0) {
		const n = stack.pop();
		yield n;
		if (n.children) for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
	}
}

// One parse per text: every question below asks about the same tree.
let memo = { text: null, tree: null };
const parse = (text) => {
	if (memo.text !== text) memo = { text, tree: markdownToMdast(text, { features: FEATURES }) };
	return memo.tree;
};

/**
 * The directives of a text that are directives in earnest: [{ type, name, line, source }] (`source` is the text it was read from). The parser reads any
 * `:word` (a time such as 12:30 or :00) as a text directive; Starlight's own plugin
 * (@astrojs/starlight/dist/integrations/satteri.js, "directives restoration") turns every one it does not
 * claim back into its literal text, so a text directive with no label and no attributes is only text. A
 * leaf (`::name`) or container (`:::name`) directive, and a text directive with a label or attributes, is
 * restored as markup or claimed as an aside: that is what this returns.
 */
export function directives(text) {
	const out = [];
	for (const n of nodes(parse(text))) {
		if (!/Directive$/.test(n.type)) continue;
		const bare = n.type === 'textDirective' && !(n.children?.length > 0) && Object.keys(n.attributes ?? {}).length === 0;
		if (!bare) out.push({ type: n.type, name: n.name, line: n.position.start.line, source: text.slice(n.position.start.offset, n.position.end.offset) });
	}
	return out;
}

/** The html nodes that are direct children of the root: [{ start, end, value }] (a marker must be one). */
export function rootHtml(text) {
	return parse(text).children.filter((n) => n.type === 'html').map((n) => ({ start: n.position.start.offset, end: n.position.end.offset, value: n.value }));
}

/** The [start, end) offsets of every code block and code span. */
export function codeRanges(text) {
	const out = [];
	for (const n of nodes(parse(text))) if (n.type === 'code' || n.type === 'inlineCode') out.push([n.position.start.offset, n.position.end.offset]);
	return out.sort((a, b) => a[0] - b[0]);
}

/** Whether offset `at` lies in one of the sorted, non-overlapping [start, end) ranges: a binary search. */
export function inRanges(ranges, at) {
	let lo = 0;
	let hi = ranges.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const [a, b] = ranges[mid];
		if (at < a) hi = mid - 1;
		else if (at >= b) lo = mid + 1;
		else return true;
	}
	return false;
}

/** For each line (split on \n), whether it lies inside a code block. */
export function codeLines(text) {
	const marks = new Array(text.split('\n').length).fill(false);
	for (const n of nodes(parse(text))) {
		if (n.type !== 'code') continue;
		for (let l = n.position.start.line; l <= n.position.end.line; l++) marks[l - 1] = true;
	}
	return marks;
}

/** The text GitHub slugs a heading from: its text nodes, code and image alts, never its raw HTML. */
function plain(node) {
	let out = '';
	const stack = [node];
	while (stack.length > 0) {
		const n = stack.pop();
		if (n.type === 'text' || n.type === 'inlineCode') out += n.value;
		else if (n.type === 'image') out += n.alt ?? '';
		else if (n.children) for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
	}
	return out.trim();
}

/** The ATX headings outside code: { line (0-based), level, raw (the trimmed source line), text }. */
export function headings(text) {
	const lines = text.split('\n');
	const out = [];
	for (const n of nodes(parse(text))) {
		if (n.type !== 'heading') continue;
		const line = n.position.start.line - 1;
		if (!/^ {0,3}#/.test(lines[line])) continue; // a setext heading is not one this sync reshapes
		out.push({ line, level: n.depth, raw: lines[line].trim(), text: plain(n) });
	}
	return out.sort((a, b) => a.line - b.line);
}

/** Whitespace as a link destination and its title are separated by: a space, a tab or a line ending, and nothing else (a no-break space is part of a destination). */
const WS = /[ \t\r\n]/;

/**
 * The span of the destination of `[text](dest "title")` or `[ref]: dest "title"`,
 * read backwards from the end of the node's own source: [start, end) within
 * `src`, angle brackets included, or null.
 */
function destinationSpan(src, { definition }) {
	// Whitespace, and what a container puts at the start of a continuation line (`> `, `>> `, indentation), is
	// skipped backwards: a destination and its title may be on different lines of a quote or a list item.
	const trimEnd = (at) => {
		for (;;) {
			if (at > 0 && WS.test(src[at - 1])) at--;
			else {
				const nl = src.lastIndexOf('\n', at - 1);
				if (nl >= 0 && at > nl + 1 && /^[ \t>]*$/.test(src.slice(nl + 1, at))) at = nl;
				else return at;
			}
		}
	};
	let end = definition ? src.length : src.length - 1; // the closing )
	end = trimEnd(end);
	if (definition) {
		// What follows the label, if it holds no whitespace, is the destination whole, whatever it looks like (`[r]: "t"`).
		const label = /^\[(?:\\.|[^\]\\])*\]:/.exec(src);
		let from = label ? label[0].length : 0;
		while (from < end && WS.test(src[from])) from++;
		if (from < end && !WS.test(src.slice(from, end)) && src[from] !== '<') return [from, end];
	}
	// A title is the last thing, set off by whitespace, in "…", '…' or (…).
	const closer = src[end - 1];
	const opener = { '"': '"', "'": "'", ')': '(' }[closer];
	if (opener && end >= 2) {
		for (let i = end - 2; i > 0; i--) {
			if (src[i] === opener && src[i - 1] !== '\\' && WS.test(src[i - 1])) {
				end = trimEnd(i);
				break;
			}
		}
	}
	let start;
	if (definition && !WS.test(src.slice(0, end).replace(/^\[(?:\\.|[^\]\\])*\]:/, ''))) {
		// `[g]:docs/X.md`: no space after the colon; the label ends at the first unescaped `]:`.
		const m = /^\[(?:\\.|[^\]\\])*\]:/.exec(src);
		start = m ? m[0].length : 0;
	} else if (src[end - 1] === '>') {
		start = src.lastIndexOf('<', end - 1);
		// `\<x>` is an escaped `<` (a destination of its own that merely ends in `>`), and a `>` with no `<` before it
		// ends a bare destination (`x>`): both are read as bare.
		if (start < 0 || src[start - 1] === '\\') {
			start = end;
			while (start > 0 && !WS.test(src[start - 1]) && !(!definition && src[start - 1] === '(' && src[start - 2] === ']')) start--;
		}
	} else {
		// A destination holds no whitespace; an inline link's begins right after `](`.
		start = end;
		while (start > 0 && !WS.test(src[start - 1]) && !(!definition && src[start - 1] === '(' && src[start - 2] === ']')) start--;
	}
	return start < end ? [start, end] : null;
}

/**
 * Where, in a source line, the line of an html node's value begins: the index in `srcLine` at which the value line's
 * index 0 would stand, or null. The value is what the parser kept after a container's prefix (`> `, indentation) and
 * a `\r`; a tab after a container marker is expanded by the parser into the spaces it stands for, which the source
 * holds as a tab, so the line is also matched without its leading whitespace (the index may then be negative).
 */
export function placeValueLine(srcLine, vLine) {
	const v = vLine.replace(/\r$/, '');
	if (srcLine.endsWith(v)) return srcLine.length - v.length;
	const lead = v.length - v.trimStart().length;
	const bare = v.slice(lead);
	if (bare && srcLine.endsWith(bare)) return srcLine.length - bare.length - lead;
	if (bare && srcLine.includes(bare)) return srcLine.indexOf(bare) - lead;
	return null;
}

/**
 * The value span of each href/src of an `html` node's tags, by parse5's own
 * attribute locations, mapped back into `text`. A node inside a blockquote or
 * a list item has its container prefixes (`> `, indentation) stripped from
 * `node.value`, so each line of the value is mapped to its source line plus
 * the prefix that line lost. The mapped slice must equal the raw value, or
 * this throws: a wrong span rewrites bytes it never read.
 */
function htmlTargets(node, wanted, text, lineStarts) {
	const out = [];
	const value = node.value;
	const vLines = value.split('\n');
	const vStarts = [];
	let acc = 0;
	for (const l of vLines) {
		vStarts.push(acc);
		acc += l.length + 1;
	}
	// The parser expands a tab that follows a container marker (`>\t<a`) into the spaces it stands for, so a
	// value line may begin with whitespace its source line holds as a tab, or not at all. Where the line as
	// given is not the end of the source line, it is matched without that leading whitespace, and `prefix` is
	// the source offset at which the value line's index 0 would stand.
	const place = (srcLine, vLine, what) => {
		const at = placeValueLine(srcLine, vLine);
		if (at === null) throw new PositionError(`the source does not hold the ${what} of its html node`, node.position.start.line);
		return at;
	};
	const prefix = [0];
	for (let i = 1; i < vLines.length; i++) {
		const srcLineNo = node.position.start.line - 1 + i;
		const from = lineStarts[srcLineNo];
		const to = lineStarts[srcLineNo + 1] === undefined ? text.length : lineStarts[srcLineNo + 1] - 1;
		const srcLine = text.slice(from, to).replace(/\r$/, '');
		prefix.push(from + place(srcLine, vLines[i], `line ${srcLineNo + 1}`));
	}
	// The first line starts at the node's own offset, which may sit after the whitespace its value begins with.
	const at0 = node.position.start.offset;
	const lead0 = vLines[0].length - vLines[0].trimStart().length;
	let first;
	if (text.startsWith(vLines[0], at0)) first = 0;
	else if (lead0 > 0 && text.startsWith(vLines[0].slice(lead0), at0)) first = -lead0;
	else throw new PositionError('the source does not hold the first line of its html node', node.position.start.line);
	const origin = node.position.start.offset + first;
	const toSource = (o) => {
		let i = vLines.length - 1;
		while (vStarts[i] > o) i--;
		return i === 0 ? origin + o : prefix[i] + (o - vStarts[i]);
	};
	const frag = parseFragment(value, { sourceCodeLocationInfo: true });
	const stack = [...frag.childNodes];
	while (stack.length > 0) {
		const el = stack.pop();
		if (el.childNodes) stack.push(...el.childNodes);
		const attrLoc = el.sourceCodeLocation?.attrs;
		if (!attrLoc) continue;
		for (const a of el.attrs ?? []) {
			if (!wanted.includes(a.name)) continue;
			const loc = attrLoc[a.name];
			if (!loc) continue;
			const raw = value.slice(loc.startOffset, loc.endOffset);
			const eq = raw.indexOf('=');
			if (eq < 0) continue;
			let from = eq + 1;
			while (/\s/.test(raw[from] ?? '')) from++;
			let to = raw.length;
			if (raw[from] === '"' || raw[from] === "'") {
				from++;
				if (raw[to - 1] === raw[from - 1] && to - 1 >= from) to--;
			}
			const vFrom = loc.startOffset + from;
			const vTo = loc.startOffset + to;
			const span = [toSource(vFrom), toSource(vTo - 1) + 1];
			if (vTo === vFrom) span[1] = span[0];
			checkReadBack(text.slice(span[0], span[1]), value.slice(vFrom, vTo), a.name, node.position.start.line);
			out.push({ start: span[0], end: span[1], url: a.value });
		}
	}
	return out;
}

/** A link destination as the source writes it, decoded as a Markdown parser does: angle brackets, backslash escapes, and character references that end in `;` (CommonMark reads `&copy` with none as text, which the lenient decoder would not). */
const decodeDestination = (raw) =>
	decodeHTMLStrict(raw.replace(/^<([\s\S]*)>$/, '$1').replace(/\\([!-/:-@[-`{-~])/g, '$1'));

/** A destination read from the source must decode to the url the parser read, or the span is wrong and rewriting it would corrupt bytes it never meant. */
export function checkDestination(raw, url, line) {
	if (decodeDestination(raw) !== url) {
		throw new PositionError(`the destination ${JSON.stringify(raw.slice(0, 40))} does not decode to the parser's url ${JSON.stringify(String(url).slice(0, 40))}`, line);
	}
}

/** The source slice an html attribute's span names must be the value parse5 read, up to the container prefixes a continuation line lost. */
export function checkReadBack(sourceSlice, valueSlice, name, line) {
	const flat = (t) => t.replace(/\n[ \t>]*/g, '\n');
	if (flat(sourceSlice) !== flat(valueSlice)) throw new PositionError(`the span of ${name}=${JSON.stringify(valueSlice.slice(0, 40))} does not read back from the source`, line);
}

/**
 * The [start, end) of every link target a sync may rewrite, in document
 * order: the destination of an inline link or image, of a reference
 * definition, and an href or src of raw HTML. Code is never one.
 */
export function linkTargets(text) {
	const out = [];
	const lineStarts = [0];
	for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1);
	for (const n of nodes(parse(text))) {
		const { start, end } = n.position;
		if (n.type === 'link' || n.type === 'image' || n.type === 'definition') {
			// A link's own text may hold anything (images, code): only what follows its last child is read.
			const from = n.children?.length ? n.children[n.children.length - 1].position.end.offset : start.offset;
			const src = text.slice(from, end.offset);
			if (n.type !== 'definition' && !src.endsWith(')')) continue; // an autolink or a bare URL has no destination to rewrite
			const span = destinationSpan(src, { definition: n.type === 'definition' });
			if (!span) {
				// An empty destination (`[e]()`) has none to rewrite; any other the parser read must be found.
				if (!n.url) continue;
				throw new PositionError(`the destination ${JSON.stringify(String(n.url).slice(0, 40))} of a ${n.type} could not be located in its source`, start.line);
			}
			checkDestination(src.slice(span[0], span[1]), n.url, start.line);
			out.push({ start: from + span[0], end: from + span[1], url: n.url });
		} else if (n.type === 'html') {
			out.push(...htmlTargets(n, ['href', 'src'], text, lineStarts));
		}
	}
	return out.sort((a, b) => a.start - b.start);
}

/**
 * A failure of `linkTargets` as a message that names its file and line: `<rel>:<line>: <message>`. `lineOf`
 * maps a line of the text read to a line of the file it came from (the identity where it is the file itself).
 */
export function positionFailure(e, rel, lineOf = (n) => n) {
	return `${rel}:${e instanceof PositionError ? lineOf(e.line) : 1}: ${e.message}`;
}
