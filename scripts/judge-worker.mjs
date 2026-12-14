// The body of the judging thread (scripts/judge.mjs): it answers one question at a time over a message port and
// wakes the caller, which is blocked on a shared flag. It holds every jsdom document it ever made until it is
// terminated, which is the whole reason it is a thread that is thrown away every few calls.
import { parentPort } from 'node:worker_threads';
import { contentHtmlProblems, regionProblems } from './html-sanitize.mjs';

parentPort.on('message', ({ kind, html, flag, port }) => {
	try {
		if (kind !== 'region' && kind !== 'content') throw new Error(`no such judgement: ${String(kind)}`);
		const problems = kind === 'region' ? regionProblems(html) : contentHtmlProblems(html);
		port.postMessage({ problems });
	} catch (e) {
		port.postMessage({ error: String(e?.stack ?? e).slice(0, 2000) });
	}
	Atomics.store(flag, 0, 1);
	Atomics.notify(flag, 0);
});
