// Every file name the repository holds is plain: tracked files, and untracked
// files git does not ignore, may only use [A-Za-z0-9._/@+-], with no segment
// starting with "-". A name with a newline, a space, a quote, `$(`, a backtick,
// a `;` or a control character can forge a record in a script that reads a
// listing line by line, or be misread by a shell or a workflow command; no file
// the site needs has one, so none is allowed in. Run first by `bun run check`.
//   node scripts/check-paths.mjs        from anywhere in the work tree
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ALLOWED = /^[A-Za-z0-9._/@+-]+$/;

/** A name as a reader may see it: every character outside printable ASCII shown as \u{…}. */
const show = (s) => s.replace(/[^ -~]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

/** Problems with a list of repository-relative paths, each "<shown path>: <why>". */
export function pathProblems(paths) {
	const out = [];
	for (const p of paths) {
		if (/[\u0000-\u001f\u007f-\u009f]/.test(p)) out.push(`${show(p)}: a control character (newline, tab, escape ...) in the name`);
		else if (!ALLOWED.test(p)) out.push(`${show(p)}: a character not in [A-Za-z0-9._/@+-]`);
		else if (p.split('/').some((seg) => seg.startsWith('-'))) out.push(`${show(p)}: a path segment starts with "-"`);
	}
	return out;
}

/** content/ holds markdown pages, and one data file the sync reads. */
const CONTENT_DATA = new Set(['content/configuration/accepts.yaml']);

/** Problems with where files sit: content/** may hold only .md pages and the one data file. */
export function contentProblems(paths) {
	return paths
		.filter((p) => p.startsWith('content/') && !p.endsWith('.md') && !CONTENT_DATA.has(p))
		.map((p) => `${show(p)}: content/ holds .md pages and ${[...CONTENT_DATA].join(', ')} only`);
}

/**
 * Problems with what a listed path is: a symbolic link (tracked or not) and a
 * gitlink (a submodule) are refused: the sync reads files, and a link or a
 * submodule reads from somewhere else. `entries` is [{path, mode}] with the
 * git mode for tracked files; `top` is the work tree for the lstat.
 */
export function kindProblems(entries, top) {
	const out = [];
	for (const { path: p, mode } of entries) {
		if (mode === '120000') out.push(`${show(p)}: a tracked symbolic link`);
		else if (mode === '160000') out.push(`${show(p)}: a gitlink (a submodule)`);
		else if (top) {
			try {
				if (lstatSync(path.join(top, p)).isSymbolicLink()) out.push(`${show(p)}: a symbolic link`);
			} catch {
				// listed and gone (deleted, not yet staged): nothing to read
			}
		}
	}
	return out;
}

/** [{path, mode}] of what git lists under the work tree of `cwd`, with the tracked file's mode. */
export function listedEntries(cwd) {
	const top = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
	const staged = execFileSync('git', ['-C', top, 'ls-files', '-s', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 });
	const modes = new Map();
	for (const rec of staged.split('\0').filter(Boolean)) {
		const tab = rec.indexOf('\t');
		modes.set(rec.slice(tab + 1), rec.slice(0, tab).split(' ')[0]);
	}
	const entries = listedPaths(cwd).map((p) => ({ path: p, mode: modes.get(p) ?? null }));
	return { top, entries };
}

/** The paths git lists under the work tree of `cwd`: tracked, and untracked and not ignored. */
export function listedPaths(cwd) {
	const top = execFileSync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
	const out = execFileSync('git', ['-C', top, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 1 << 28 });
	return [...new Set(out.split('\0').filter(Boolean))];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { top, entries } = listedEntries(process.cwd());
	const paths = entries.map((e) => e.path);
	const problems = [...pathProblems(paths), ...contentProblems(paths), ...kindProblems(entries, top)];
	if (problems.length) {
		console.error(`check-paths: ${problems.length} path(s) the repository may not hold\n  ${problems.join('\n  ')}`);
		process.exit(1);
	}
	console.log(`check-paths: ${paths.length} paths, all plain`);
}
