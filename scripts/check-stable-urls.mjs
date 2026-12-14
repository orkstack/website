// The stable URLs of the site (public/stable-urls.txt): files other repositories link to by an absolute address, which
// must go on existing under the same name. Held here, in `bun run check` and by test/stable-urls.test.mjs:
//
//   node scripts/check-stable-urls.mjs
//
//   - every line names a file under public/, written plainly (no `..`, no leading slash, no repeats);
//   - the file exists, is a regular file (not a link) and fits the budgets the README's media are held to (a diagram
//     of 64 KiB, anything else 3 MiB);
//   - every file of public/media/readme/ is listed (a new one is added to the list in review);
//   - the list at the BASE (the union of the last commit that moved the pin, as scripts/check-media-growth.sh names it, and
//     HEAD's first parent: the target branch's tip in a pull request's merge checkout) is a subset of the list now, and every file of public/media/readme/ the base held is still listed,
//     so a delete, a rename or a de-listing that was committed earlier is found as well as one in the working tree;
//   - every listed name is tracked by git under exactly that case (a case-only rename passes a case-insensitive disk).
//   Where the repository has one commit (a first push; a shallow clone has no base to name, and is a problem) there is no base and only the removal part is skipped.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SVG_MAX = 64 << 10;
export const FILE_MAX = 3 << 20;
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
const README_DIR = 'media/readme/';

/** The paths a list names, comments and blank lines left out. */
export const parseList = (text) => text.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#'));

/**
 * Problems with the list at `publicDir`: [what].
 *   listText  the list now
 *   base      {listed: [paths of the list at the base], readme: [files under media/readme/ at the base]}, `{none: true}`
 *             where the repository has no commit before this one, or null where git could not say (a problem: a check
 *             that cannot see the base checks nothing)
 *   tracked   the names under public/ git knows, case exactly, or null where git could not say (planted trees in tests)
 */
export function stableUrlProblems({ publicDir, listText, base, tracked = null }) {
	const out = [];
	const listed = parseList(listText);
	if (listed.length === 0) out.push('public/stable-urls.txt names no file');
	const seen = new Set();
	for (const rel of listed) {
		if (!PLAIN.test(rel) || rel.split('/').includes('..')) {
			out.push(`${rel}: not a plain path under public/`);
			continue;
		}
		if (seen.has(rel)) out.push(`${rel}: listed twice`);
		seen.add(rel);
		let st;
		try {
			st = lstatSync(path.join(publicDir, rel));
		} catch {
			out.push(`${rel}: does not exist (a stable URL is never removed)`);
			continue;
		}
		if (!st.isFile()) out.push(`${rel}: is not a regular file`);
		else if (st.size > (rel.endsWith('.svg') ? SVG_MAX : FILE_MAX)) out.push(`${rel}: ${st.size} bytes is over its budget of ${rel.endsWith('.svg') ? SVG_MAX : FILE_MAX}`);
		if (tracked !== null && !tracked.has(rel)) out.push(`${rel}: is not a file git tracks under exactly that name (a rename that changes only the case is a removal)`);
	}
	let present = [];
	try {
		present = readdirSync(path.join(publicDir, README_DIR)).map((n) => README_DIR + n);
	} catch {
		out.push(`${README_DIR} does not exist`);
	}
	for (const rel of present) if (!seen.has(rel)) out.push(`${rel}: is in public/${README_DIR} but not in the list (add it in review)`);
	if (base === null || base === undefined) out.push("the base of this change could not be read, so the removal of a stable URL could not be checked");
	else if (!base.none) {
		for (const rel of new Set([...base.listed, ...base.readme])) {
			if (!seen.has(rel)) out.push(`${rel}: is listed (or a file of ${README_DIR}) at the base but no longer listed (a stable URL is never removed or renamed)`);
		}
	}
	return out;
}

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
const ok = (root, args) => { try { git(root, args); return true; } catch { return false; } };
const trim = (v) => v.trim();

/**
 * The commit the list is compared with, as check-media-growth.sh names its base: the last commit on the first-parent line
 * that held ORKSTACK_REF and moved its (trimmed) value; for a commit that itself moves it, the last one before it; a
 * repository of one commit has none ('none'); null where git cannot say (a shallow clone cannot; neither can an unrelated root commit).
 * Residual, documented and not checked: a file added after the pin and deleted again in HEAD^1, a HEAD unrelated to the base's line, and a push that rebases the branch past the pin.
 */
export function baseCommit(root) {
	try {
		if (git(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true') return null;
		if (!ok(root, ['rev-parse', '--verify', '-q', 'HEAD^1'])) {
			// HEAD has no parent: there is no base only where the repository holds this one commit. A root commit that is not alone
			// (an orphan branch, a graft that cut the history) is an unrelated history, whose list nothing can be compared with: unreadable, so a problem.
			return Number(git(root, ['rev-list', '--count', '--all']).trim()) === 1 ? 'none' : null;
		}
		const pinAt = (c) => { try { return trim(git(root, ['show', `${c}:ORKSTACK_REF`])); } catch { return ''; } };
		const holds = (c) => ok(root, ['cat-file', '-e', `${c}:ORKSTACK_REF`]);
		const holderPin = (c) => {
			for (const h of git(root, ['rev-list', '--first-parent', c]).split('\n').filter(Boolean)) if (holds(h)) return pinAt(h);
			return null;
		};
		const lastMove = (from) => {
			for (const c of git(root, ['log', '--first-parent', '--format=%H', from, '--', 'ORKSTACK_REF']).split('\n').filter(Boolean)) {
				if (!holds(c)) continue;
				if (!ok(root, ['rev-parse', '--verify', '-q', `${c}^1`])) return c;
				const prev = holderPin(`${c}^1`);
				if (prev === null || pinAt(c) !== prev) return c;
			}
			return '';
		};
		const prev = holderPin('HEAD^1');
		if (prev === null || pinAt('HEAD') !== prev) return lastMove('HEAD^1') || 'HEAD^1';
		return lastMove('HEAD') || 'HEAD^1';
	} catch {
		return null;
	}
}

/** What the list and public/media/readme/ held at commit `c`: {listed, readme}; throws where git cannot say. */
function stateAt(root, c) {
	let text = '';
	try { text = git(root, ['show', `${c}:public/stable-urls.txt`]); } catch { /* the list did not exist yet */ }
	const readme = git(root, ['ls-tree', '-r', '--name-only', c, '--', `public/${README_DIR}`]).split('\n').filter(Boolean).map((n) => n.replace(/^public\//, ''));
	return { listed: parseList(text), readme };
}

/**
 * What the base held: {listed, readme}, {none: true}, or null where git cannot say. The base is the UNION of two
 * commits: the last pin move (baseCommit) and HEAD's first parent. The first alone would miss a URL added after the
 * last pin move and then deleted and de-listed in the latest commit; the second alone would miss one removed two
 * commits ago. In a pull request's merge checkout HEAD^1 is the target branch's tip.
 */
export function baseState(root) {
	const c = baseCommit(root);
	if (c === null) return null;
	if (c === 'none') return { none: true };
	try {
		const states = [...new Set([c, 'HEAD^1'])].map((x) => stateAt(root, x));
		return { listed: states.flatMap((x) => x.listed), readme: states.flatMap((x) => x.readme) };
	} catch {
		return null;
	}
}

/** The names under public/ git knows (tracked, or untracked and not ignored), case exactly; null where git cannot say. */
export function trackedPublic(root) {
	try {
		const names = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'public']).split('\0').filter(Boolean);
		return new Set(names.map((n) => n.replace(/^public\//, '')));
	} catch {
		return null;
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
	const publicDir = path.join(root, 'public');
	const tracked = trackedPublic(root);
	const problems = stableUrlProblems({ publicDir, listText: readFileSync(path.join(publicDir, 'stable-urls.txt'), 'utf8'), base: baseState(root), tracked: tracked ?? new Set() });
	if (problems.length > 0) {
		console.error(`check-stable-urls: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join('\n')}`);
		process.exit(1);
	}
	console.log(`check-stable-urls: ${parseList(readFileSync(path.join(publicDir, 'stable-urls.txt'), 'utf8')).length} stable URLs hold`);
}
