// A tree the site publishes (public/ before the build, dist/ after it) holds
// regular files and directories only. A symlink would publish, or write
// through to, something outside the tree; a FIFO, socket or device has no
// business there. Walks with lstat, never following a link.
//   node scripts/check-tree.mjs <dir>...   exits 1 naming every offender
import { lstatSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

function kindOf(st) {
	if (st.isSymbolicLink()) return 'symlink';
	if (st.isFIFO()) return 'fifo';
	if (st.isSocket()) return 'socket';
	if (st.isBlockDevice() || st.isCharacterDevice()) return 'device';
	return st.isFile() || st.isDirectory() ? null : 'other';
}

/**
 * Everything under root that is not a regular file or a directory:
 * [{ path (relative to root, '/'-separated), kind }]. The root itself is
 * reported (as '.') when it is a link. `only` limits the walk to one name
 * directly under root (the classifier's test on a directory it cannot plant in).
 */
export function findNonRegular(root, { only } = {}) {
	const found = [];
	const rootKind = kindOf(lstatSync(root));
	if (rootKind) return [{ path: '.', kind: rootKind }];
	const walk = (dir, rel) => {
		for (const name of readdirSync(dir).sort()) {
			if (!rel && only !== undefined && name !== only) continue;
			const abs = path.join(dir, name);
			const r = rel ? `${rel}/${name}` : name;
			const st = lstatSync(abs);
			const kind = kindOf(st);
			if (kind) found.push({ path: r, kind });
			else if (st.isDirectory()) walk(abs, r);
		}
	};
	walk(root, '');
	return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const dirs = process.argv.slice(2);
	if (dirs.length === 0) {
		console.error('usage: node scripts/check-tree.mjs <dir>...');
		process.exit(2);
	}
	const problems = [];
	for (const dir of dirs) {
		let found;
		try {
			found = findNonRegular(dir);
		} catch (e) {
			if (e.code !== 'ENOENT') throw e;
			problems.push(`${dir} does not exist`);
			continue;
		}
		for (const f of found) problems.push(`${path.join(dir, f.path)}: ${f.kind}, not a regular file or directory`);
	}
	if (problems.length) {
		console.error(`check-tree: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
		process.exit(1);
	}
	console.log(`check-tree: ${dirs.join(', ')} hold regular files and directories only`);
}
