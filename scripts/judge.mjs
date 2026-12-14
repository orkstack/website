// Judging HTML in a thread that is thrown away every few calls.
//
// jsdom keeps the documents it parses alive after the window that made them is closed (measured: about 1 to
// 1.5 MB for a page, and 3000 calls with the windows recycled in process still ran out of memory), so no amount
// of recycling inside a process bounds it. A thread's heap is freed when the thread ends, so the checks that
// judge many pages (the sync's per-page judgement, the dist check's region pass) ask a worker thread, which is
// terminated and started again every few hundred calls or a few megabytes of HTML (measured on the built site: a worker's memory is the same at 8 MB as at 100 MB, so the limit is a safety net and a page does not restart it). A call is synchronous (the caller blocks on a shared
// flag and reads the answer from a message port), so the code that asks stays as it is.
//
// It fails closed: a worker that crashes, runs out of memory or does not answer within `timeoutMs` is a named
// error, never a verdict of "clean".
//
// search-first (ecc:search-first): worker_threads is node's own; a pool library (piscina, workerpool) is
// asynchronous and would turn every sync caller into a promise chain for no gain here; child_process.fork needs the same
// handshake with a heavier process. Not used.
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';

/** A worker answers at most this many calls, or reads this many characters of HTML, before it is thrown away. */
export const RECYCLE_CALLS = 400;
export const RECYCLE_CHARS = 8_000_000;
export const TIMEOUT_MS = 120000;

const SUPERVISOR = new URL('./judge-supervisor.mjs', import.meta.url);
const WORKER = new URL('./judge-worker.mjs', import.meta.url);

let worker = null;
let script = null;
let calls = 0;
let chars = 0;
let started = 0;

/** How many workers have been started (a test reads it). */
export const workersStarted = () => started;

function start(workerScript) {
	stopJudge();
	// The supervisor (scripts/judge-supervisor.mjs) starts the judging thread and tells the caller if it dies.
	worker = new Worker(SUPERVISOR, { execArgv: [], workerData: { script: workerScript.href } });
	script = workerScript.href;
	worker.unref();
	// An error the supervisor raises outside a call shows as a flag that is never set, and the call fails at its timeout.
	worker.on('error', () => {});
	calls = 0;
	chars = 0;
	started++;
}

/** Stop the worker (the next call starts one). */
export function stopJudge() {
	if (worker) worker.terminate();
	worker = null;
	script = null;
	calls = 0;
	chars = 0;
}

/**
 * Ask the worker: `kind` is 'content' (a page's rendered HTML) or 'region' (a built page's `regionInput`, or its HTML). Returns the problems it names, and throws (naming why) whenever it
 * cannot: a page that was not judged is refused, never passed. `recycleCalls`, `recycleChars`, `timeoutMs` and
 * `workerScript` and `onPort` (called with the reply port, so a test can see it closed) are for tests.
 */
export function judge(kind, input, { recycleCalls = RECYCLE_CALLS, recycleChars = RECYCLE_CHARS, timeoutMs = TIMEOUT_MS, workerScript = WORKER, onPort } = {}) {
	if (!worker || script !== workerScript.href || calls >= recycleCalls || chars >= recycleChars) start(workerScript);
	calls++;
	chars += typeof input === 'string' ? input.length : (input?.region?.length ?? 0);
	const flag = new Int32Array(new SharedArrayBuffer(4));
	const { port1, port2 } = new MessageChannel();
	onPort?.(port1);
	worker.postMessage({ kind, html: input, flag, port: port2 }, [port2]);
	const waited = Atomics.wait(flag, 0, 0, timeoutMs);
	try {
		if (waited === 'timed-out') {
			stopJudge();
			throw new Error(`the HTML judge did not answer within ${timeoutMs} ms (it hung or ran out of memory): the page is not judged, so it is refused`);
		}
		if (Atomics.load(flag, 0) === 2) {
			stopJudge();
			throw new Error('the HTML judge ended without answering (it crashed or ran out of memory): the page is not judged, so it is refused');
		}
		const got = receiveMessageOnPort(port1);
		if (!got) throw new Error('the HTML judge answered with nothing: the page is not judged, so it is refused');
		const m = got.message;
		if (m?.error) throw new Error(`the HTML judge failed: ${m.error}`);
		if (!Array.isArray(m?.problems) || m.problems.some((p) => typeof p !== 'string')) throw new Error('the HTML judge answered with something that is not a list of problems: the page is not judged, so it is refused');
		return m.problems;
	} finally {
		port1.close();
	}
}
