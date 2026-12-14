// scripts/md-positions.mjs: the positions of code, headings and link targets
// from the build's own parse, on ordinary text and on adversarial 200 KB inputs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeRanges, codeLines, headings, inRanges, linkTargets, directives, rootHtml, PositionError, positionFailure, checkDestination, checkReadBack, placeValueLine } from '../scripts/md-positions.mjs';
import { pinLinks } from '../site.config.mjs';
import { threadCpuSeconds } from './helpers/cpu.mjs';

const targets = (t) => linkTargets(t).map(({ start, end }) => t.slice(start, end));
const codes = (t) => codeRanges(t).map(([a, b]) => t.slice(a, b));

test('link targets: inline links and images (with a title, angle brackets, a nested image), definitions and HTML attributes', () => {
	const t = [
		'[a `x`](/a "t") ![i](<b c.png> \'t\') [p](/a_(b)) [e]() [n](/n (title))',
		'',
		'[link ![img](/inner.png) tail](/outer)',
		'',
		'[ref]: /r "T"',
		'[r2]: <r 2>',
		'',
		'<a href="/q">y</a> <img src=\'/p.png\' alt=x> <a HREF = "/u">z</a>',
	].join('\n');
	assert.deepEqual(targets(t), ['/a', '<b c.png>', '/a_(b)', '/n', '/inner.png', '/outer', '/r', '<r 2>', '/q', '/p.png', '/u']);
});

test('link targets: code, an autolink, a reference link and a footnote are never targets', () => {
	const t = '`[c](/c)` and <https://auto.example/> and [r][ref] and [^1]\n\n```md\n[d](/d)\n[ref]: /x\n```\n\n    [i](/i)\n\n[^1]: note\n';
	assert.deepEqual(targets(t), []);
});

test('code ranges: fences, indented blocks and spans; a directive that shifts a span is read as the build reads it', () => {
	const t = 'a `b` c\n\n```\nx\n```\n\n    ind\n\nRead :x[`] <i> ` here.\n';
	const c = codes(t);
	assert.ok(c.includes('`b`') && c.some((x) => x.startsWith('```')) && c.some((x) => x.includes('ind')));
	assert.ok(!c.some((x) => x.includes('<i>')), `the directive swallowed the first backtick: ${JSON.stringify(c)}`);
});

test('code lines mark a fenced block and nothing else; positions count UTF-16 units and CRLF', () => {
	assert.deepEqual(codeLines('a\n```\nb\n```\nc'), [false, true, true, true, false]);
	const t = 'é😀 [a](/a)\r\n\r\n[b](/b)\r\n';
	assert.deepEqual(targets(t), ['/a', '/b']);
});

test('headings: ATX only, outside code, plain text without markup, the raw line kept', () => {
	const t = '# One\n\n```\n# not\n```\n\n## Two **b** `c` [l](/l) <i>x</i>\n\nSetext\n======\n';
	assert.deepEqual(headings(t).map((h) => [h.line, h.level, h.raw, h.text]), [[0, 1, '# One', 'One'], [6, 2, '## Two **b** `c` [l](/l) <i>x</i>', 'Two b c l x']]);
});

test('inRanges is a binary search over sorted ranges', () => {
	const r = [[2, 4], [10, 12], [20, 30]];
	assert.deepEqual([0, 1, 2, 3, 4, 9, 10, 11, 12, 25, 30].map((i) => inRanges(r, i)), [false, false, true, true, false, false, true, true, false, true, false]);
});

// The positions come from satteri's parser, which is itself superlinear on a few shapes
// (scripts/raw-html.mjs MAX_PAGE_BYTES says which, and caps the pages that are read). Every
// other shape is 200 KB here, bounded at a second of this thread's CPU time.
const UNITS = ['`', '[', '](', '![', '[a](', '<a href="', '```\n', '<!--', ' "', '&#', '*', ']', '(', '\\', '    ', '#', '- ', '`] ', '[a]: x\n'];
for (const unit of UNITS) {
	test(`timing: 200 KB of ${JSON.stringify(unit)} is read in under a second of thread CPU`, () => {
		const text = unit.repeat(Math.ceil(200000 / unit.length));
		const secs = threadCpuSeconds(() => {
			const spans = codeRanges(text);
			linkTargets(text);
			headings(text);
			codeLines(text);
			if (spans.length) inRanges(spans, text.length >> 1);
			pinLinks(text, 'v1.2.3', { repo: 'orkstack/orkstack', skip: (at) => inRanges(spans, at) });
		});
		assert.ok(secs < 1, `${JSON.stringify(unit)}: ${secs}s`);
	});
}

test('timing: 200 KB of links on one line and of deeply nested images is read in under a second', () => {
	const many = '[a](/a "t") '.repeat(17000);
	const nested = '![x '.repeat(20000) + '](/a)'.repeat(20000);
	const secs = threadCpuSeconds(() => {
		for (const t of [many, nested]) {
			linkTargets(t);
			codeRanges(t);
		}
	});
	assert.ok(secs < 1, `${secs}s`);
});

test('raw HTML inside a blockquote or a list item maps back to the right source bytes', () => {
	assert.deepEqual(targets('> <div>\n> <a href="docs/X.md">x</a>\n> </div>'), ['docs/X.md']);
	assert.deepEqual(targets('- item\n\n  <a href="docs/Y.md">y</a>\n'), ['docs/Y.md']);
	assert.deepEqual(targets('> > <img src=\'a/b.png\'>'), ['a/b.png']);
});

test('a reference definition with no space after the colon is a target', () => {
	assert.deepEqual(targets('[g]:docs/X.md\n\n[h]: docs/Y.md "t"\n'), ['docs/X.md', 'docs/Y.md']);
});

test('an entity-encoded or escaped destination is returned decoded', () => {
	const r = linkTargets('[a](docs&#47;X.md) [b](docs\\_X.md) <a href="docs&#47;Z.md">z</a>');
	assert.deepEqual(r.map((t) => t.url), ['docs/X.md', 'docs_X.md', 'docs/Z.md']);
});

test('directives and root-level html are told apart from html in other places', () => {
	assert.deepEqual(directives('a :x[b] c\n\n:::note\nhi\n:::\n\n::leaf').map((d) => d.type).sort(), ['containerDirective', 'leafDirective', 'textDirective']);
	assert.deepEqual(directives('plain `:x[b]` and a code span'), []);
	assert.deepEqual(directives('at 12:30, fires at :00 and 02:30s'), [], 'a bare :word is restored to its text by Starlight');
	assert.equal(directives('a :x{k=v} b').length, 1, 'attributes make it a directive');
	assert.deepEqual(rootHtml('<!-- a -->\n\n> <!-- b -->\n\ntext <!-- c -->').map((h) => h.value), ['<!-- a -->']);
});

// ------------------------------------------------------------ round 5: containers, tabs and destinations that span lines

test('a tab after `>` in a quoted html block maps back to the source bytes', () => {
	assert.deepEqual(targets('>\t<div>\n>\t<a href="docs/X.md">x</a>\n'), ['docs/X.md']);
	assert.deepEqual(targets('- a\n\n\t<a href="docs/Y.md">y</a>\n'), ['docs/Y.md']);
});

test('a destination in angle brackets, or bare, with its title on the next line of a quote is found', () => {
	assert.deepEqual(targets('> [a](<docs/X.md>\n> "t")\n'), ['<docs/X.md>']);
	assert.deepEqual(targets('> [a](docs/X.md\n> "title")\n'), ['docs/X.md']);
	assert.deepEqual(targets('> > [a](docs/X.md\n> > \'title\')\n'), ['docs/X.md']);
	assert.deepEqual(targets('- [a](docs/X.md\n  "title")\n'), ['docs/X.md']);
	assert.deepEqual(targets('[a](docs/X.md\n"title")\n'), ['docs/X.md']);
});

test('a character reference without its semicolon is text, as the parser reads it, and is not a mismatch', () => {
	assert.deepEqual(targets('[a](x&copy2y) [b](?a=1&amp) [c](a&notit;b)'), ['x&copy2y', '?a=1&amp', 'a&notit;b']);
	assert.deepEqual(linkTargets('[a](docs&#47;X.md)').map((t) => t.url), ['docs/X.md']);
});

test('a failure names its file and its line, and a position error carries the line of the text it read', () => {
	const e = new PositionError('the destination "x" of a link could not be located in its source', 7);
	assert.equal(e.line, 7);
	assert.doesNotMatch(e.message, /line \d/, 'the message carries no number: the caller names the line');
	assert.equal(positionFailure(e, 'site/content/a.md'), 'site/content/a.md:7: ' + e.message);
	assert.equal((positionFailure(e, 'site/content/a.md').match(/\d+/g) ?? []).join(','), '7', 'exactly one line number');
	assert.equal(positionFailure(e, 'site/content/a.md', (n) => n + 10).slice(0, 22), 'site/content/a.md:17: ');
	assert.match(positionFailure(new Error('boom'), 'x.md'), /^x\.md:1: boom$/);
});

test('an escaped `\\<` before a destination that ends in `>` is a bare destination, not an angle-bracketed one', () => {
	assert.deepEqual(targets('[a](\\<x>)'), ['\\<x>']);
	assert.equal(linkTargets('[a](\\<x>)')[0].url, '<x>');
});

test('a span that does not decode to the parser\'s url, or does not read back from the source, is a failure with the line', () => {
	assert.doesNotThrow(() => checkDestination('<a b>', 'a b', 3));
	assert.doesNotThrow(() => checkDestination('docs&#47;X.md', 'docs/X.md', 3));
	assert.throws(() => checkDestination('<docs/X.md>\n>', 'docs/X.md', 3), (e) => e instanceof PositionError && e.line === 3 && /does not decode/.test(e.message));
	assert.throws(() => checkDestination('docs/Y.md', 'docs/X.md', 4), (e) => e.line === 4 && /does not decode/.test(e.message));
	assert.doesNotThrow(() => checkReadBack('a\n> b', 'a\nb', 'href', 1), 'a quote prefix lost on a continuation line is no mismatch');
	assert.throws(() => checkReadBack('a/b', 'a/c', 'href', 9), (e) => e instanceof PositionError && e.line === 9 && /does not read back/.test(e.message));
});

// ------------------------------------------------------------ round 6

test('a destination that ends in `>` with no `<` before it is bare, with or without a title; a no-break space is not a separator', () => {
	assert.deepEqual(targets('[a](x>)'), ['x>']);
	assert.deepEqual(targets('[a](x> "t")'), ['x>']);
	assert.deepEqual(targets('[r]: x>'), ['x>']);
	assert.deepEqual(targets('[a](x\u00a0"t")'), ['x\u00a0"t"'], 'U+00A0 is part of the destination, not a separator');
	assert.deepEqual(targets('[a](<x y>)'), ['<x y>']);
});

test('a definition whose whole destination looks like a title is that destination', () => {
	assert.deepEqual(targets('[r]: "t"'), ['"t"']);
	assert.deepEqual(targets("[r]: 't'\n"), ["'t'"]);
	assert.deepEqual(targets('text\n\n[r]: (t)\n'), ['(t)']);
	assert.deepEqual(targets('[r]: x "t"'), ['x']);
});

test('placeValueLine: the whole line, the line without a tab-expanded lead, the line inside a longer one, and no line', () => {
	assert.equal(placeValueLine('> <a href="x">', '<a href="x">'), 2, 'the value is the tail of the source line');
	assert.equal(placeValueLine('>\t<a href="x">', '  <a href="x">'), 0, 'the two spaces stand for the `>` and the tab the source holds');
	assert.equal(placeValueLine('xx<a href="x">yy', '<a href="x">'), 2, 'inside a longer line');
	assert.equal(placeValueLine('xx<a href="x">yy', '  <a href="x">'), 0, 'a lead that is also missing, inside a longer line');
	assert.equal(placeValueLine('> <a href="x">\r', '<a href="x">\r'), 2, 'a carriage return the parser kept is ignored');
	assert.equal(placeValueLine('nothing here', '<a href="x">'), null);
	// The bare line occurs earlier in the source line too: the match at its END is the one taken, not the first.
	assert.equal(placeValueLine('>\tab ab', '  ab'), 3, 'the tail, not the first `ab`');
});

test('raw HTML with CRLF line endings in a quote and a list maps back to its bytes', () => {
	assert.deepEqual(targets('> <div>\r\n> <a href="docs/X.md">x</a>\r\n> </div>\r\n'), ['docs/X.md']);
	assert.deepEqual(targets('<!--\r\n\r\n&amp;\r\n-->\r\n<a href="docs/Y.md">y</a>\r\n'), ['docs/Y.md']);
});

