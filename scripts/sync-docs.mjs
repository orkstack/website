// Builds the docs collection: the pages written for the site (content/)
// and the generated references ported from the repository as they are.
//
// docs.manifest.json says which page comes from which file (or which
// headings of it), and this script writes src/content/docs/docs/ from it on
// every build. That directory is generated and ignored by git. A page
// written for the site summarises repository docs for a reader; the
// repository's docs stay the full reference, and each site page cites the
// ones it summarises. Along the way it:
//
//   - gives each page the title and description the manifest states, and an
//     edit link to the file it came from;
//   - rewrites every link between repository files: a link to a ported file
//     becomes that page's route, its #anchor following the heading to
//     whichever page holds it; a link to anything else in the repository
//     becomes its GitHub URL; a link to a file that does not exist fails;
//   - replaces a <!-- site-media: NAME --> marker (invisible on GitHub) with
//     NAME's light and dark screenshots, and a <!-- site-diagram: NAME -->
//     marker with docs/images/NAME-{light,dark}.svg (scripts/readme-diagrams.mjs);
//   - writes one page per example Orkflow: what it shows and needs, how to run
//     it, and its YAML read from the file;
//   - writes every configuration setting as an entry, from docs/DEPLOY.md's
//     table (scripts/settings.mjs), and the docs home's cards from the
//     manifest's groups, so neither can go stale;
//   - fails when a page written for the site cites no repository doc, or
//     cites a file or heading that does not exist (its See also links them on
//     GitHub), and when a doc under docs/ is cited by no page, so a new doc
//     cannot be forgotten;
//   - writes src/styles/generated/nojs-theme.css and a copy, tokens.css, from ui/src/tokens.css.
//
// starlight-links-validator then fails the build on any link that still does
// not resolve.
import { writeFileSync, mkdirSync, rmSync, existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import GithubSlugger from 'github-slugger';
import YAML from 'yaml';
import { BASE_PATH, REPO, LINK_BRANCHES, SITE_BRANCH, PIN, repoUrl, pinLinks, resolveSource, editUrl, isHidden, withoutHidden, highestReleased, assertSinceReachable } from '../site.config.mjs';
import { readTokens, darkMediaCss, codeTheme } from './tokens.mjs';
import { siteRoot, orkstackRoot as repoRoot, readUnder } from './roots.mjs';
import { findNonRegular } from './check-tree.mjs';
import { rawHtmlFindings, rawHtmlProblems, formatFinding, endsInOpenHtml, nestedPlaceholders } from './raw-html.mjs';
import { codeRanges, codeLines, headings, inRanges, linkTargets, rootHtml, positionFailure } from './md-positions.mjs';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import { checkAnchor, checkAllCitations, existsUnder, isDirUnder, leftoverMarkers, listUnder, splitFrontMatter } from './citations.mjs';
import {
	AREAS,
	acceptsFor,
	acceptsProblems,
	headingAnchors,
	linkMentions,
	parseSettings,
	renderEntry,
	renderTable,
	schemaKinds,
	settingArea,
} from './settings.mjs';

// Every read of the orkstack checkout (repoRoot) and of the site's own content
// goes through roots.mjs: contained in its root, a symlink refused. A build
// pinned to a release (ORKSTACK_REF) links that tag, never the branch.
const manifest = JSON.parse(readUnder(siteRoot, 'docs.manifest.json'));
const outRoot = path.join(siteRoot, 'src', 'content', 'docs');
const mediaDir = path.join(siteRoot, 'src', 'assets', 'media');

const problems = [];
const fail = (msg) => problems.push(msg);

// ---------------------------------------------------------------- reading

const sources = new Map();
/** A manifest source: { text, since }. A page written for the site loses its front matter here. */
function load(rel) {
	if (sources.has(rel)) return sources.get(rel);
	const src = resolveSource(rel);
	let raw;
	try {
		raw = readUnder(src.side === 'site' ? siteRoot : repoRoot, src.rel);
	} catch (e) {
		if (e?.code === 'ENOENT') throw new Error(`docs.manifest.json names ${rel}, which does not exist`);
		throw e;
	}
	let loaded = { text: raw, since: undefined };
	if (rel.startsWith('site/content/')) {
		const { since, body } = splitFrontMatter(raw, rel);
		// How many lines of the file came before the body: a line of the body is that many lines further down the file.
		loaded = { text: body, since, offset: (raw.slice(0, raw.length - body.length).match(/\n/g) ?? []).length };
	}
	sources.set(rel, loaded);
	return loaded;
}
const read = (rel) => load(rel).text;
const lineOffset = (rel) => load(rel).offset ?? 0;
/** A file of the orkstack checkout, as text. */
const ork = (rel) => readUnder(repoRoot, rel);

/** The [start, end) line range of the section a heading opens. */
function sectionRange(hs, lines, h) {
	const next = hs.find((o) => o.line > h.line && o.level <= h.level);
	return [h.line, next ? next.line : lines.length];
}

/** Select a part's lines from its source, per include / omit / from-to. */
function selectLines(part, text) {
	const lines = text.split('\n');
	const hs = headings(text);
	let keep = lines.map(() => true);
	const find = (raw) => {
		const h = hs.find((o) => o.raw === raw);
		if (!h) throw new Error(`${part.source}: no heading ${JSON.stringify(raw)}`);
		return h;
	};
	if (part.include) {
		keep = lines.map(() => false);
		for (const raw of part.include) {
			const [a, b] = sectionRange(hs, lines, find(raw));
			for (let i = a; i < b; i++) keep[i] = true;
		}
	}
	if (part.omit) {
		for (const raw of part.omit) {
			const [a, b] = sectionRange(hs, lines, find(raw));
			for (let i = a; i < b; i++) keep[i] = false;
		}
	}
	if (part.from) {
		const a = lines.findIndex((l) => l.startsWith(part.from));
		const b = part.to ? lines.findIndex((l, i) => i > a && l.startsWith(part.to)) : lines.length;
		if (a < 0 || b < 0) throw new Error(`${part.source}: cannot find the range ${part.from} … ${part.to}`);
		keep = lines.map((_, i) => i >= a && i < b);
	}
	return keep;
}

// ------------------------------------------------------------ the pages

function flatten(groups, out = []) {
	for (const g of groups) {
		for (const p of g.pages) {
			if (p.pages) flatten([p], out);
			else out.push(p);
		}
	}
	return out;
}
const allPages = flatten(manifest.groups);

// A page with `since: vX.Y.Z` (in its front matter or the manifest) is hidden
// while the pin is older: it is not built, listed or cited. With no pin (the
// next build) every page shows.
const hiddenRoutes = new Set();
let highest;
for (const page of allPages) {
	const sinces = [page.since, ...page.parts.map((x) => x.source?.startsWith('site/content/') && load(x.source).since)].filter((v) => v !== undefined && v !== false);
	for (const since of sinces) {
		try {
			// isHidden refuses a since that is no tag; a since no release can reach would hide the page for good.
			isHidden(since, PIN?.ref);
			highest ??= highestReleased(ork('CHANGELOG.md'));
			assertSinceReachable(since, highest, page.route);
			if (isHidden(since, PIN?.ref)) hiddenRoutes.add(page.route);
		} catch (e) {
			fail(e.message.startsWith(`${page.route}: `) ? e.message : `${page.route}: ${e.message}`);
		}
	}
}
const pages = allPages.filter((p) => !hiddenRoutes.has(p.route));
const liveGroups = new Map(withoutHidden(manifest, hiddenRoutes).groups.map((g) => [g.label, g]));

// Example Orkflows: one generated page each, the page's featured ones first.
const exampleFiles = [];
for (const page of pages.filter((p) => p.examples)) {
	const dirs = ['examples', 'examples/automation'];
	const found = [];
	for (const dir of dirs) {
		for (const { name } of listUnder(repoRoot, dir)) {
			if (!name.endsWith('.ork.yaml')) continue;
			const rel = `${dir}/${name}`;
			const id = rel.replace(/^examples\//, '').replace(/\.ork\.yaml$/, '').replace(/\//g, '-');
			const doc = YAML.parseDocument(ork(rel));
			const kind = doc.get('kind');
			const description =
				doc.get('description') ||
				(kind === 'Automation' ? `The ${doc.get('namespace') ?? 'example'} namespace's automation document.` : '');
			if (!description) fail(`${rel} has no description: for its page`);
			// A required input with no default: its page's command must pass it.
			const inputs = doc.toJS().inputs ?? {};
			const required = Object.entries(inputs)
				.filter(([, spec]) => spec && spec.required === true && spec.default === undefined)
				.map(([k]) => k);
			// A block it composes: its page's commands must store that first.
			const composes = [
				...new Set(
					(doc.toJS().tasks ?? [])
						.map((task) => /^orkflow:([a-z0-9_]+)@/.exec(task.uses ?? '')?.[1])
						.filter(Boolean),
				),
			];
			found.push({ rel, id, route: `${page.examples}/${id}`, title: rel.replace(/^examples\//, '').replace(/\.ork\.yaml$/, ''), description, kind, name: doc.get('name'), required, composes });
		}
	}
	const featured = page.featuredExamples ?? [];
	for (const f of featured) if (!found.some((e) => e.id === f)) fail(`${page.route}: its featured example ${f} does not exist`);
	exampleFiles.push(...featured.map((f) => found.find((e) => e.id === f)).filter(Boolean), ...found.filter((e) => !featured.includes(e.id)));
}

// Every source file, and the page(s) holding each of its headings.
// sourceIndex: rel -> { whole: route|null, slugs: Map(sourceSlug -> {route, pageSlug}) }
const sourceIndex = new Map();
const pageBodies = new Map();

function indexFor(rel) {
	if (!sourceIndex.has(rel)) sourceIndex.set(rel, { whole: null, first: null, slugs: new Map(), all: null });
	return sourceIndex.get(rel);
}

for (const page of pages) {
	const pageSlugger = new GithubSlugger();
	const chunks = [];
	page.parts.forEach((part, index) => {
		const text = read(part.source);
		const keep = selectLines(part, text);
		const whole = !part.include && !part.omit && !part.from;
		const lines = text.split('\n');
		const hs = headings(text);
		const srcSlugger = new GithubSlugger();
		const srcSlugs = new Map(hs.map((h) => [h.line, srcSlugger.slug(h.text)]));
		const idx = indexFor(part.source);
		if (!idx.all) idx.all = new Set(srcSlugs.values());
		if (whole && !idx.whole) idx.whole = page.route;
		if (!idx.first) idx.first = page.route;
		// Drop the file's own title: the page title is the h1. A later
		// whole-file part keeps its title one level down, as a section; a part
		// whose sections sit lower in their file (promote) moves them up, so the
		// page's headings stay in order.
		const firstH1 = hs.find((h) => h.level === 1);
		const demote = (index > 0 && whole ? 1 : 0) - (part.promote ?? 0);
		const out = [];
		const fileLine = []; // for each line of `out`, the line of the source file it came from
		const push = (text, i) => {
			out.push(text);
			fileLine.push(i + 1 + lineOffset(part.source));
		};
		lines.forEach((line, i) => {
			if (!keep[i]) return;
			const h = hs.find((o) => o.line === i);
			if (h && h === firstH1 && index === 0) return;
			if (h) {
				const level = Math.max(2, Math.min(6, h.level + demote));
				const pageSlug = pageSlugger.slug(h.text);
				const src = srcSlugs.get(i);
				if (!idx.slugs.has(src) || whole) idx.slugs.set(src, { route: page.route, pageSlug });
				push('#'.repeat(level) + line.trim().replace(/^#+/, ''), i);
				return;
			}
			push(line, i);
		});
		let dropped = 0;
		while (dropped < out.length && out[dropped] === '') dropped++;
		chunks.push({ text: out.join('\n').replace(/^\n+/, ''), source: part.source, fileLine: fileLine.slice(dropped) });
	});
	pageBodies.set(page.route, chunks);
}

for (const ex of exampleFiles) {
	const idx = indexFor(ex.rel);
	idx.whole = ex.route;
	idx.first = ex.route;
	idx.all = new Set();
}

// ------------------------------------------------------------ links

const url = (r, anchor) => `${BASE_PATH}/${r}/${anchor ? `#${anchor}` : ''}`;

function rewriteTarget(target, fromRel) {
	if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return target;
	// The site's own pages (content/, `site/content/` in the manifest) link by route, which the base
	// prefixes; every repository doc links by repository path.
	if (fromRel.startsWith('site/content/') && target.startsWith('/')) return BASE_PATH + target;
	const hashAt = target.indexOf('#');
	const pathPart = hashAt >= 0 ? target.slice(0, hashAt) : target;
	let anchor = '';
	try {
		anchor = hashAt >= 0 ? decodeURIComponent(target.slice(hashAt + 1)) : '';
	} catch {
		fail(`${fromRel}: link ${target} has a malformed anchor`);
		return target;
	}
	let rel = fromRel;
	if (pathPart) {
		if (pathPart.startsWith('/')) rel = pathPart.slice(1);
		else rel = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), pathPart));
		rel = rel.replace(/\/$/, '');
		// A page written for the site links its own pages by route; a relative
		// link that leaves content/ would resolve into orkstack's tree.
		if (fromRel.startsWith('site/content/') && rel !== 'site/content' && !rel.startsWith('site/content/')) {
			fail(`${fromRel}: link to ${target} leaves content/`);
			return target;
		}
	}
	if (rel === '..' || rel.startsWith('../') || path.posix.isAbsolute(rel)) {
		fail(`${fromRel}: link to ${target} leaves the repository`);
		return target;
	}
	const idx = sourceIndex.get(rel);
	if (idx) {
		if (!anchor) return url(idx.whole ?? idx.first);
		const hit = idx.slugs.get(anchor);
		if (!hit) {
			// A heading of a file the site ports only in part: the full
			// file on GitHub holds it.
			if (idx.all?.has(anchor)) return `${repoUrl(rel)}#${anchor}`;
			fail(`${fromRel}: link to ${rel}#${anchor}, which has no such heading`);
			return target;
		}
		return url(hit.route, hit.pageSlug);
	}
	if (rel === fromRel && !pathPart) return target;
	// A path of the site's own tree (`site/…` in the manifest: the repository root here) is checked against the site root
	// and linked in the site's repository; every other path is orkstack's.
	const src = resolveSource(rel);
	const root = src.side === 'site' ? siteRoot : repoRoot;
	const checkRel = src.rel;
	let dir;
	try {
		if (!existsUnder(root, checkRel)) {
			fail(`${fromRel}: link to ${rel}, which does not exist`);
			return target;
		}
		dir = isDirUnder(root, checkRel);
	} catch (e) {
		fail(`${fromRel}: link to ${rel}, which cannot be read: ${e.message}`);
		return target;
	}
	// A heading of a repository doc the site does not port: the doc on
	// GitHub must still have it.
	let anchorProblem = null;
	try {
		anchorProblem = dir ? null : checkAnchor(root, checkRel, anchor);
	} catch (e) {
		anchorProblem = `which cannot be read: ${e.message}`;
	}
	if (anchorProblem) fail(`${fromRel}: link to ${rel}#${anchor}, ${anchorProblem}`);
	const href = src.repoUrl === REPO ? repoUrl(rel, { dir }) : `${src.repoUrl}/${dir ? 'tree' : 'blob'}/${SITE_BRANCH}/${src.repoPath}`;
	return href + (anchor ? `#${anchor}` : '');
}

/**
 * Rewrite every link target of a chunk that is not code, at the spans a real
 * parse gives (scripts/md-positions.mjs): an inline link or image, a
 * reference definition, an HTML href or src. A link-shaped string inside a
 * fence or a code span is an example and is never a target.
 */
function rewriteLinks(text, fromRel, lineOf) {
	let out = '';
	let at = 0;
	let targets;
	try {
		targets = linkTargets(text);
	} catch (e) {
		// A link the parser read whose bytes cannot be located is a failure that names its place, never a link left unchecked.
		fail(positionFailure(e, fromRel, lineOf));
		return text;
	}
	for (const { start: a, end: b, url: decoded } of targets) {
		// The parser's decoded url decides (an entity-encoded `docs&#47;X.md` is `docs/X.md`); an unchanged target keeps its source bytes.
		const rewritten = rewriteTarget(decoded, fromRel);
		out += text.slice(at, a) + (rewritten === decoded ? text.slice(a, b) : encodeTarget(rewritten));
		at = b;
	}
	return out + text.slice(at);
}

/**
 * A rewritten target as it is written into a markdown destination or an HTML attribute value: whatever would end the
 * destination or the value (a space, a quote, `<`, `>`, a parenthesis, a backslash, a backtick, `&`) or is not
 * ASCII is percent-encoded (`&` as `&amp;`, which both contexts read back as `&`). A `%` is left as it is, so nothing is
 * encoded twice, and a target of plain characters (every link the site writes today) is unchanged.
 */
function encodeTarget(u) {
	return u.replace(/&|[^\x21-\x7e]|["<>\\`'()]/gu, (c) => (c === '&' ? '&amp;' : [...Buffer.from(c)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('')));
}

/**
 * The pin, applied once to a finished page: every link to orkstack's main (or develop, for the next release)
 * (a link target, a bare URL, an HTML href) becomes the pinned tag's, except
 * inside code, which shows a URL as written. No pin: the page as it is.
 */
function pinBody(text) {
	if (!PIN) return text;
	const ranges = codeRanges(text);
	return pinLinks(text, PIN.ref, { repo: REPO, skip: (at) => inRanges(ranges, at) });
}

// ------------------------------------------------------------ media

const escapeHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decodeXml = (t) =>
	String(t)
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&');

const mediaManifestPath = path.join(mediaDir, 'manifest.json');
const media = existsSync(mediaManifestPath) ? JSON.parse(readUnder(siteRoot, 'src/assets/media/manifest.json')).items ?? {} : {};

// public/ is served as it is and the sync writes into it (captions, diagrams,
// the favicon): a link or a special file there would carry a write or a read
// outside the site. Checked before anything is written.
// lstat, not exists: a dangling link at a directory is there, and refused. The same
// holds for every directory the sync writes into: src/content/docs and
// src/styles/generated (a link there would send a write outside the site).
for (const dir of ['public', 'src/content/docs', 'src/styles/generated']) {
	let there = true;
	try {
		lstatSync(path.join(siteRoot, dir));
	} catch (e) {
		if (e.code !== 'ENOENT') throw e;
		there = false;
	}
	if (there) for (const f of findNonRegular(path.join(siteRoot, dir))) fail(`${f.path === '.' ? dir : `${dir}/${f.path}`}: ${f.kind}, not a regular file or directory`);
}
if (problems.length) {
	console.error(`sync-docs: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
	process.exit(1);
}

// A recording with no timed captions yet: its caption as one cue, for its whole
// length. Written on every build to public/captions (ignored by git).
const captionsOut = path.join(siteRoot, 'public', 'captions');
rmSync(captionsOut, { recursive: true, force: true });
function describedCaptions(name, caption) {
	mkdirSync(captionsOut, { recursive: true });
	const text = String(caption).replace(/-->/g, '→').replace(/\s+/g, ' ').trim();
	writeFileSync(path.join(captionsOut, `${name}.vtt`), `WEBVTT\n\n00:00.000 --> 59:59.000\n${text}\n`);
	return `${BASE_PATH}/captions/${name}.vtt`;
}

function mediaFigure(name) {
	const item = media[name];
	if (!item) {
		// Only while the media are being made for the first time; the build
		// in CI and in a proof never sets it.
		if (process.env.SITE_ALLOW_MISSING_MEDIA === '1') return `<!-- media ${name} not generated yet -->`;
		fail(`site-media marker ${name} has no entry in src/assets/media/manifest.json (run bun run media)`);
		return '';
	}
	if (item.webm || item.mp4) {
		// A recording: plain <video> elements, one per theme, served from
		// public/media as they are. No autoplay; nothing loads until played.
		// Its box keeps the recording's shape before anything loads; a
		// terminal recording's is 110 CSS pixels taller, so a paused video's
		// controls fall below its last line.
		const src = (f) => `${BASE_PATH}/media/${f}`;
		if (!item.width || !item.height) fail(`media ${name} has no width and height in src/assets/media/manifest.json (run bun run media)`);
		const aspect = `${item.width} / ${item.height + (name.startsWith('cli-') ? 110 : 0)}`;
		// Every recording has captions: each theme's own timed file when make
		// site-media wrote them, as it does for the UI's; otherwise, its caption
		// as one cue.
		const oneCue = item.captions && item.captionsDark ? undefined : describedCaptions(name, item.caption);
		const video = (webm, mp4, poster, captions) =>
			[
				`<video controls playsinline preload="none"${poster ? ` poster="${src(poster)}"` : ''} style="aspect-ratio: ${aspect}" aria-label="${escapeHtml(item.alt)}">`,
				webm ? `<source src="${src(webm)}" type="video/webm" />` : '',
				mp4 ? `<source src="${src(mp4)}" type="video/mp4" />` : '',
				`<track kind="captions" src="${captions ? src(captions) : oneCue}" srclang="en" label="English" />`,
				`</video>`,
			].join('');
		for (const f of [item.webm, item.mp4, item.poster, item.webmDark, item.mp4Dark, item.posterDark, item.captions, item.captionsDark].filter(Boolean)) {
			if (!existsSync(path.join(siteRoot, 'public', 'media', f))) fail(`media ${name}: public/media/${f} is missing (run bun run media)`);
		}
		return [
			`<figure class="theme-figure theme-clip">`,
			`<div class="theme-pair">${video(item.webm, item.mp4, item.poster, item.captions)}${video(item.webmDark, item.mp4Dark, item.posterDark, item.captionsDark)}</div>`,
			`<figcaption>${escapeHtml(item.caption)}</figcaption>`,
			`</figure>`,
		].join('\n');
	}
	// A screenshot: two images, one shown per theme by the site's stylesheet,
	// each served from public/media as bun run media saved it, losslessly,
	// at its own size and at twice it. One HTML block, so markdown neither
	// wraps it in a paragraph (whose measure would shrink it) nor hands it to
	// Astro's image pipeline (which would re-encode it): it is drawn at its own
	// size, or narrower on a narrow screen, never enlarged.
	if (!item.width || !item.height) fail(`media ${name} has no width and height in src/assets/media/manifest.json (run bun run media)`);
	const src = (f) => `${BASE_PATH}/media/${f}`;
	const img = (one, two) =>
		`<img src="${src(one)}" srcset="${src(one)} ${item.width}w, ${src(two)} ${item.width * 2}w" sizes="(min-width: 1600px) ${item.width}px, 100vw" width="${item.width}" height="${item.height}" alt="${escapeHtml(item.alt)}" loading="lazy" decoding="async" />`;
	for (const f of [item.light, item.light2x, item.dark, item.dark2x]) {
		if (!f || !existsSync(path.join(siteRoot, 'public', 'media', f))) fail(`media ${name}: public/media/${f} is missing (run bun run media)`);
	}
	return [
		`<figure class="theme-figure theme-shot">`,
		`<div class="theme-pair">${img(item.light, item.light2x)}${img(item.dark, item.dark2x)}</div>`,
		`<figcaption>${escapeHtml(item.caption)}</figcaption>`,
		`</figure>`,
	].join('\n');
}

// The README's diagrams (docs/images/, drawn by scripts/readme-diagrams.mjs
// from the tokens), served from public/diagrams, one shown per theme.
const diagramsDir = 'docs/images';
const diagramsOut = path.join(siteRoot, 'public', 'diagrams');
rmSync(diagramsOut, { recursive: true, force: true });
function diagramFigure(name) {
	const files = [`${name}-light.svg`, `${name}-dark.svg`];
	for (const f of files) {
		if (!existsUnder(repoRoot, `${diagramsDir}/${f}`)) {
			fail(`site-diagram marker ${name}: docs/images/${f} does not exist (bun run diagrams)`);
			return '';
		}
	}
	mkdirSync(diagramsOut, { recursive: true });
	for (const f of files) writeFileSync(path.join(diagramsOut, f), ork(`${diagramsDir}/${f}`));
	// The title is XML text: decode its entities, then escape it for the
	// attribute, so a quote in a title can never end the alt early.
	const title = /<title[^>]*>([^<]*)<\/title>/.exec(ork(`${diagramsDir}/${files[0]}`))?.[1];
	const alt = escapeHtml(title === undefined ? name : decodeXml(title));
	const img = (f) => `<img src="${BASE_PATH}/diagrams/${f}" alt="${alt}" loading="lazy" decoding="async" />`;
	return [`<figure class="theme-figure theme-diagram">`, img(files[0]), img(files[1]), `</figure>`].join('\n');
}

// ------------------------------------------- generated blocks

// ------------------------------------------- the configuration settings

const deployRel = 'docs/DEPLOY.md';
const deployMd = ork(deployRel);
const settings = parseSettings(deployMd);
const kinds = schemaKinds(ork('internal/config/config.go'));
const acceptsRel = 'site/content/configuration/accepts.yaml';
// A site source that is no page: read as itself (no front matter is split from it).
const acceptsOverlay = YAML.parse(readUnder(siteRoot, resolveSource(acceptsRel).rel)) ?? {};
if (typeof acceptsOverlay !== 'object' || Array.isArray(acceptsOverlay)) fail(`${acceptsRel} must be a mapping of setting names to text`);
for (const [key, text] of Object.entries(typeof acceptsOverlay === 'object' && !Array.isArray(acceptsOverlay) ? acceptsOverlay : {})) {
	const row = settings.find((r) => r.keys.includes(key) || r.envs.includes(key));
	if (!row) fail(`${acceptsRel} names ${key}, which docs/DEPLOY.md's table does not have`);
	else acceptsProblems(key, text, row).forEach(fail);
}
const deployHeadings = headingAnchors(deployMd);
const docHeadingCache = new Map();
const docHeadings = (rel) => {
	if (!docHeadingCache.has(rel)) docHeadingCache.set(rel, headingAnchors(ork(rel)));
	return docHeadingCache.get(rel);
};
const settingLink = (target) => {
	if (target.startsWith('route:')) {
		const [r, anchor] = target.slice('route:'.length).split('#');
		return url(r, anchor);
	}
	return rewriteTarget(target, deployRel);
};
const settingEntry = (row) =>
	renderEntry(row, {
		accepts: acceptsFor(row, kinds, acceptsOverlay),
		link: settingLink,
		mentions: (t) => linkMentions(t, { deployHeadings, docHeadings, detailHeadings: deployHeadings }),
	});

/** Every setting, grouped by area, with the filter the page's script wires up. */
function settingsAll() {
	const out = [
		`<div class="settings-filter not-content" data-settings-filter hidden><label>Filter settings<span class="search"><input type="search" placeholder="By key, variable or word" data-settings-input /></span></label><p role="status" data-settings-count>${settings.length} settings</p></div>`,
		'',
	];
	for (const area of AREAS) {
		const rows = settings.filter((r) => settingArea(r) === area.id);
		out.push(`## ${area.title}`, '', area.lede, '', ...rows.map(settingEntry), '');
	}
	return out.join('\n');
}

const settingBlocks = {};
for (const area of AREAS) {
	settingBlocks[`settings-table-${area.id}`] = () =>
		renderTable(
			settings.filter((r) => settingArea(r) === area.id),
			{ allRoute: url('docs/configuration') },
		);
}
// A sample entry on the docs home: site-generated: setting-<file key>.
const settingSample = (name) => {
	const key = name.slice('setting-'.length);
	const row = settings.find((r) => r.keys.includes(key));
	if (!row) {
		fail(`the marker ${name} names a setting docs/DEPLOY.md's table does not have`);
		return '';
	}
	// The real entry lives on All settings: a sample carries no anchor of its own.
	return settingEntry(row).replace(/<h3 id="[^"]*">/, '<h3>').replace(/<code id="[^"]*">/g, '<code>');
};

// ------------------------------------------------- the docs home's cards

const visibleGroups = manifest.groups.filter((g) => !g.hidden);
const titleOf = (route) => {
	const page = pages.find((p) => p.route === route);
	if (page) return page.title;
	const ex = exampleFiles.find((e) => e.route === route);
	if (ex) return ex.title;
	fail(`docs.manifest.json features ${route}, which is no page`);
	return route;
};
const firstRoute = (g) => g.pages.find((p) => !p.pages)?.route;

function findYourWay() {
	const cards = visibleGroups.map((g) => {
		// The manifest's own shape is held as written; the card shows what is not hidden.
		if (!g.description || g.featured?.length !== 3) fail(`docs.manifest.json: the group ${g.label} needs a description and three featured pages`);
		const live = liveGroups.get(g.label);
		if (!live) return '';
		const links = (live.featured ?? []).map((r) => `<li><a href="${url(r)}">${escapeHtml(titleOf(r))}</a></li>`).join('');
		// The docs home is its section's first page: its card goes to the first task.
		const home = firstRoute(live) === 'docs' ? (live.featured?.[0] ?? 'docs') : firstRoute(live);
		return `<div class="card ia-card"><h3><a href="${url(home)}">${escapeHtml(g.label)}</a></h3><p>${escapeHtml(g.description)}</p><ul>${links}</ul></div>`;
	});
	return `<div class="ia not-content">${cards.join('')}</div>`;
}

function generatedReferences() {
	const refs = pages.filter((p) => p.generatedNote && p.route !== 'docs/configuration/details');
	return `<ul class="gens not-content" role="list">${refs.map((p) => `<li><a class="gen" href="${url(p.route)}">${escapeHtml(p.title)}</a></li>`).join('')}</ul>`;
}

/** A fence longer than any backtick run in `body` (at least three), so no line of it closes the fence early. */
const fenceFor = (body) => '`'.repeat(Math.max(3, ...[...String(body).matchAll(/`+/g)].map((m) => m[0].length + 1)));

/** The generated defaults file, in a fence longer than anything inside it. */
function defaultsYaml() {
	const rel = 'deploy/orkstack.defaults.yaml';
	const body = ork(rel).replace(/\n+$/, '');
	const fence = fenceFor(body);
	return [fence + 'yaml title="' + rel + '"', body, fence].join('\n');
}

const generatedBlocks = {
	'settings-all': settingsAll,
	'defaults-yaml': defaultsYaml,
	'find-your-way': findYourWay,
	'generated-references': generatedReferences,
	...settingBlocks,
};

// ------------------------------------------------------------ writing

/**
 * Every markdown table sits in a wrapper, so a wide one scrolls without losing
 * its own semantics; src/lib/scrolling-tables.ts names a wrapper that really
 * scrolls and gives it a tab stop.
 */
function wrapTables(text) {
	const lines = text.split('\n');
	const inCode = codeLines(text);
	const out = [];
	for (let i = 0; i < lines.length; i++) {
		const opens = !inCode[i] && lines[i].startsWith('|') && /^\|[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '');
		if (!opens) {
			out.push(lines[i]);
			continue;
		}
		out.push('<div class="table-wrap">', '');
		while (i < lines.length && lines[i].startsWith('|')) out.push(lines[i++]);
		out.push('', '</div>', '');
		i--;
	}
	return out.join('\n');
}

// Nothing under src/content/docs is written, and nothing removed, until every
// page is built and every refusal has been collected: a refused page is never
// on disk. emit() queues a file; the queue is flushed once, at the end.
const pending = [];
const emit = (file, text) => pending.push([file, text]);

/**
 * Replace each `<!-- site-media|site-diagram|site-generated: name -->` marker
 * with its block. A marker inside code (a fence or a span) is text and stays;
 * one that does not stand alone on its line is refused, because its block is
 * HTML and could end an attribute or a paragraph it sits in.
 */
function replaceMarkers(text, route, handlers) {
	const ranges = codeRanges(text);
	// A marker is real only where the parser reads it as an HTML node that is a direct child of the document, whose
	// text is the marker alone, with a blank line (or the page's edge) either side: a marker inside a link title, an
	// attribute, a list item or a quote is text, and its generated block would land where the page's own markup is open.
	const rootNodes = new Map(rootHtml(text).map((n) => [n.start, n]));
	const re = /<!--\s*site-(media|diagram|generated):\s*([a-z0-9._-]+)\s*-->/g;
	return text.replace(re, (all, kind, name, at) => {
		if (inRanges(ranges, at)) return all;
		const node = rootNodes.get(at);
		const lineStart = text.lastIndexOf('\n', at - 1) + 1;
		const lineEnd = text.indexOf('\n', at);
		const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
		if (line.trim() !== all) {
			fail(`${route}: the marker ${all} must stand alone on its own line`);
			return all;
		}
		const blank = (from, to) => text.slice(from, to).trim() === '';
		const before = lineStart === 0 || blank(text.lastIndexOf('\n', lineStart - 2) + 1, lineStart);
		const after = lineEnd < 0 || lineEnd + 1 >= text.length || blank(lineEnd + 1, text.indexOf('\n', lineEnd + 1) < 0 ? text.length : text.indexOf('\n', lineEnd + 1));
		if (!node || node.value !== all || !before || !after) {
			fail(`${route}: the marker ${all} must be a block of its own, between blank lines, not inside a quote, a list, a table, a link title or an attribute`);
			return all;
		}
		if ((kind === 'media' || kind === 'diagram') && !/^[a-z0-9-]+$/.test(name)) {
			fail(`${route}: the marker ${all} names no media or diagram (only a-z, 0-9 and -)`);
			return all;
		}
		return handlers[kind](name);
	});
}

function frontmatter(fields) {
	return `---\n${YAML.stringify(fields, { lineWidth: 0 }).trimEnd()}\n---\n\n`;
}

function outFileFor(route) {
	return route === 'docs' ? path.join(outRoot, 'docs', 'index.md') : path.join(outRoot, `${route}.md`);
}

/** `file:line:what` of every fault a chunk check named, so the whole-file check of the same file does not name it again. */
const reportedAt = new Set();
/** Sources a chunk check already refused: the whole-file check of the same file adds nothing. */
const namedSources = new Set();

for (const page of pages) {
	const outFile = outFileFor(page.route);
	const firstSource = page.parts.find((p) => p.source)?.source;
	const chunks = pageBodies.get(page.route).map((c) => ({ source: c.source, fileLine: c.fileLine, text: c.source ? rewriteLinks(c.text, c.source, (n) => c.fileLine[n - 1] ?? n) : c.text }));
	// What is judged is what is written. Each chunk written for the site is read as it will be written (its
	// title dropped, its links rewritten); then the site-written chunks go through the page's whole remaining
	// transformation (join, markers, pinned links, wrapped tables) and that final text is read again, with
	// each generated block held out as an inert placeholder (a block is the sync's own markup and is not
	// text a person wrote; a marker must be a block of its own, so the placeholder cannot change what
	// surrounds it). A ported doc keeps its HTML and is judged by the built-site check instead.
	const isSite = (c) => c.source?.startsWith('site/content/');
	// A chunk is judged as it will be written, and named by the file and line it came from.
	const reported = new Set();
	let chunkFailed = false;
	for (const c of chunks) {
		if (!isSite(c)) continue;
		for (const f of rawHtmlFindings(c.source, c.text, { frontMatter: false, lineMap: c.fileLine })) {
			reported.add(`${f.what}\n${f.snippet}`);
			reportedAt.add(`${c.source}:${f.line}:${f.what}`);
			namedSources.add(c.source);
			chunkFailed = true;
			fail(formatFinding(c.source, f));
		}
	}
	const finish = (texts, handlers) => {
		const joined = replaceMarkers(texts.join('\n\n'), page.route, handlers);
		// A marker shown in code is text, not a leftover.
		const masked = codeRanges(joined).reduce((t, [a, b]) => t.slice(0, a) + ' '.repeat(b - a) + t.slice(b), joined);
		for (const marker of leftoverMarkers(masked)) fail(`${page.route}: the marker <!-- ${marker} --> was not replaced (no such media or diagram name)`);
		return wrapTables(pinBody(joined));
	};
	// The page's real chunk order is kept: a ported chunk is held out as a plain paragraph (its HTML is the checkout's and is
	// judged on the built site), but a site chunk may not end inside an open raw HTML block, which would swallow it.
	const hasPorted = chunks.some((c) => !isSite(c));
	if (hasPorted) {
		for (const c of chunks) if (isSite(c) && endsInOpenHtml(c.text)) fail(`${c.source}: this chunk ends inside an open block (an unclosed code fence, comment, <pre>, <script>, <div> or <details>), which would swallow or wrap the text of the chunk after it on ${page.route}`);
	}
	const siteTexts = chunks.map((c) => (isSite(c) ? c.text : 'Ported text.'));
	// (A page whose chunk already failed is refused: its final text is not judged and named a second time.)
	if (chunks.some(isSite) && !chunkFailed) {
		const inert = (name) => `<!-- site-block ${name} -->`;
		// Each finding of the final text is named in the chunk it came from where its line is found there, and a
		// fault the chunk check already named is not named twice.
		const siteChunks = chunks.filter(isSite);
		const norm = (l) => l.replace(/\s+/g, ' ').trim().slice(0, 60);
		const finalText = finish(siteTexts, { media: inert, diagram: inert, generated: inert });
		const finalLines = finalText.split('\n');
		// A generated block lands as a child of the page: where an unclosed element of the page's own would hold it, it is refused.
		for (const n of nestedPlaceholders(finalText)) fail(`${page.route}: the generated block of the marker ${JSON.stringify(n.replace(/^site-block\s*/, ''))} would land inside an open HTML element of the page (an unclosed <a>, <div> or <details>); close it before the marker`);
		// The k-th time a line occurs in the final text is the k-th time it occurs through the chunks, in order.
		const locate = (snippet, line) => {
			if (!snippet) return '';
			let k = 0;
			for (let i = 0; i < line - 1; i++) if (norm(finalLines[i]) === snippet) k++;
			for (const c of siteChunks) {
				const ls = c.text.split('\n');
				for (let i = 0; i < ls.length; i++) {
					if (norm(ls[i]) === snippet && k-- === 0) return ` (from ${c.source}:${c.fileLine[i] ?? i + 1})`;
				}
			}
			return '';
		};
		for (const f of rawHtmlFindings(`${page.route} as written`, finalLines.join('\n'), { frontMatter: false })) {
			if (reported.has(`${f.what}\n${f.snippet}`)) continue;
			fail(formatFinding(`${page.route} as written`, f) + locate(f.snippet, f.line));
		}
	}
	let body = finish(chunks.map((c) => c.text), {
		media: mediaFigure,
		diagram: diagramFigure,
		generated: (name) => {
			if (name.startsWith('setting-')) return settingSample(name);
			if (!generatedBlocks[name]) {
				fail(`${page.route}: no generated block named ${name}`);
				return '';
			}
			return generatedBlocks[name]();
		},
	});
	if (page.generatedNote) {
		body = `<div class="gen-note not-content"><span class="gen">Generated from the source, always current</span></div>\n\n${body}`;
	}
	const fields = { title: page.title, description: page.description };
	fields.editUrl = firstSource ? editUrl(firstSource) : false;
	if (page.tableOfContents) fields.tableOfContents = page.tableOfContents;
	// The docs home's way back is the landing page.
	if (page.route === 'docs') fields.prev = { link: `${BASE_PATH}/`, label: 'Home' };
	emit(outFile, frontmatter(fields) + body.trimEnd() + '\n');
}

// The gallery's table says what each example shows and needs: one row per
// example, read here so its page and the gallery cannot disagree.
const galleryRows = new Map();
{
	const gallery = pages.find((p) => p.examples);
	const text = gallery ? read(gallery.parts[0].source) : '';
	// The table is read as markdown (remark-gfm), a cell being what the parser says it is:
	// an escaped pipe or a pipe in a code span never moves a cell boundary. A cell is
	// re-emitted as its own source text, so what it holds stays what it was.
	const tree = unified().use(remarkParse).use(remarkGfm).parse(text);
	visit(tree, 'tableRow', (row) => {
		const [first, shows, needs] = row.children;
		if (!first || !shows || !needs) return;
		const link = first.children.find((n) => n.type === 'link');
		const m = link && /^\/docs\/examples\/([a-z0-9_-]+)\/$/.exec(link.url);
		if (!m) return;
		// A cell's range may carry the delimiter pipes around it: they are not its text.
		const cell = (c) =>
			text
				.slice(c.position.start.offset, c.position.end.offset)
				.trim()
				.replace(/^\|/, '')
				.replace(/(?<!\\)\|$/, '')
				.trim();
		// A cell is written at the start of a paragraph of the example's page: what would open a block there (raw
		// HTML, a fence, a heading, a quote, a list) is refused, so no cell can swallow the file block that follows.
		for (const [what, c] of [['What it shows', cell(shows)], ['Needs', cell(needs)]]) {
			if (/^(?:<[A-Za-z!\/?]|`{3,}|~{3,}|#{1,6}(?:\s|$)|>|[-*+]\s|\d+[.)]\s|:{2,}|\[[^\]]*\]:)/.test(c)) fail(`the Example gallery's row for ${m[1]}: the "${what}" cell begins with ${JSON.stringify(c.slice(0, 20))}, which opens a block of its own; start it with words`);
		}
		galleryRows.set(m[1], { shows: cell(shows), needs: cell(needs) });
	});
}
for (const id of galleryRows.keys()) if (!exampleFiles.some((ex) => ex.id === id)) fail(`the Example gallery's table has a row for ${id}, which has no page`);

for (const ex of exampleFiles) {
	const outFile = outFileFor(ex.route);
	const yaml = ork(ex.rel).replace(/\n+$/, '');
	const row = galleryRows.get(ex.id);
	if (!row) fail(`${ex.rel} has no row in the Example gallery's table`);
	const siteLinks = (t) => t.replace(/\]\(\/docs\//g, `](${BASE_PATH}/docs/`);
	const inputFlags = ex.required.map((k) => ` -i ${k}=…`).join('');
	const run =
		ex.kind === 'Automation'
			? [`This is an automation document: [Automation documents](${url('docs/operate/automation')}) shows how to plan and apply it.`]
			: [
					'```bash',
					...ex.composes.map((block) => `orkctl orkflow create examples/${block}.ork.yaml`),
					`orkctl orkflow create ${ex.rel}`,
					`orkctl run submit ${ex.name}${inputFlags} -w`,
					'```',
					...(ex.required.length ? ['', `Pass your own value for each input (\`${ex.required.join('`, `')}\`). [Inputs and outputs](${url('docs/build/inputs-and-outputs')}) shows how.`] : []),
				];
	// Text from orkstack's own files (a description, an input's name) is data, not markdown or
	// HTML: it is escaped before it joins a body that the page check then reads, so a
	// description cannot carry a tag into a published page.
	const safeName = (n) => /^[A-Za-z0-9_.-]+$/.test(n) || fail(`${ex.rel}: the name ${JSON.stringify(String(n)).slice(0, 40)} is not made of letters, digits, _, . and -`);
	[ex.name, ...ex.required, ...ex.composes].forEach(safeName);
	if (!/^[A-Za-z0-9_./-]+$/.test(ex.rel)) fail(`${ex.rel}: the path holds a character other than letters, digits, _, ., / and -`);
	// The file's own block is generated (its fence is longer than any run of backticks in it, so nothing in it is
	// markup): it is held out of the judgement as an inert placeholder, so the size of an example's file never
	// counts against the page cap, and what the sync writes around it is what is read.
	const pageBody = (fileBlock) => [
		escapeHtml(ex.description),
		'',
		'## What it shows',
		'',
		siteLinks(row?.shows ?? ex.description).replace(/^./, (c) => c.toUpperCase()) + '.',
		'',
		'## What it needs',
		'',
		siteLinks(row?.needs ?? 'See the file.').replace(/^./, (c) => c.toUpperCase()) + '.',
		'',
		'## Run it',
		'',
		...run,
		'',
		'## The file',
		'',
		`As it is in the repository: [${ex.rel}](${repoUrl(ex.rel)}).`,
		'',
		fileBlock,
	].join('\n');
	const fileBlock = [fenceFor(yaml) + 'yaml title="' + ex.rel + '"', yaml, fenceFor(yaml)].join('\n');
	const body = pageBody(fileBlock);
	// The pin applies here as to every page: the gallery's cells and the file's own
	// description may link orkstack's main or develop; the fenced file stays as written.
	const description = PIN ? pinLinks(ex.description, PIN.ref, { repo: REPO }) : ex.description;
	const finished = pinBody(body);
	// The file's block stays inert because nothing before it can open a block of its own: the description is escaped, the
	// names are letters and digits, and a gallery cell is refused when it begins with anything that opens a block. A
	// guard that re-checked that (the block lying inside one code node of the page as written) was removed in round 8:
	// no input reaches it, so no test could, and a check no test reaches is not held by one.
	// What will be written, read as the renderer will read it (the gallery's cells are site text).
	for (const p of rawHtmlProblems(`${ex.route} (an example page) as written`, pinBody(pageBody('<!-- site-block -->')), { frontMatter: false })) fail(p);
	emit(outFile, frontmatter({ title: ex.title, description, editUrl: editUrl(ex.rel) }) + finished + '\n');
}

// ------------------------------------------------------------ citations
//
// A page written for the site cites the repository docs it summarises in
// its See also (scripts/citations.mjs); every doc under docs/ must be cited
// by some page (or be a generated reference ported whole), and every page
// under content/ must be in the manifest, so neither a new doc nor a
// new page is left out.

for (const problem of checkAllCitations({
	pages: allPages,
	hidden: hiddenRoutes,
	readText: read,
	orkstackRoot: repoRoot,
	repo: REPO,
	branch: LINK_BRANCHES,
	docs: listUnder(repoRoot, 'docs').map((e) => `docs/${e.name}`),
})) {
	fail(problem);
}
const listed = new Set(allPages.flatMap((p) => p.parts.map((x) => x.source).filter(Boolean)));
(function walk(dir) {
	for (const entry of listUnder(siteRoot, dir.replace(/^site\//, ''))) {
		const rel = `${dir}/${entry.name}`;
		if (entry.dir) walk(rel);
		else if (rel.endsWith('.md')) {
			if (!listed.has(rel)) fail(`${rel} is not a page of docs.manifest.json`);
			// The site's own pages are published as written: no HTML that runs.
			// (a fault the page's chunk check already named at the same file and line is not named again)
			if (!namedSources.has(rel)) for (const f of rawHtmlFindings(rel, readUnder(siteRoot, rel.replace(/^site\//, '')))) if (!reportedAt.has(`${rel}:${f.line}:${f.what}`)) fail(formatFinding(rel, f));
		}
	}
})('site/content');

// ------------------------------------------------------------ styles

const generated = path.join(siteRoot, 'src', 'styles', 'generated');
mkdirSync(generated, { recursive: true });
const tokens = readTokens();
writeFileSync(path.join(generated, 'nojs-theme.css'), darkMediaCss(tokens));

// The UI's design tokens, copied as they are (read through readUnder, which
// refuses a link): site.css imports this copy, so no import of the site
// climbs out of it into a checkout laid out beside it.
writeFileSync(path.join(generated, 'tokens.css'), ork('ui/src/tokens.css'));

// The UI's icons (ui/src/lib/icons.ts) as data, so the site reads the UI's
// one icon set without bundling the UI's TypeScript (whose tsconfig needs
// the UI's generated .svelte-kit directory). Each entry is one line,
// `name: [['tag', {attr: 'value', …}], …],` (Harbour's element lists); every
// element is drawn as path data here, so the site's Icon stays one <path> each.
{
	const rel = 'ui/src/lib/icons.ts';
	const text = ork(rel);
	const body = /export const ICONS = \{\n([\s\S]*?)\n\} as const;/.exec(text);
	if (!body) fail(`${rel}: no \`export const ICONS = { … } as const;\` object`);
	const icons = {};
	const n = (v) => Number(v ?? 0);
	const asPath = (tag, a) => {
		if (tag === 'path') return a.d;
		if (tag === 'circle' || tag === 'ellipse') {
			const rx = n(a.rx ?? a.r), ry = n(a.ry ?? a.r), cx = n(a.cx), cy = n(a.cy);
			return `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`;
		}
		if (tag === 'rect') {
			const x = n(a.x), y = n(a.y), w = n(a.width), h = n(a.height), r = Math.min(n(a.rx), w / 2, h / 2);
			return r > 0
				? `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`
				: `M${x} ${y}h${w}v${h}h${-w}z`;
		}
		return null;
	};
	for (const line of body ? body[1].split('\n') : []) {
		const m = /^\t'?([a-zA-Z][a-zA-Z0-9-]*)'?: \[(.*)\],?$/.exec(line);
		if (!m) {
			fail(`${rel}: cannot read the icon line ${JSON.stringify(line)}`);
			continue;
		}
		const paths = [];
		for (const el of m[2].matchAll(/\['(\w+)', \{([^}]*)\}\]/g)) {
			const attrs = Object.fromEntries([...el[2].matchAll(/'([\w-]+)': '([^']*)'/g)].map((x) => [x[1], x[2]]));
			const d = asPath(el[1], attrs);
			if (d === null) fail(`${rel}: icon ${m[1]} has an element the site cannot draw: ${el[1]}`);
			else paths.push(d);
		}
		icons[m[1]] = paths;
	}
	if (body && Object.keys(icons).length === 0) fail(`${rel}: no icons read`);
	writeFileSync(path.join(generated, 'icons.json'), JSON.stringify(icons, null, '\t') + '\n');
}

// The one tooltip, the UI's own, copied as it is: it has no imports, and the
// site cannot bundle a file under ui/ directly (its tsconfig needs the UI's
// generated .svelte-kit directory).
writeFileSync(path.join(generated, 'tooltip.ts'), ork('ui/src/lib/tooltip.ts'));

// The code themes the landing page's listing renders with (the docs get the
// same two through Expressive Code, in astro.config.mjs).
writeFileSync(
	path.join(generated, 'code-themes.json'),
	JSON.stringify({ light: codeTheme('light', tokens), dark: codeTheme('dark', tokens) }, null, '\t') + '\n',
);

// The favicon: the UI's own badge at 16 px, its light drawing with the dark
// one's two colours under the system's dark setting, so it follows the theme.
mkdirSync(path.join(siteRoot, 'public'), { recursive: true });
{
	const read16 = (theme) => ork(`ui/static/favicon-${theme}.svg`);
	const light = read16('light').trim();
	const dark = read16('dark');
	const colours = (svg) => ({ badge: /<rect[^>]*fill="([^"]+)"/.exec(svg)?.[1], s: /<path[^>]*stroke="([^"]+)"/.exec(svg)?.[1] });
	const l = colours(light);
	const d = colours(dark);
	if (!l.badge || !l.s || !d.badge || !d.s) fail('ui/static/favicon-*.svg: cannot read the badge and S colours');
	const themed = light
		.replace(`fill="${l.badge}"`, 'class="b"')
		.replaceAll(`stroke="${l.s}"`, 'class="s"')
		.replaceAll(`fill="${l.s}"`, 'class="d"');
	const style = `<style>.b{fill:${l.badge}}.s{stroke:${l.s}}.d{fill:${l.s}}@media (prefers-color-scheme:dark){.b{fill:${d.badge}}.s{stroke:${d.s}}.d{fill:${d.s}}}</style>`;
	writeFileSync(path.join(siteRoot, 'public', 'favicon.svg'), themed.replace(/(<svg[^>]*>)/, `$1${style}`) + '\n');
}

// Exported for astro.config.mjs's sidebar: the pages a pin hides (since:).
writeFileSync(path.join(generated, 'hidden-routes.json'), JSON.stringify([...hiddenRoutes].sort(), null, '\t') + '\n');

// Exported for astro.config.mjs's sidebar.
writeFileSync(
	path.join(generated, 'examples.json'),
	JSON.stringify(exampleFiles.map(({ route, title }) => ({ route, title })), null, '\t') + '\n',
);

if (problems.length) {
	console.error(`sync-docs: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
	process.exit(1);
}

// Every check has passed: now the pages replace the last build's.
rmSync(path.join(outRoot, 'docs'), { recursive: true, force: true });
for (const [file, text] of pending) {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
}
console.log(`sync-docs: ${pages.length} pages, ${exampleFiles.length} example pages`);
