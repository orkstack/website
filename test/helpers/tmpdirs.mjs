// mkdtempSync for tests, with cleanup: every directory it makes is removed when
// the test process exits (node --test runs each file in a process of its own),
// so a full run leaves TMPDIR as it found it. Same signature as node:fs's.
import { mkdtempSync as make, rmSync } from 'node:fs';

const made = [];
function cleanup() {
	for (const d of made.splice(0)) {
		try {
			rmSync(d, { recursive: true, force: true });
		} catch {
			// best effort: a directory a test made unreadable is the test's to say
		}
	}
}
process.on('exit', cleanup);
// A process ended by a signal (the runner's timeout, a Ctrl-C, a CI cancel) does not run 'exit' handlers: remove the
// directories this process made, then raise the signal again so it still ends by it. Only this process's own directories
// are ever removed, never another session's.
for (const sig of ['SIGTERM', 'SIGINT']) {
	process.once(sig, () => {
		cleanup();
		process.kill(process.pid, sig);
	});
}

export function mkdtempSync(prefix, options) {
	const d = make(prefix, options);
	made.push(d);
	return d;
}
