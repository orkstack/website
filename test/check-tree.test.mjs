// The site's own public/ and dist/ hold regular files and directories only:
// a symlink, FIFO, socket or device there would publish (or write through to)
// something outside the tree. Planted offenders, against the walker, its CLI
// and the sync's use of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, symlinkSync, existsSync, rmSync } from 'node:fs';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findNonRegular } from '../scripts/check-tree.mjs';
import { basic, sync } from './helpers/sync-fixture.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-tree.mjs');
const tmp = () => mkdtempSync(path.join(tmpdir(), 'tree-'));

function cleanTree() {
	const d = tmp();
	mkdirSync(path.join(d, 'a/b'), { recursive: true });
	writeFileSync(path.join(d, 'a/b/f.txt'), 'x');
	writeFileSync(path.join(d, 'g.svg'), '<svg/>');
	return d;
}

test('a tree of regular files and directories has no offender', () => {
	assert.deepEqual(findNonRegular(cleanTree()), []);
});

test('a symlink to a file, to a directory and a dangling one are each reported with their path and kind', () => {
	const d = cleanTree();
	const outside = tmp();
	writeFileSync(path.join(outside, 's'), 's');
	symlinkSync(path.join(outside, 's'), path.join(d, 'a/link'));
	symlinkSync(outside, path.join(d, 'dirlink'));
	symlinkSync(path.join(outside, 'missing'), path.join(d, 'a/b/dangling'));
	const found = findNonRegular(d).sort((x, y) => x.path.localeCompare(y.path));
	assert.deepEqual(found, [
		{ path: 'a/b/dangling', kind: 'symlink' },
		{ path: 'a/link', kind: 'symlink' },
		{ path: 'dirlink', kind: 'symlink' },
	]);
});

test('a symlinked directory is not walked into', () => {
	const d = cleanTree();
	const outside = tmp();
	symlinkSync('/dev/null', path.join(outside, 'inner'));
	symlinkSync(outside, path.join(d, 'dirlink'));
	assert.deepEqual(findNonRegular(d), [{ path: 'dirlink', kind: 'symlink' }]);
});

test('a FIFO is reported', () => {
	const d = cleanTree();
	execFileSync('mkfifo', [path.join(d, 'a/pipe')]);
	assert.deepEqual(findNonRegular(d), [{ path: 'a/pipe', kind: 'fifo' }]);
});

test('a socket is reported', async () => {
	const d = cleanTree();
	const server = net.createServer();
	await new Promise((resolve) => server.listen(path.join(d, 'sock'), resolve));
	try {
		assert.deepEqual(findNonRegular(d), [{ path: 'sock', kind: 'socket' }]);
	} finally {
		server.close();
	}
});

test('a device is reported', () => {
	// A bind mount or mknod needs root; the walker classifies by lstat, so test the classifier on /dev/null.
	assert.deepEqual(findNonRegular('/dev', { only: 'null' }), [{ path: 'null', kind: 'device' }]);
});

test('the root itself being a link is refused', () => {
	const d = cleanTree();
	const l = path.join(tmp(), 'root-link');
	symlinkSync(d, l);
	assert.deepEqual(findNonRegular(l), [{ path: '.', kind: 'symlink' }]);
});

test('CLI: exit 0 on clean trees; non-zero naming each offender across several directories', () => {
	const ok = cleanTree();
	const bad = cleanTree();
	symlinkSync('/etc/passwd', path.join(bad, 'a/evil'));
	const good = spawnSync(process.execPath, [script, ok], { encoding: 'utf8' });
	assert.equal(good.status, 0, good.stderr);
	const r = spawnSync(process.execPath, [script, ok, bad], { encoding: 'utf8' });
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, new RegExp(`${bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*a/evil.*symlink|a/evil.*symlink`));
});

test('CLI: no directory given, or one that does not exist, fails', () => {
	assert.notEqual(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status, 0);
	const r = spawnSync(process.execPath, [script, path.join(tmp(), 'nope')], { encoding: 'utf8' });
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /does not exist/);
});

test('sync refuses a symlink in public/ before it writes anything there', () => {
	const t = basic();
	mkdirSync(path.join(t.site, 'public'), { recursive: true });
	const victim = path.join(tmp(), 'victim.svg');
	writeFileSync(victim, 'ORIGINAL');
	// favicon.svg is written by the sync: a link there would carry the write out of the tree.
	symlinkSync(victim, path.join(t.site, 'public/favicon.svg'));
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /public\/favicon\.svg.*symlink|symlink.*public\/favicon\.svg/);
	assert.equal(existsSync(path.join(t.site, 'public/captions')), false, 'something was written to public/ first');
	assert.equal(execFileSync('cat', [victim], { encoding: 'utf8' }), 'ORIGINAL');
});

test('sync passes with a clean public/', () => {
	const t = basic();
	mkdirSync(path.join(t.site, 'public/logo'), { recursive: true });
	writeFileSync(path.join(t.site, 'public/logo/m.svg'), '<svg/>');
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
});

test('sync refuses a public/ that is itself a symlink, dangling or not', () => {
	for (const target of [path.join(tmp(), 'nowhere'), tmp()]) {
		const t = basic();
		symlinkSync(target, path.join(t.site, 'public'));
		const r = sync(t);
		assert.notEqual(r.status, 0, target);
		assert.match(r.stderr, /public: symlink, not a regular file or directory/);
	}
});

test('sync refuses a link, dangling or not, at or inside the directories it writes into, as at public/', () => {
	for (const dir of ['src/content/docs', 'src/styles/generated']) {
		for (const inside of [false, true]) {
			const t = basic();
			const outside = tmp();
			const at = path.join(t.site, dir);
			if (inside) {
				mkdirSync(at, { recursive: true });
				symlinkSync(path.join(outside, 'nowhere'), path.join(at, 'link.md'));
			} else {
				mkdirSync(path.dirname(at), { recursive: true });
				rmSync(at, { recursive: true, force: true });
				symlinkSync(path.join(outside, 'nowhere'), at);
			}
			const r = sync(t);
			assert.notEqual(r.status, 0, `${dir} inside=${inside}`);
			assert.match(r.stderr, new RegExp(`${dir.replace(/\//g, '\\/')}(/link\\.md)?: symlink, not a regular file or directory`), `${dir} inside=${inside}: ${r.stderr}`);
			assert.equal(existsSync(path.join(outside, 'nowhere')), false, 'nothing was written through the link');
		}
	}
});
