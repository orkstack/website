// public/stable-urls.txt: the files other repositories link to stay, under the same names (scripts/check-stable-urls.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { stableUrlProblems, parseList, baseCommit, baseState, trackedPublic, SVG_MAX, FILE_MAX } from '../scripts/check-stable-urls.mjs';
import { siteRoot } from '../scripts/roots.mjs';

const real = path.join(siteRoot, 'public');
const list = readFileSync(path.join(real, 'stable-urls.txt'), 'utf8');

test('the real list holds: every file exists, is regular and fits, the readme folder is all listed, and HEAD loses none', () => {
	const base = baseState(siteRoot);
	assert.notEqual(base, null, 'git can name the base (this check is not skipped where it cannot)');
	const tracked = trackedPublic(siteRoot);
	assert.notEqual(tracked, null);
	assert.deepEqual(stableUrlProblems({ publicDir: real, listText: list, base, tracked }), []);
});

test('the list names the ten files the guide and the README link to, and the four readme recordings', () => {
	const names = new Set(parseList(list));
	for (const v of ['orkflow', 'run-live', 'fanout', 'run-finished']) for (const m of ['light', 'dark']) assert.ok(names.has(`media/ui-${v}-${m}-2x.webp`), v);
	for (const m of ['light', 'dark']) assert.ok(names.has(`logo/mark-colour-${m}.svg`));
	assert.equal([...names].filter((n) => n.startsWith('media/readme/')).length, 4);
});

const plant = (t, files, listText, extra = {}) => {
	const dir = mkdtempSync(path.join(tmpdir(), 'stable-'));
	for (const [rel, size] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
		writeFileSync(path.join(dir, rel), Buffer.alloc(size, 1));
	}
	for (const [rel, to] of Object.entries(extra)) symlinkSync(to, path.join(dir, rel));
	return dir;
};

test('the check bites: a missing file, a link, a file over budget, an unlisted readme file, a file HEAD has that is gone, an odd path', (t) => {
	const dir = plant(t, { 'media/readme/a.gif': 10, 'logo/m.svg': 10, 'media/big.webp': FILE_MAX + 1, 'logo/fat.svg': SVG_MAX + 1, 'media/readme/new.gif': 5 }, '', { 'logo/link.svg': path.join(real, 'logo/mark-colour-dark.svg') });
	const run = (listText, readme = ['media/readme/a.gif']) => stableUrlProblems({ publicDir: dir, listText, base: { listed: [], readme } }).join('\n');
	assert.deepEqual(stableUrlProblems({ publicDir: dir, listText: 'media/readme/a.gif\nmedia/readme/new.gif\nlogo/m.svg\n', base: { listed: [], readme: ['media/readme/a.gif'] } }), []);
	assert.match(run('media/readme/a.gif\nmedia/readme/new.gif\nmedia/gone.webp'), /media\/gone\.webp: does not exist/);
	assert.match(run('media/readme/a.gif\nmedia/readme/new.gif\nlogo/link.svg'), /logo\/link\.svg: is not a regular file/);
	assert.match(run('media/readme/a.gif\nmedia/readme/new.gif\nmedia/big.webp'), /media\/big\.webp: \d+ bytes is over its budget of 3145728/);
	assert.match(run('media/readme/a.gif\nmedia/readme/new.gif\nlogo/fat.svg'), /logo\/fat\.svg: \d+ bytes is over its budget of 65536/);
	assert.match(run('media/readme/a.gif'), /media\/readme\/new\.gif: is in public\/media\/readme\/ but not in the list/);
	assert.match(run('media/readme/new.gif', ['media/readme/a.gif']), /media\/readme\/a\.gif: is listed \(or a file of media\/readme\/\) at the base but no longer listed/);
	assert.match(run('media/readme/a.gif\nmedia/readme/new.gif\n../x.png\n/abs.png\nmedia/readme/a.gif'), /\.\.\/x\.png: not a plain path[\s\S]*\/abs\.png: not a plain path[\s\S]*media\/readme\/a\.gif: listed twice/);
	assert.match(run(''), /names no file/);
	assert.match(stableUrlProblems({ publicDir: dir, listText: 'media/readme/a.gif\nmedia/readme/new.gif\n', base: null }).join('\n'), /base of this change could not be read/);
	assert.deepEqual(parseList('# c\n\n a/b.png \n#x\nc.svg\n'), ['a/b.png', 'c.svg']);
});

// ------------------------------------------------------------ round 8: the list is held against the base, not HEAD
// A real git repository (git is the thing under test; nothing is stood in for it).

const G = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
function repo() {
	const dir = mkdtempSync(path.join(tmpdir(), 'stable-git-'));
	G(dir, 'init', '-q', '-b', 'main');
	const put = (rel, body = 'x') => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), body); };
	const commit = (msg) => { G(dir, 'add', '-A'); G(dir, 'commit', '-q', '-m', msg); };
	const files = ['media/ui-orkflow-light-2x.webp', 'logo/mark-colour-light.svg', 'media/readme/a.gif'];
	for (const f of files) put(`public/${f}`);
	put('public/stable-urls.txt', `${files.join('\n')}\n`);
	put('ORKSTACK_REF', 'v1\n');
	commit('seed');
	return { dir, put, commit, files, problems: () => stableUrlProblems({ publicDir: path.join(dir, 'public'), listText: readFileSync(path.join(dir, 'public/stable-urls.txt'), 'utf8'), base: baseState(dir), tracked: trackedPublic(dir) }) };
}

test('round 8: a repository with one commit has no base: only the removal part is skipped, the list is still held to the tree', () => {
	const r = repo();
	assert.equal(baseCommit(r.dir), 'none');
	assert.deepEqual(r.problems(), []);
	writeFileSync(path.join(r.dir, 'public/stable-urls.txt'), 'media/ui-orkflow-light-2x.webp\nmedia/gone.webp\n');
	assert.match(r.problems().join('\n'), /media\/gone\.webp: does not exist/);
});

test('round 8: removals committed earlier are found, because the base is the last pin move and not HEAD', () => {
	const survivors = {
		'a guide webp deleted and delisted': (r) => { r.put('public/stable-urls.txt', 'logo/mark-colour-light.svg\nmedia/readme/a.gif\n'); execFileSync('git', ['-C', r.dir, 'rm', '-q', 'public/media/ui-orkflow-light-2x.webp']); },
		'a logo renamed and its list line changed': (r) => { execFileSync('git', ['-C', r.dir, 'mv', 'public/logo/mark-colour-light.svg', 'public/logo/mark-light.svg']); r.put('public/stable-urls.txt', 'media/ui-orkflow-light-2x.webp\nlogo/mark-light.svg\nmedia/readme/a.gif\n'); },
		'a readme recording renamed': (r) => { execFileSync('git', ['-C', r.dir, 'mv', 'public/media/readme/a.gif', 'public/media/readme/b.gif']); r.put('public/stable-urls.txt', 'media/ui-orkflow-light-2x.webp\nlogo/mark-colour-light.svg\nmedia/readme/b.gif\n'); },
		'a readme recording kept in the tree and de-listed': (r) => { r.put('public/stable-urls.txt', 'media/ui-orkflow-light-2x.webp\nlogo/mark-colour-light.svg\n'); },
	};
	for (const [name, change] of Object.entries(survivors)) {
		const r = repo();
		change(r);
		r.commit(name);
		// Two more commits on top, so HEAD^1 alone is clean: the base is the seed, not the parent.
		r.put('README.md', 'a'); r.commit('later 1');
		r.put('README.md', 'b'); r.commit('later 2');
		assert.notEqual(r.problems().length, 0, `not refused: ${name}`);
		assert.match(r.problems().join('\n'), /no longer listed|does not exist|not in the list/, name);
	}
});

test('round 8: moving the pin starts a new base, and a change that keeps the list is clean', () => {
	const r = repo();
	r.put('public/media/readme/c.gif'); r.put('public/stable-urls.txt', `${r.files.join('\n')}\nmedia/readme/c.gif\n`); r.commit('adds a stable URL');
	r.put('README.md', 'a'); r.commit('later');
	assert.deepEqual(r.problems(), []);
	// Another file listed does not matter; a pin move makes the commit before it the base, which holds the new URL.
	r.put('ORKSTACK_REF', 'v2\n'); r.commit('re-pin');
	assert.deepEqual(r.problems(), []);
	assert.equal(baseCommit(r.dir).length, 40);
});

test('round 8: a case-only rename is a removal, even where the disk would read it as the same file', () => {
	const r = repo();
	execFileSync('git', ['-C', r.dir, 'mv', 'public/logo/mark-colour-light.svg', 'public/logo/Mark-colour-light.svg']);
	r.commit('case');
	// The list still says the old case: on a case-insensitive disk lstat would find it; the tracked names do not.
	const tracked = trackedPublic(r.dir);
	assert.ok(!tracked.has('logo/mark-colour-light.svg') && tracked.has('logo/Mark-colour-light.svg'));
	assert.match(r.problems().join('\n'), /logo\/mark-colour-light\.svg: (?:does not exist|is not a file git tracks under exactly that name)/);
	// The same check with a disk that finds the old name (planted, so the case cannot hide it).
	const dir = plant(t => t, { 'logo/Mark.svg': 3 }, '');
	assert.match(stableUrlProblems({ publicDir: dir, listText: 'logo/Mark.svg\n', base: { none: true }, tracked: new Set(['logo/mark.svg']) }).join('\n'), /not a file git tracks under exactly that name/);
});

test('round 8: a shallow clone cannot name the base and is a problem, not a pass', () => {
	const r = repo();
	r.put('README.md', 'a'); r.commit('later');
	const clone = mkdtempSync(path.join(tmpdir(), 'stable-shallow-'));
	execFileSync('git', ['clone', '-q', '--depth', '1', `file://${r.dir}`, clone], { stdio: 'ignore' });
	assert.equal(baseCommit(clone), null);
	assert.equal(baseState(clone), null);
});

test('round 8: a public/ with no media/readme/ is a problem of its own', () => {
	const dir = plant(null, { 'logo/m.svg': 3 }, '');
	assert.match(stableUrlProblems({ publicDir: dir, listText: 'logo/m.svg\n', base: { none: true } }).join('\n'), /media\/readme\/ does not exist/);
});

// ------------------------------------------------------------ round 10: the union of the bases, the base computation, fail-closed paths

test('round 10: a URL added after the last pin move and removed in the latest commit is found through HEAD^1', () => {
	const r = repo();
	r.put('public/media/ui-new-light-2x.webp'); r.put('public/stable-urls.txt', `${r.files.join('\n')}\nmedia/ui-new-light-2x.webp\n`); r.commit('adds a URL');
	execFileSync('git', ['-C', r.dir, 'rm', '-q', 'public/media/ui-new-light-2x.webp']); r.put('public/stable-urls.txt', `${r.files.join('\n')}\n`); r.commit('removes it');
	assert.match(r.problems().join('\n'), /media\/ui-new-light-2x\.webp: is listed .* at the base but no longer listed/);
});

test('round 10: a re-pin and a deletion in one commit is refused: the base is the last pin move before it', () => {
	const r = repo();
	execFileSync('git', ['-C', r.dir, 'rm', '-q', 'public/media/ui-orkflow-light-2x.webp']);
	r.put('public/stable-urls.txt', 'logo/mark-colour-light.svg\nmedia/readme/a.gif\n'); r.put('ORKSTACK_REF', 'v2\n'); r.commit('re-pin and delete');
	assert.match(r.problems().join('\n'), /ui-orkflow-light-2x\.webp: is listed .* at the base but no longer listed/);
});

test('round 10: a pin file that only changes in whitespace is no pin move, and a deleted-then-restored pin is none either', () => {
	// whitespace: c2 toggles whitespace and adds X; c3 removes X; c4 touches nothing of the pin. The base is the seed, which never had X.
	const w = repo();
	w.put('ORKSTACK_REF', '  v1  \n\n'); w.put('public/media/ui-x-light-2x.webp'); w.put('public/stable-urls.txt', `${w.files.join('\n')}\nmedia/ui-x-light-2x.webp\n`); w.commit('whitespace and X');
	execFileSync('git', ['-C', w.dir, 'rm', '-q', 'public/media/ui-x-light-2x.webp']); w.put('public/stable-urls.txt', `${w.files.join('\n')}\n`); w.commit('removes X');
	w.put('README.md', 'a'); w.commit('later');
	assert.deepEqual(w.problems(), [], 'whitespace is no pin move: the base is the seed, and X was not in it');
	// deleted and restored: c2 deletes the pin and adds X; c3 restores v1 and removes X; c4 later.
	const d = repo();
	execFileSync('git', ['-C', d.dir, 'rm', '-q', 'ORKSTACK_REF']); d.put('public/media/ui-y-light-2x.webp'); d.put('public/stable-urls.txt', `${d.files.join('\n')}\nmedia/ui-y-light-2x.webp\n`); d.commit('deletes the pin, adds Y');
	d.put('ORKSTACK_REF', 'v1\n'); execFileSync('git', ['-C', d.dir, 'rm', '-q', 'public/media/ui-y-light-2x.webp']); d.put('public/stable-urls.txt', `${d.files.join('\n')}\n`); d.commit('restores the pin, removes Y');
	d.put('README.md', 'a'); d.commit('later');
	assert.deepEqual(d.problems(), [], 'a commit without the pin file is never a base');
});

/** Run `fn` with PATH replaced by `p`. */
const withPath = (p, fn) => {
	const was = process.env.PATH;
	process.env.PATH = p;
	try { return fn(); } finally { process.env.PATH = was; }
};

test('round 10: where git cannot answer, the base, the state and the tracked names are null, never an empty or a "none" base', () => {
	const notRepo = mkdtempSync(path.join(tmpdir(), 'stable-nogit-'));
	assert.equal(baseCommit(notRepo), null);
	assert.equal(baseState(notRepo), null);
	assert.equal(trackedPublic(notRepo), null);
	const r = repo();
	r.put('README.md', 'a'); r.commit('later');
	withPath('/nonexistent', () => {
		assert.equal(baseCommit(r.dir), null);
		assert.equal(baseState(r.dir), null);
		assert.equal(trackedPublic(r.dir), null);
	});
	// A git that fails only on `ls-tree` (a fault a real git cannot be made to show here: hand-written wrapper, nothing of git is reimplemented).
	const bin = mkdtempSync(path.join(tmpdir(), 'stable-fakegit-'));
	const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
	writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = ls-tree ] && exit 1; done\nexec ${realGit} "$@"\n`, { mode: 0o755 });
	withPath(`${bin}:${process.env.PATH}`, () => {
		assert.notEqual(baseCommit(r.dir), null, 'the base itself can be named');
		assert.equal(baseState(r.dir), null, 'but its files cannot be read: not an empty base');
	});
});

test('round 10: the command fails where git cannot answer, and passes where it can', () => {
	const run = (env) => spawnSync(process.execPath, [path.join(siteRoot, 'scripts/check-stable-urls.mjs')], { encoding: 'utf8', env });
	const bad = run({ PATH: '/nonexistent' });
	assert.equal(bad.status, 1, bad.stdout + bad.stderr);
	assert.match(bad.stderr, /could not be read|not a file git tracks/);
	assert.equal(run({ PATH: process.env.PATH }).status, 0);
});

test('round 10: a re-pin commit is compared with the commit before the pin moved, not with itself: a removal made earlier in the cycle stays refused', () => {
	const r = repo();
	execFileSync('git', ['-C', r.dir, 'rm', '-q', 'public/media/ui-orkflow-light-2x.webp']);
	r.put('public/stable-urls.txt', 'logo/mark-colour-light.svg\nmedia/readme/a.gif\n'); r.commit('removes a URL');
	r.put('ORKSTACK_REF', 'v2\n'); r.commit('re-pin');
	assert.match(r.problems().join('\n'), /ui-orkflow-light-2x\.webp: is listed .* at the base but no longer listed/);
});
