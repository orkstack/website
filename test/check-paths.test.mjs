// scripts/check-paths.mjs: no file the repository holds (tracked, or untracked
// and not ignored) may be named with a character a shell, a log line or a
// workflow could misread: the set is [A-Za-z0-9._/@+-], no segment starts with
// "-". Planted names, in a real temporary repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathProblems, listedPaths, contentProblems, kindProblems } from '../scripts/check-paths.mjs';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(here, 'scripts', 'check-paths.mjs');

test('ordinary paths pass', () => {
	assert.deepEqual(pathProblems(['a.md', 'content/how-to/x-y_z.md', '.github/CODEOWNERS', 'public/media/ui@2x+a.webp', 'scripts/a-b.mjs']), []);
});

const bad = {
	newline: ['a\nb.md', /newline|control/],
	space: ['a b.md', /not in/],
	'command substitution': ['a$(touch x).md', /not in/],
	backtick: ['a`x`.md', /not in/],
	semicolon: ['a;b.md', /not in/],
	ampersand: ['a&b.md', /not in/],
	'unicode control (U+202E)': ['a‮b.md', /not in/],
	'escape character': ['a\u001bb.md', /control/],
	'DEL': ['a\u007fb.md', /control/],
	'NUL-free tab': ['a\tb.md', /control/],
	'leading dash': ['-rf', /starts with "-"/],
	'dash segment': ['dir/-x/a.md', /starts with "-"/],
	'unicode letter': ['café.md', /not in/],
	'a quote': ["it's.md", /not in/],
	'a backslash': ['a\\b.md', /not in/],
	'a glob': ['a*.md', /not in/],
	'a dollar': ['$HOME.md', /not in/],
};
for (const [name, [file, re]] of Object.entries(bad)) {
	test(`refuses ${name}`, () => {
		const p = pathProblems([file]);
		assert.equal(p.length, 1, JSON.stringify(p));
		assert.match(p[0], re);
		assert.doesNotMatch(p[0], /[\u0000-\u001f\u007f‮]/, 'the report must not carry the raw control character');
	});
}

function repo(names) {
	const d = mkdtempSync(path.join(tmpdir(), 'paths-'));
	execFileSync('git', ['-C', d, 'init', '-q']);
	for (const n of names) {
		mkdirSync(path.dirname(path.join(d, n)), { recursive: true });
		writeFileSync(path.join(d, n), 'x');
	}
	return d;
}
const cli = (cwd) => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });

test('CLI: lists tracked and untracked-not-ignored files, and skips ignored ones', () => {
	const d = repo(['ok.md', 'a b.md', 'node_modules/x y.md']);
	writeFileSync(path.join(d, '.gitignore'), 'node_modules/\n');
	const listed = listedPaths(d);
	assert.ok(listed.includes('a b.md') && listed.includes('ok.md'));
	assert.ok(!listed.some((p) => p.startsWith('node_modules')));
});

test('CLI: a hostile untracked name fails the run and is named safely', () => {
	const d = repo(['ok.md', 'x\n100644 blob y total[$(touch PWNED)].png']);
	const r = cli(d);
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(r.stderr, /not in|newline|control/);
	assert.doesNotMatch(r.stderr, /\n100644 blob/);
});

test('CLI: a clean repository passes', () => {
	const r = cli(repo(['ok.md', 'a/b.txt']));
	assert.equal(r.status, 0, r.stderr);
});

test('CLI: runs from a subdirectory of the work tree', () => {
	const d = repo(['ok.md', 'sub/a b.md']);
	assert.equal(cli(path.join(d, 'sub')).status, 1);
});

test('the real tree passes', () => {
	const r = cli(here);
	assert.equal(r.status, 0, r.stderr);
});

// ------------------------------------------------------------ round 2: links, gitlinks, and what content/ may hold

test('a tracked symbolic link, an untracked one, and a gitlink are refused', () => {
	const d = repo(['ok.md', 'real.md']);
	symlinkSync('real.md', path.join(d, 'tracked-link.md'));
	execFileSync('git', ['-C', d, 'add', '-A']);
	symlinkSync('real.md', path.join(d, 'untracked-link.md'));
	const r = cli(d);
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(r.stderr, /tracked-link\.md: a tracked symbolic link/);
	assert.match(r.stderr, /untracked-link\.md: a symbolic link/);
	// A gitlink: a commit id staged at a path, as a submodule is.
	const g = repo(['ok.md']);
	execFileSync('git', ['-C', g, 'update-index', '--add', '--cacheinfo', '160000,1111111111111111111111111111111111111111,vendor/sub']);
	const rg = cli(g);
	assert.equal(rg.status, 1, rg.stdout + rg.stderr);
	assert.match(rg.stderr, /vendor\/sub: a gitlink \(a submodule\)/);
	assert.deepEqual(kindProblems([{ path: 'a.md', mode: '100644' }, { path: 'b.sh', mode: '100755' }], null), []);
});

test('content/ holds .md pages and accepts.yaml only', () => {
	assert.deepEqual(contentProblems(['content/a.md', 'content/how-to/b.md', 'content/configuration/accepts.yaml', 'src/x.ts']), []);
	const p = contentProblems(['content/a.html', 'content/x.svg', 'content/configuration/other.yaml', 'content/sub/accepts.yaml', 'content/run.sh']);
	assert.equal(p.length, 5, JSON.stringify(p));
	assert.match(p[0], /content\/a\.html: content\/ holds \.md pages and content\/configuration\/accepts\.yaml only/);
	const d = repo(['ok.md', 'content/page.md', 'content/evil.html']);
	const r = cli(d);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /content\/evil\.html: content\/ holds/);
});
