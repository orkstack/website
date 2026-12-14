// Where the site is served and what it links to. One place, read by
// astro.config.mjs, the docs sync and the landing page.
//
// The site is served at the root of its own domain, so no route carries a
// base. A move to another host or a sub-path is a change here (SITE, BASE).
export const SITE = 'https://orkstack.io';
export const BASE = '/';
export const REPO = 'https://github.com/orkstack/orkstack';
/**
 * orkstack's development branch: the `next` build (no pin) is a build of it, so every link the site builds itself to
 * a file of orkstack (`blob`, `tree`) and every edit link of a page ported from orkstack points here. `main` holds
 * only released code and moves at each release, so it lacks what the next build shows.
 */
export const BRANCH = 'develop';
/**
 * The branch names a link to orkstack may carry in a text: `main` (the pages written for the site cite it, and the
 * docs of a release say it) and `develop` (a doc of the development branch may say it). A pinned build turns each into
 * the pinned tag (`pinLinks`); a page's citations are found under either.
 */
export const LINK_BRANCHES = ['main', 'develop'];
/** The site repository's working branch: its pages are written, and edited, on `next`. */
export const SITE_BRANCH = 'next';

/** The base as a path prefix: '' at the root, '/x' under a sub-path. */
export const BASE_PATH = BASE.replace(/\/+$/, '');

/** A route under the base, always with a trailing slash. */
export function route(path = '') {
	const clean = path.replace(/^\/+|\/+$/g, '');
	return clean ? `${BASE_PATH}/${clean}/` : `${BASE_PATH}/`;
}

// ------------------------------------------------------------------ the pin
//
// The site is built against one release of orkstack: ORKSTACK_REF (a tag) and
// ORKSTACK_SHA (that tag's commit; both are required together, and
// scripts/check-pin.mjs checks the checkout's HEAD and the tag against it).
// With neither set the build is the `next` build: orkstack's development branch (develop), every page.
// Everything below is pure, so test/pin.test.mjs and test/since.test.mjs plant
// inputs and see each refusal bite.

// No leading zeros: v01.2.3 and v1.02.3 are not tags OrkStack makes, and two spellings of one version compare equal.
const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** [major, minor, patch] of `vX.Y.Z`, or null. Numeric, never a string compare. */
export function parseSemver(v) {
	const m = typeof v === 'string' ? TAG.exec(v) : null;
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative, zero or positive: a before, equal to or after b. Throws on a non-tag. */
export function compareSemver(a, b) {
	const x = parseSemver(a);
	const y = parseSemver(b);
	if (!x || !y) throw new Error(`not a vX.Y.Z tag: ${JSON.stringify(x ? b : a)}`);
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
	return 0;
}

/**
 * The pin from the environment: { ref, sha } or null when none is set. A
 * malformed ref or sha, a sha with no ref and a ref with no sha fail the build.
 */
export function readPin(env = process.env) {
	const ref = env.ORKSTACK_REF || '';
	const sha = env.ORKSTACK_SHA || '';
	if (!ref && !sha) return null;
	if (!ref) throw new Error('ORKSTACK_SHA is set without ORKSTACK_REF');
	if (!parseSemver(ref)) throw new Error(`ORKSTACK_REF must be a vX.Y.Z tag, got ${JSON.stringify(ref)}`);
	if (!sha) throw new Error('ORKSTACK_REF is set without ORKSTACK_SHA: a pin must name the commit its tag points at (scripts/check-pin.mjs checks it)');
	if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`ORKSTACK_SHA must be 40 lowercase hex digits, got ${JSON.stringify(sha)}`);
	return { ref, sha };
}

export const PIN = readPin();

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every `<repo>/blob/<branch>/` and `<repo>/tree/<branch>/` URL in a text (a branch of `LINK_BRANCHES`: `main` or
 * `develop`) becomes the
 * tag's, when a ref is given (none: the text as it is). `skip(at)` says a
 * match at that offset is inside code and stays as written. The one place the
 * rewrite is done; sync-docs applies it to rendered pages, repoUrl to every
 * link the site builds itself.
 */
export function pinLinks(text, ref, { repo = REPO, skip } = {}) {
	if (!ref) return text;
	if (!parseSemver(ref)) throw new Error(`pinLinks: ${JSON.stringify(ref)} is not a vX.Y.Z tag`);
	const after = `(?=[/#?)\\s"'<>\\]*_|\`]|[.,;:](?:\\s|$)|$)`;
	// The owner and repository are case-insensitive on GitHub (Orkstack/OrkStack is the same repository).
	// raw.githubusercontent.com serves the same files by branch. One pass, so `skip` sees the offsets of the text it was given.
	const slug = /^https:\/\/github\.com\/([^/]+\/[^/]+)$/i.exec(repo)?.[1];
	const branches = `(?:${LINK_BRANCHES.map(escapeRegExp).join('|')})`;
	// blob and tree pages, the raw form github.com redirects (`/raw/<branch>`), and the same files from raw.githubusercontent.com
	// (`/<branch>` and `/refs/heads/<branch>`).
	// The repository's pages by any scheme and host spelling GitHub serves (http, www), on a branch or on its `refs/heads/` form.
	const host = slug ? `https?://(?:www\\.)?github\\.com/${escapeRegExp(slug)}` : escapeRegExp(repo);
	const alternatives = [`${host}/(?<kind>blob|tree|raw|blame|commits)/(?:refs/heads/)?${branches}`];
	if (slug) alternatives.push(`https://raw\\.githubusercontent\\.com/${escapeRegExp(slug)}/(?:refs/heads/)?${branches}`);
	const re = new RegExp(`(?:${alternatives.join('|')})${after}`, 'gi');
	return text.replace(re, (all, ...rest) => {
		const offset = rest.at(-3);
		if (skip?.(offset)) return all;
		const kind = rest.at(-1).kind;
		return kind ? `${repo}/${kind.toLowerCase()}/${ref}` : `https://raw.githubusercontent.com/${slug}/${ref}`;
	});
}

/** A repository path on GitHub: a file's blob, or a directory's tree; the pinned tag's when pinned. */
export function repoUrl(path, { dir = false, ref = PIN?.ref ?? BRANCH } = {}) {
	return `${REPO}/${dir ? 'tree' : 'blob'}/${ref}/${path.replace(/^\/+/, '')}`;
}

/**
 * Where the site's own pages are edited: the site's repository, where they
 * sit at the root. SITE_REPO (https://github.com/owner/repo) names another
 * one (a fork, a preview); unset, it is the website repository. It moves the
 * site's links only: REPO, and every link to orkstack's files, stay orkstack's.
 */
export function siteRepoFrom(env = process.env) {
	const v = env.SITE_REPO || '';
	if (!v) return { url: 'https://github.com/orkstack/website', prefix: '' };
	if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v) || v.split('/').slice(3).some((seg) => seg === '.' || seg === '..')) {
		throw new Error(`SITE_REPO must be https://github.com/<owner>/<repo>, got ${JSON.stringify(v)}`);
	}
	return { url: v, prefix: '' };
}

export const SITE_REPO = siteRepoFrom();

/**
 * Which tree and which repository a manifest source path belongs to. The
 * manifest names sources by their path in the orkstack checkout as it is
 * today, `site/…` being the site's own tree: { side: 'site' | 'orkstack',
 * rel: the path under that side's root, repoUrl, repoPath: the path in that
 * side's repository }. A path that leaves its tree is refused.
 */
export function resolveSource(rel, { siteRepo = SITE_REPO } = {}) {
	if (typeof rel !== 'string' || rel === '' || rel.startsWith('/') || /(^|\/)\.\.(\/|$)/.test(rel) || rel.includes('\\')) {
		throw new Error(`source path ${JSON.stringify(rel)} is not a path inside a tree`);
	}
	if (rel.startsWith('site/') && rel.length > 'site/'.length) {
		const inSite = rel.slice('site/'.length);
		return { side: 'site', rel: inSite, repoUrl: siteRepo.url, repoPath: siteRepo.prefix + inSite };
	}
	return { side: 'orkstack', rel, repoUrl: REPO, repoPath: rel };
}

/** A page's edit link: the repository that holds its source, its path there. */
export function editUrl(rel, opts) {
	const s = resolveSource(rel, opts);
	// The site's own pages are edited on its working branch; orkstack's on its development branch.
	return `${s.repoUrl}/edit/${s.side === 'site' ? SITE_BRANCH : BRANCH}/${s.repoPath}`;
}

/**
 * Whether a page declaring `since: vX.Y.Z` is hidden: only under a pin, and
 * only when its release is newer than the pinned one. With no pin (the `next`
 * build) every page shows.
 */
export function isHidden(since, ref) {
	// Only an absent since shows a page always: null (an empty key) and '' are refused like any non-tag.
	if (since === undefined) return false;
	if (!parseSemver(since)) throw new Error(`since must be a vX.Y.Z tag, got ${JSON.stringify(since)}`);
	if (!ref) return false;
	return compareSemver(since, ref) > 0;
}

/** The highest `## [X.Y.Z]` version heading of a CHANGELOG.md, as a tag; `Unreleased` is no version. */
export function highestReleased(changelog) {
	const versions = [...String(changelog).matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => `v${m[1]}`);
	if (versions.length === 0) throw new Error('CHANGELOG.md names no released version');
	return versions.reduce((a, b) => (compareSemver(a, b) >= 0 ? a : b));
}

/** The releases that can follow `highest`: one component up, the ones after it reset. */
export function sinceLimit(highest) {
	const [x, y, z] = parseSemver(highest);
	return [`v${x}.${y}.${z + 1}`, `v${x}.${y + 1}.0`, `v${x + 1}.0.0`];
}

/**
 * A `since:` that no release can ever reach would hide its page for good, with
 * nothing to say so. Accepted: a release already made (at or below `highest`)
 * or one of the three that can come next (sinceLimit); in a pinned build the
 * same, against the pinned checkout's CHANGELOG. `page` names the page in the refusal.
 */
export function assertSinceReachable(since, highest, page) {
	if (!parseSemver(since)) throw new Error(`since must be a vX.Y.Z tag, got ${JSON.stringify(since)}`);
	// Pinned or not: `highest` is the highest release of the checkout the build reads,
	// and a `since` further ahead than the next release hides its page for good.
	const next = sinceLimit(highest);
	if (compareSemver(since, highest) <= 0 || next.includes(since)) return;
	throw new Error(`${page}: since ${since} is later than the next possible release (after ${highest}: ${next[0]}, ${next[1]} or ${next[2]}), so the page would be hidden for good`);
}

/**
 * The manifest without the pages whose routes are hidden: no page, no alias,
 * no featured card for them, and no group left empty. The original is untouched.
 */
export function withoutHidden(manifest, hidden) {
	// A nested group left empty by hiding goes too, at any depth; a group that
	// had no pages to begin with is not hiding's doing and stays.
	const drop = (pages) =>
		pages
			.filter((p) => !hidden.has(p.route))
			.map((p) => (p.pages ? { ...p, pages: drop(p.pages), emptied: p.pages.length > 0 } : p))
			.filter((p) => !(p.emptied && p.pages.length === 0))
			.map(({ emptied, ...p }) => p);
	return {
		...manifest,
		groups: manifest.groups
			.map((g) => ({ ...g, pages: drop(g.pages), ...(g.featured ? { featured: g.featured.filter((r) => !hidden.has(r)) } : {}) }))
			.filter((g) => g.pages.length > 0),
	};
}
