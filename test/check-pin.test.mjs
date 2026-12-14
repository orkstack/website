// A pinned build must be built against the commit its tag names: the
// checkout's HEAD and the tag must both be ORKSTACK_SHA. Pure function on a
// stubbed git, then the CLI on a real temporary repository with a tag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPin } from '../scripts/check-pin.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-pin.mjs');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

/** A stub git: answers by the rev-parse argument, recording each call. */
const stub = (answers) => {
	const calls = [];
	const run = (file, args) => {
		calls.push([file, ...args]);
		if (args.includes('status')) return answers.status ?? '';
		const rev = args[args.indexOf('rev-parse') + 1];
		if (!(rev in answers)) throw new Error(`fatal: bad revision '${rev}'`);
		return `${answers[rev]}\n`;
	};
	return { run, calls };
};

test('verifyPin: HEAD and the tag both at the sha pass, by argument arrays and never a shell', () => {
	const g = stub({ HEAD: A, 'refs/tags/v1.2.3^{commit}': A });
	assert.deepEqual(verifyPin({ ref: 'v1.2.3', sha: A, dir: '/ork', run: g.run }), { ref: 'v1.2.3', sha: A });
	assert.deepEqual(g.calls, [
		['git', '-C', '/ork', 'rev-parse', 'HEAD'],
		['git', '-C', '/ork', 'rev-parse', 'refs/tags/v1.2.3^{commit}'],
		['git', '-C', '/ork', 'status', '--porcelain', '--untracked-files=all', '--ignored'],
	]);
});

test('verifyPin: HEAD elsewhere is refused, naming both commits', () => {
	const g = stub({ HEAD: B, 'refs/tags/v1.2.3^{commit}': A });
	assert.throws(() => verifyPin({ ref: 'v1.2.3', sha: A, dir: '/ork', run: g.run }), new RegExp(`HEAD is ${B}.*${A}`));
});

test('verifyPin: a tag that names another commit than the sha is refused', () => {
	const g = stub({ HEAD: A, 'refs/tags/v1.2.3^{commit}': B });
	assert.throws(() => verifyPin({ ref: 'v1.2.3', sha: A, dir: '/ork', run: g.run }), new RegExp(`v1.2.3 is ${B}.*${A}`));
});

test('verifyPin: a checkout with a changed or untracked file is refused, naming it', () => {
	const g = stub({ HEAD: A, 'refs/tags/v1.2.3^{commit}': A, status: ' M docs/DEPLOY.md\n?? docs/new.md\n' });
	assert.throws(() => verifyPin({ ref: 'v1.2.3', sha: A, dir: '/ork', run: g.run }), /not clean.*docs\/DEPLOY\.md/s);
});

test('verifyPin: a tag the checkout lacks is refused', () => {
	const g = stub({ HEAD: A });
	assert.throws(() => verifyPin({ ref: 'v1.2.3', sha: A, dir: '/ork', run: g.run }), /v1\.2\.3/);
});

test('verifyPin: a ref that is not vX.Y.Z is refused before any git runs (no option or revision injection)', () => {
	for (const ref of ['main', '--output=/x', 'v1.2.3; touch x', 'v1.2.3^{tree}', 'refs/heads/x']) {
		const g = stub({});
		assert.throws(() => verifyPin({ ref, sha: A, dir: '/ork', run: g.run }), /vX\.Y\.Z/, ref);
		assert.equal(g.calls.length, 0, ref);
	}
});

test('verifyPin: a missing sha or a malformed one is refused before any git runs', () => {
	for (const sha of [undefined, '', 'abc', 'A'.repeat(40), `${A}\n`]) {
		const g = stub({});
		assert.throws(() => verifyPin({ ref: 'v1.2.3', sha, dir: '/ork', run: g.run }), /ORKSTACK_SHA/, String(sha));
		assert.equal(g.calls.length, 0);
	}
});

test('verifyPin: no ref and no sha is no pin (the next build)', () => {
	const g = stub({});
	assert.equal(verifyPin({ dir: '/ork', run: g.run }), null);
	assert.equal(g.calls.length, 0);
});

test('verifyPin: a sha without a ref is refused', () => {
	assert.throws(() => verifyPin({ sha: A, dir: '/ork', run: stub({}).run }), /without ORKSTACK_REF/);
});

// ------------------------------------------------------------ the CLI, on a real repository

const git = (dir, ...args) =>
	execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { encoding: 'utf8' }).trim();

function repoWithTag() {
	const d = mkdtempSync(path.join(tmpdir(), 'pin-repo-'));
	git(d, 'init', '-q', '-b', 'main');
	writeFileSync(path.join(d, 'f'), '1');
	git(d, 'add', 'f');
	git(d, 'commit', '-q', '-m', 'one');
	git(d, 'tag', 'v1.0.0');
	const first = git(d, 'rev-parse', 'HEAD');
	git(d, 'tag', '-a', '-m', 'annotated', 'v1.1.0');
	writeFileSync(path.join(d, 'f'), '2');
	git(d, 'commit', '-q', '-am', 'two');
	return { dir: d, first, second: git(d, 'rev-parse', 'HEAD') };
}

const cli = (env) => {
	const clean = { ...process.env };
	for (const k of ['ORKSTACK_REF', 'ORKSTACK_SHA', 'ORKSTACK_DIR']) delete clean[k];
	return spawnSync(process.execPath, [script], { env: { ...clean, ...env }, encoding: 'utf8' });
};

test('CLI: HEAD at the tagged commit passes', () => {
	const r = repoWithTag();
	git(r.dir, 'checkout', '-q', r.first);
	const out = cli({ ORKSTACK_REF: 'v1.0.0', ORKSTACK_SHA: r.first, ORKSTACK_DIR: r.dir });
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /v1\.0\.0/);
});

test('CLI: an annotated tag is peeled to its commit', () => {
	const r = repoWithTag();
	git(r.dir, 'checkout', '-q', r.first);
	const out = cli({ ORKSTACK_REF: 'v1.1.0', ORKSTACK_SHA: r.first, ORKSTACK_DIR: r.dir });
	assert.equal(out.status, 0, out.stderr);
});

test('CLI: a modified tracked file, and an untracked file, each make the checkout dirty; an ignored one does too', () => {
	const r = repoWithTag();
	git(r.dir, 'checkout', '-q', r.first);
	writeFileSync(path.join(r.dir, '.gitignore'), 'ignored.txt\n');
	git(r.dir, 'add', '.gitignore');
	git(r.dir, 'commit', '-q', '-m', 'ignore');
	const sha = git(r.dir, 'rev-parse', 'HEAD');
	git(r.dir, 'tag', 'v1.2.0');
	writeFileSync(path.join(r.dir, 'ignored.txt'), 'x');
	const env = { ORKSTACK_REF: 'v1.2.0', ORKSTACK_SHA: sha, ORKSTACK_DIR: r.dir };
	const ign = cli(env);
	assert.notEqual(ign.status, 0, 'an ignored file is read by the sync as well as a tracked one');
	assert.match(ign.stderr, /not clean.*!! ignored\.txt/s);
	rmSync(path.join(r.dir, 'ignored.txt'));
	assert.equal(cli(env).status, 0, 'a clean checkout passes');
	writeFileSync(path.join(r.dir, 'ignored.txt'), 'x');
	writeFileSync(path.join(r.dir, 'f'), 'changed');
	const mod = cli(env);
	assert.notEqual(mod.status, 0);
	assert.match(mod.stderr, /not clean.* M f/s);
	git(r.dir, 'checkout', '--', 'f');
	mkdirSync(path.join(r.dir, 'docs'));
	writeFileSync(path.join(r.dir, 'docs', 'planted.md'), 'x');
	const untracked = cli(env);
	assert.notEqual(untracked.status, 0);
	assert.match(untracked.stderr, /not clean.*\?\? docs\/planted\.md/s);
});

test('CLI: HEAD past the tag is refused although the tag is right', () => {
	const r = repoWithTag();
	const out = cli({ ORKSTACK_REF: 'v1.0.0', ORKSTACK_SHA: r.first, ORKSTACK_DIR: r.dir });
	assert.notEqual(out.status, 0);
	assert.match(out.stderr, /HEAD is/);
});

test('CLI: a sha that is not the tag commit is refused although HEAD matches it', () => {
	const r = repoWithTag();
	const out = cli({ ORKSTACK_REF: 'v1.0.0', ORKSTACK_SHA: r.second, ORKSTACK_DIR: r.dir });
	assert.notEqual(out.status, 0);
	assert.match(out.stderr, /v1\.0\.0 is/);
});

test('CLI: a ref with no sha is refused', () => {
	const r = repoWithTag();
	const out = cli({ ORKSTACK_REF: 'v1.0.0', ORKSTACK_DIR: r.dir });
	assert.notEqual(out.status, 0);
	assert.match(out.stderr, /ORKSTACK_SHA/);
});

test('CLI: no pin prints "next build: no pin" and exits 0, whatever the directory', () => {
	const out = cli({});
	assert.equal(out.status, 0, out.stderr);
	assert.equal(out.stdout.trim(), 'next build: no pin');
});

test('CLI: a pin without ORKSTACK_DIR is refused by name', () => {
	const out = cli({ ORKSTACK_REF: 'v1.0.0', ORKSTACK_SHA: A });
	assert.notEqual(out.status, 0);
	assert.match(out.stderr, /ORKSTACK_DIR is required/);
});
