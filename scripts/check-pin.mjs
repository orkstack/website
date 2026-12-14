// A pinned build (ORKSTACK_REF, ORKSTACK_SHA) is built against the commit its
// tag names: the checkout's HEAD and refs/tags/<ref> must both be ORKSTACK_SHA,
// so a moved tag, a checkout left on another commit or a wrong sha in the
// workflow cannot publish docs of one release as another's.
//   node scripts/check-pin.mjs        (reads ORKSTACK_REF, ORKSTACK_SHA, ORKSTACK_DIR)
// With no pin (the next build) it says so and exits 0.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readPin } from '../site.config.mjs';

const defaultRun = (file, args) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * Checks the checkout at `dir` against the pin. Returns { ref, sha } when it
 * agrees, null when there is no pin, and throws, naming both commits, when it
 * does not. `run(file, args)` is git's runner (argument arrays, no shell); the
 * ref is a validated vX.Y.Z tag and the sha 40 hex digits before it runs.
 */
export function verifyPin({ ref, sha, dir, run = defaultRun }) {
	const pin = readPin({ ORKSTACK_REF: ref ?? '', ORKSTACK_SHA: sha ?? '' });
	if (!pin) return null;
	const rev = (what) => {
		try {
			return run('git', ['-C', dir, 'rev-parse', what]).trim();
		} catch (e) {
			throw new Error(`cannot resolve ${what} in ${dir}: ${String(e.stderr || e.message).trim()}`);
		}
	};
	const head = rev('HEAD');
	if (head !== pin.sha) throw new Error(`the checkout's HEAD is ${head}, not ORKSTACK_SHA ${pin.sha}`);
	const tag = rev(`refs/tags/${pin.ref}^{commit}`);
	if (tag !== pin.sha) throw new Error(`the tag ${pin.ref} is ${tag}, not ORKSTACK_SHA ${pin.sha}`);
	// The commit is the right one; the files must be too: a changed or added file
	// would be documented as the release's. (Ignored files are not listed.)
	let dirty;
	try {
		dirty = run('git', ['-C', dir, 'status', '--porcelain', '--untracked-files=all', '--ignored']).trim();
	} catch (e) {
		throw new Error(`cannot read the state of ${dir}: ${String(e.stderr || e.message).trim()}`);
	}
	if (dirty) throw new Error(`the checkout at ${dir} is not clean: ${dirty.split('\n').slice(0, 5).join('; ')}`);
	return pin;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const ref = process.env.ORKSTACK_REF;
		const sha = process.env.ORKSTACK_SHA;
		if (!ref && !sha) {
			console.log('next build: no pin');
		} else {
			const dir = process.env.ORKSTACK_DIR;
			if (!dir) throw new Error('ORKSTACK_DIR is required: the absolute path of the orkstack checkout this site is built against');
			if (!path.isAbsolute(dir)) throw new Error(`ORKSTACK_DIR must be an absolute path, got ${JSON.stringify(dir)}`);
			const pin = verifyPin({ ref, sha, dir });
			console.log(`check-pin: ${dir} is ${pin.ref} (${pin.sha})`);
		}
	} catch (e) {
		console.error(`check-pin: ${e.message}`);
		process.exit(1);
	}
}
