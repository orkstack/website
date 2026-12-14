// The two roots the site reads: its own (SITE_DIR) and the orkstack checkout it
// is built against (ORKSTACK_DIR). Every read under a root is contained in it,
// and a symlink is refused, so a checkout cannot lead a read outside itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRoots, readUnder, containedPath, assertOrkstackRoot } from '../scripts/roots.mjs';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'roots-'));

test('defaults: the site is the repo root, and ORKSTACK_DIR is required', () => {
	const r = resolveRoots({ env: { ORKSTACK_DIR: '/x/ork' }, siteRoot: '/a/b/site' });
	assert.equal(r.siteRoot, '/a/b/site');
	assert.equal(r.orkstackRoot, '/x/ork');
});

test('the default site root is the repository root, the parent of scripts/', () => {
	const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
	assert.equal(resolveRoots({ env: { ORKSTACK_DIR: '/x/ork' } }).siteRoot, here);
});

test('an unset or empty ORKSTACK_DIR is refused by name: there is no parent-directory default', () => {
	assert.throws(() => resolveRoots({ env: {}, siteRoot: '/a/b/site' }), /ORKSTACK_DIR is required/);
	assert.throws(() => resolveRoots({ env: { ORKSTACK_DIR: '' }, siteRoot: '/a/b/site' }), /ORKSTACK_DIR is required/);
});

test('SITE_DIR overrides the site root', () => {
	const r = resolveRoots({ env: { ORKSTACK_DIR: '/x/ork', SITE_DIR: '/x/site' }, siteRoot: '/a/b/site' });
	assert.equal(r.orkstackRoot, '/x/ork');
	assert.equal(r.siteRoot, '/x/site');
});

const plantedOrk = ({ goMod = 'module github.com/orkstack/orkstack\n\ngo 1.27\n', tokens = true } = {}) => {
	const d = tmp();
	if (goMod !== null) writeFileSync(path.join(d, 'go.mod'), goMod);
	if (tokens) {
		mkdirSync(path.join(d, 'ui/src'), { recursive: true });
		writeFileSync(path.join(d, 'ui/src/tokens.css'), ':root {}\n');
	}
	return d;
};

test('assertOrkstackRoot accepts a checkout of orkstack', () => {
	assert.doesNotThrow(() => assertOrkstackRoot(plantedOrk()));
	assert.doesNotThrow(() => assertOrkstackRoot(plantedOrk({ goMod: '// c\n\nmodule github.com/orkstack/orkstack\n' })));
	for (const line of ['module "github.com/orkstack/orkstack"', 'module `github.com/orkstack/orkstack`', 'module github.com/orkstack/orkstack // the engine', 'module   github.com/orkstack/orkstack\t', 'module "github.com/orkstack/orkstack" // c']) {
		assert.doesNotThrow(() => assertOrkstackRoot(plantedOrk({ goMod: `${line}\n\ngo 1.27\n` })), line);
	}
});

test('assertOrkstackRoot refuses a directory that is not orkstack, naming why', () => {
	assert.throws(() => assertOrkstackRoot(plantedOrk({ goMod: null })), /go\.mod/);
	assert.throws(() => assertOrkstackRoot(plantedOrk({ goMod: 'module github.com/other/thing\n' })), /module github\.com\/orkstack\/orkstack/);
	assert.throws(() => assertOrkstackRoot(plantedOrk({ goMod: 'module github.com/orkstack/orkstack-evil\n' })), /module github\.com\/orkstack\/orkstack/);
	for (const line of ['module "github.com/other/thing"', 'module github.com/orkstack/orkstack/v2', 'module github.com/orkstack/orkstack-evil // github.com/orkstack/orkstack', 'module "github.com/orkstack/orkstack', 'module', 'modulegithub.com/orkstack/orkstack', 'module github.com/orkstack/orkstack extra']) {
		assert.throws(() => assertOrkstackRoot(plantedOrk({ goMod: `${line}\n` })), /module github\.com\/orkstack\/orkstack/, line);
	}
	assert.throws(() => assertOrkstackRoot(plantedOrk({ tokens: false })), /tokens\.css/);
});

test('assertOrkstackRoot refuses a go.mod that is a symlink', () => {
	const d = plantedOrk({ goMod: null });
	const real = path.join(tmp(), 'go.mod');
	writeFileSync(real, 'module github.com/orkstack/orkstack\n');
	symlinkSync(real, path.join(d, 'go.mod'));
	assert.throws(() => assertOrkstackRoot(d), /symlink/);
});

test('a relative override is refused', () => {
	assert.throws(() => resolveRoots({ env: { ORKSTACK_DIR: 'ork' }, siteRoot: '/a/site' }), /absolute/);
});

test('containedPath refuses a path that leaves the root', () => {
	assert.throws(() => containedPath('/r', '../etc/passwd'), /outside/);
	assert.throws(() => containedPath('/r', '/etc/passwd'), /outside/);
	assert.equal(containedPath('/r', 'a/b.md'), '/r/a/b.md');
});

test('readUnder reads a regular file', () => {
	const d = tmp();
	writeFileSync(path.join(d, 'f.txt'), 'hi');
	assert.equal(readUnder(d, 'f.txt'), 'hi');
});

test('readUnder refuses a symlink, a dangling name and a link in the middle of the path', () => {
	const d = tmp();
	const outside = tmp();
	writeFileSync(path.join(outside, 'secret'), 's');
	symlinkSync(path.join(outside, 'secret'), path.join(d, 'link'));
	mkdirSync(path.join(d, 'sub'));
	symlinkSync(outside, path.join(d, 'sub', 'dir'));
	assert.throws(() => readUnder(d, 'link'), /symlink/);
	assert.throws(() => readUnder(d, 'sub/dir/secret'), /symlink/);
	assert.throws(() => readUnder(d, 'missing'), /ENOENT/);
});
