// scripts/check-media-growth.sh over a planted repository: a commit that
// changes ORKSTACK_REF is the base; media added after it counts, by blob.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, copyFileSync, renameSync, existsSync } from 'node:fs';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-media-growth.sh');

function repo() {
	const dir = mkdtempSync(path.join(tmpdir(), 'media-growth-'));
	const git = (...args) =>
		execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
	git('init', '-q', '-b', 'main');
	const put = (rel, bytes) => {
		mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
		writeFileSync(path.join(dir, rel), Buffer.alloc(bytes, rel.length));
	};
	const commit = (msg) => {
		git('add', '-A');
		git('commit', '-q', '-m', msg);
	};
	return { dir, git, put, commit };
}

const run = (dir, env = {}) =>
	spawnSync('bash', [script], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });

test('media added after the pin change counts; the seed is the baseline', () => {
	const r = repo();
	writeFileSync(path.join(r.dir, 'ORKSTACK_REF'), 'v1.0.0\n');
	r.put('public/media/seed.webp', 5000);
	r.commit('seed');
	const seeded = run(r.dir, { MEDIA_BUDGET: '1000' });
	assert.equal(seeded.status, 0, seeded.stderr);
	assert.match(seeded.stdout, /\b0 bytes\b/);
	r.put('public/media/new.mp4', 800);
	r.commit('add media');
	assert.equal(run(r.dir, { MEDIA_BUDGET: '1000' }).status, 0);
	const over = run(r.dir, { MEDIA_BUDGET: '799' });
	assert.equal(over.status, 1);
	assert.match(over.stderr, /public\/media\/new\.mp4/);
});

const pin = (r, v) => writeFileSync(path.join(r.dir, 'ORKSTACK_REF'), `${v}\n`);
const over = (r, budget) => run(r.dir, { MEDIA_BUDGET: String(budget) });

test('media added during the cycle counts when the re-pin commit follows it', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	r.put('public/media/a.gif', 900);
	r.commit('add media');
	pin(r, 'v1.1.0');
	r.commit('re-pin');
	const out = over(r, 100);
	assert.equal(out.status, 1, out.stdout + out.stderr);
	assert.match(out.stderr, /900 bytes of new media/);
	assert.match(out.stderr, /public\/media\/a\.gif/);
	assert.equal(over(r, 900).status, 0);
});

test('media added in the re-pin commit itself counts', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	pin(r, 'v1.1.0');
	r.put('public/media/b.mp4', 700);
	r.commit('re-pin with media');
	const out = over(r, 100);
	assert.equal(out.status, 1);
	assert.match(out.stderr, /700 bytes of new media/);
});

test('after a release merge commit, the next cycle starts from that tree', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	r.git('checkout', '-q', '-b', 'next');
	r.put('public/media/n.webp', 600);
	r.commit('media on next');
	pin(r, 'v1.1.0');
	r.commit('re-pin on next');
	r.git('checkout', '-q', 'main');
	r.git('merge', '-q', '--no-ff', '-m', 'release', 'next');
	assert.match(over(r, 100).stderr, /600 bytes of new media/, 'the release merge counts the cycle');
	assert.equal(over(r, 600).status, 0);
	r.put('public/media/after.png', 50);
	r.commit('next cycle');
	const out = over(r, 100);
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /\b50 bytes\b/);
});

test('a pull request\'s synthetic merge counts its media, with or without a re-pin', () => {
	for (const repin of [true, false]) {
		const r = repo();
		pin(r, 'v1.0.0');
		r.commit('seed');
		r.git('checkout', '-q', '-b', 'pr');
		r.put('public/media/pr.gif', 450);
		if (repin) pin(r, 'v1.1.0');
		r.commit('pr');
		r.git('checkout', '-q', '--detach', 'main');
		r.git('merge', '-q', '--no-ff', '-m', 'synthetic merge', 'pr');
		const out = over(r, 100);
		assert.equal(out.status, 1, `repin=${repin}: ${out.stdout}${out.stderr}`);
		assert.match(out.stderr, /450 bytes of new media/);
	}
});

test('the extension match ignores case', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	r.put('public/media/Shout.PNG', 300);
	r.put('public/media/Clip.Mp4', 200);
	r.commit('upper-case media');
	const out = over(r, 100);
	assert.equal(out.status, 1);
	assert.match(out.stderr, /500 bytes of new media/);
});

test('it runs from a subdirectory of the work tree', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.put('public/media/x.png', 10);
	r.commit('seed');
	r.put('public/media/y.png', 20);
	r.commit('more');
	const out = run(path.join(r.dir, 'public', 'media'), { MEDIA_BUDGET: '1000' });
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /\b20 bytes\b/);
});

test('many offenders: the exit status stays 1 (pipefail must not turn it into 141)', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	for (let i = 0; i < 3000; i++) writeFileSync(path.join(r.dir, `${'m'.repeat(40)}-${i}.png`), String(i).padEnd(8, 'x'));
	r.commit('many');
	const out = over(r, 10);
	assert.equal(out.status, 1, `status ${out.status}: ${out.stderr.slice(-200)}`);
	assert.match(out.stderr, /over the budget of 10/);
	assert.equal(out.stderr.split('\n').filter((l) => l.startsWith('  ')).length, 20, 'only the first twenty are listed');
});

test('a file named to forge a tree record, with an arithmetic payload, runs nothing and is counted as the one file it is', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	const name = `x\n100644 blob ${'a'.repeat(40)} total[$(touch PWNED)]\tz.png`;
	writeFileSync(path.join(r.dir, name), 'twelve bytes');
	r.commit('a hostile name');
	const out = over(r, 1000);
	assert.equal(existsSync(path.join(r.dir, 'PWNED')), false, 'the payload ran');
	assert.equal(existsSync(path.join(process.cwd(), 'PWNED')), false);
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /\b12 bytes\b/, 'counted once, by its real size');
});

test('a hostile name in the listing of the over-budget report is printed with its control characters made visible', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	writeFileSync(path.join(r.dir, 'a\u001b[31mb.png'), 'twelve bytes');
	r.commit('escape');
	const out = over(r, 1);
	assert.equal(out.status, 1);
	assert.doesNotMatch(out.stderr, /\u001b/);
});

test('a rename and a copy of a known blob count nothing; a text file counts nothing', () => {
	const r = repo();
	writeFileSync(path.join(r.dir, 'ORKSTACK_REF'), 'v1.0.0\n');
	r.put('public/media/old.png', 700);
	r.commit('seed');
	renameSync(path.join(r.dir, 'public/media/old.png'), path.join(r.dir, 'public/media/renamed.png'));
	copyFileSync(path.join(r.dir, 'public/media/renamed.png'), path.join(r.dir, 'public/media/copy.png'));
	writeFileSync(path.join(r.dir, 'notes.txt'), 'x'.repeat(5000));
	r.commit('rename');
	const out = run(r.dir, { MEDIA_BUDGET: '1' });
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /\b0 bytes\b/);
});

test('a shallow clone is refused, never passed', () => {
	const r = repo();
	writeFileSync(path.join(r.dir, 'ORKSTACK_REF'), 'v1.0.0\n');
	r.commit('one');
	r.put('a.txt', 1);
	r.commit('two');
	const shallow = mkdtempSync(path.join(tmpdir(), 'media-growth-shallow-'));
	execFileSync('git', ['clone', '-q', '--depth', '1', `file://${r.dir}`, shallow]);
	const out = run(shallow);
	assert.equal(out.status, 2);
	assert.match(out.stderr, /shallow/);
});

test('a bad budget and a repository with no pin are refused', () => {
	const r = repo();
	r.put('a.txt', 1);
	r.commit('no pin');
	assert.equal(run(r.dir).status, 2);
	assert.equal(run(r.dir, { MEDIA_BUDGET: 'lots' }).status, 2);
});

// ------------------------------------------------------------ round 2

test('toggling a trailing newline or a space in ORKSTACK_REF is no pin change: the budget is not reset', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	r.put('public/media/a.gif', 900);
	r.commit('add media');
	writeFileSync(path.join(r.dir, 'ORKSTACK_REF'), 'v1.0.0'); // newline removed
	r.commit('toggle newline');
	assert.equal(over(r, 100).status, 1, 'the media still counts after a whitespace-only change to the pin');
	writeFileSync(path.join(r.dir, 'ORKSTACK_REF'), 'v1.0.0 \n');
	r.commit('toggle space');
	const out = over(r, 100);
	assert.equal(out.status, 1, out.stderr);
	assert.match(out.stderr, /900 bytes of new media/);
	// A real re-pin still counts the cycle and starts the next from itself.
	pin(r, 'v1.1.0');
	r.commit('re-pin');
	assert.equal(over(r, 100).status, 1, 'the re-pin commit still carries the cycle');
	r.put('public/media/b.gif', 50);
	r.commit('next cycle');
	const next = over(r, 100);
	assert.equal(next.status, 0, next.stderr);
	assert.match(next.stdout, /\b50 bytes\b/);
});

test('a commit that deleted the pin file is never the base; the HEAD^1 fallback holds when the file is added by HEAD', () => {
	const r = repo();
	r.put('public/media/seed.gif', 400);
	r.commit('seed without a pin');
	pin(r, 'v1.0.0');
	r.commit('add the pin');
	// HEAD added the pin itself: the parent is the baseline, so the seed media is not new.
	assert.equal(over(r, 100).status, 0, 'the pin-adding commit has the parent as its base');
	r.put('public/media/a.gif', 300);
	r.commit('media');
	require_fail(over(r, 100), /300 bytes/);
	r.git('rm', '-q', 'ORKSTACK_REF');
	r.commit('delete the pin file');
	pin(r, 'v1.0.0');
	r.commit('restore the same pin');
	// The deletion commit is skipped as a base, and the restore moved the pin from nothing: HEAD moved it, so the base is
	// the last commit that held the file and moved it.
	const out = over(r, 100);
	assert.equal(out.status, 1, out.stderr);
	assert.match(out.stderr, /300 bytes/);
});
function require_fail(res, re) {
	assert.equal(res.status, 1, res.stderr);
	assert.match(res.stderr, re);
}

test('svg and other media-looking extensions count, in any case, and the offender list holds no empty line', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	for (const [name, n] of [['a.svg', 120], ['b.WEBM', 130], ['c.Mp3', 140], ['d.heic', 150], ['e.txt', 5000]]) r.put(`public/media/${name}`, n);
	r.commit('media');
	const out = over(r, 100);
	assert.equal(out.status, 1, out.stderr);
	assert.match(out.stderr, /540 bytes of new media/);
	const lines = out.stderr.split('\n').filter((l) => l.startsWith('  '));
	assert.equal(lines.length, 4, out.stderr);
	for (const l of lines) assert.match(l, /^  \d+ public\/media\//);
	assert.doesNotMatch(out.stderr, /^  0 $/m);
});

test('deleting and restoring the pin, then adding more media, does not reset the budget', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	r.put('public/media/a.gif', 300);
	r.commit('media');
	r.git('rm', '-q', 'ORKSTACK_REF');
	r.commit('delete the pin file');
	pin(r, 'v1.0.0');
	r.commit('restore the same pin');
	r.put('public/media/b.gif', 200);
	r.commit('more media after the restore');
	// Both 300 (before the delete) and 200 (after the restore) count: the restore moved nothing.
	const out = over(r, 100);
	assert.equal(out.status, 1, out.stderr);
	assert.match(out.stderr, /500 bytes of new media/);
});

test('deleting the pin and restoring a DIFFERENT value is a re-pin: the cycle starts there', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	r.put('public/media/a.gif', 300);
	r.commit('media');
	r.git('rm', '-q', 'ORKSTACK_REF');
	r.commit('delete the pin file');
	pin(r, 'v1.1.0');
	r.commit('restore with a new pin');
	r.put('public/media/b.gif', 200);
	r.commit('more media after the re-pin');
	const out = over(r, 100);
	assert.equal(out.status, 1, out.stderr);
	// The re-pin commit is the base for the next cycle, and holds a.gif: only b.gif is new.
	assert.match(out.stderr, /200 bytes of new media/);
});

test('the offender lines are tab-delimited: a path of leading spaces or digits is printed whole', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	r.put('public/media/ 12 odd name.gif', 150);
	r.put('public/media/plain.gif', 160);
	r.commit('media');
	const out = over(r, 100);
	assert.equal(out.status, 1, out.stderr);
	assert.match(out.stderr, /^  160 public\/media\/plain\.gif$/m);
	assert.match(out.stderr, /^  150 public\/media\/ 12 odd name\.gif$/m);
});

test('a pin that goes back (v1 -> v2 -> v1) moves the pin: media of the v2 cycle counts, the window does not reset to v1', () => {
	const r = repo();
	pin(r, 'v1.0.0');
	r.commit('seed');
	pin(r, 'v2.0.0');
	r.put('public/media/a.gif', 300);
	r.commit('v2 with media');
	r.put('public/media/b.gif', 200);
	r.commit('more media in the v2 cycle');
	pin(r, 'v1.0.0');
	r.commit('back to v1');
	const out = over(r, 100);
	assert.equal(out.status, 1, out.stderr);
	// The reversing commit moves the pin; its base is the commit that introduced v2, which already holds a.gif: only b.gif counts.
	assert.match(out.stderr, /200 bytes of new media/);
});
