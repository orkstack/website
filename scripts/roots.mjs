// The two roots the site reads. SITE_DIR is the site's own tree (content,
// manifest): the repository root, the parent of scripts/, unless overridden.
// ORKSTACK_DIR is the orkstack checkout it is built against (docs,
// ui/src/tokens.css, README, examples, CHANGELOG) and is REQUIRED: there is no
// default, because a guess would build against whatever sits next door. Both
// must be absolute paths. The checkout is trusted content (it is pinned to a
// release), but no read follows a symlink out of it: every read is contained
// in its root and refuses a link in any component.
import { lstatSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function resolveRoots({ env = process.env, siteRoot = here } = {}) {
	const abs = (name, v) => {
		if (!path.isAbsolute(v)) throw new Error(`${name} must be an absolute path, got ${JSON.stringify(v)}`);
		return path.normalize(v);
	};
	const ork = env.ORKSTACK_DIR;
	if (ork === undefined || ork === '') {
		throw new Error('ORKSTACK_DIR is required: the absolute path of the orkstack checkout this site is built against');
	}
	const site = env.SITE_DIR;
	return { siteRoot: site === undefined || site === '' ? siteRoot : abs('SITE_DIR', site), orkstackRoot: abs('ORKSTACK_DIR', ork) };
}

const ORK_MODULE = 'github.com/orkstack/orkstack';

/** root + rel, refusing anything that resolves outside root. */
export function containedPath(root, rel) {
	const abs = path.resolve(root, rel);
	const back = path.relative(root, abs);
	if (back === '..' || back.startsWith('..' + path.sep) || path.isAbsolute(back)) {
		throw new Error(`${rel} is outside ${root}`);
	}
	return abs;
}

/** Refuse a symlink in any component of rel under root. */
export function assertNoSymlink(root, rel) {
	const abs = containedPath(root, rel);
	const parts = path.relative(root, abs).split(path.sep).filter(Boolean);
	let cur = root;
	for (const p of parts) {
		cur = path.join(cur, p);
		if (lstatSync(cur).isSymbolicLink()) throw new Error(`${rel}: symlink at ${path.relative(root, cur)}`);
	}
	return abs;
}

/** @returns {string} the file's text, or a Buffer when enc is null */
export function readUnder(root, rel, enc = 'utf8') {
	return readFileSync(assertNoSymlink(root, rel), enc);
}

/** The module path of a go.mod `module` line: bare, or quoted ("..." or `...`), with a trailing // comment allowed. */
function moduleOf(line) {
	const m = /^module\s+(?:"([^"\s]+)"|`([^`\s]+)`|([^\s"`/][^\s"`]*))\s*(?:\/\/.*)?$/.exec(line ?? '');
	return m ? (m[1] ?? m[2] ?? m[3]) : null;
}

/**
 * The directory is a checkout of orkstack: its go.mod's first `module` line
 * names it, and it has ui/src/tokens.css. Read through readUnder, so neither
 * may be a link.
 */
export function assertOrkstackRoot(root) {
	let mod;
	try {
		mod = String(readUnder(root, 'go.mod'));
	} catch (e) {
		throw new Error(`ORKSTACK_DIR ${root} is not an orkstack checkout: cannot read go.mod (${e.message})`);
	}
	const line = mod.split('\n').map((l) => l.trim()).find((l) => /^module\s/.test(l));
	if (moduleOf(line) !== ORK_MODULE) {
		throw new Error(`ORKSTACK_DIR ${root} is not an orkstack checkout: go.mod must declare module ${ORK_MODULE}, got ${JSON.stringify(line ?? null)}`);
	}
	try {
		readUnder(root, 'ui/src/tokens.css');
	} catch (e) {
		throw new Error(`ORKSTACK_DIR ${root} is not an orkstack checkout: cannot read ui/src/tokens.css (${e.message})`);
	}
}

export const { siteRoot, orkstackRoot } = resolveRoots();
assertOrkstackRoot(orkstackRoot);
