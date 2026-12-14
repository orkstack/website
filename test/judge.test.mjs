// scripts/judge.mjs: HTML is judged in a worker thread that is thrown away every few hundred calls (jsdom keeps the
// documents it parses, so memory is bounded by the thread, not by anything done inside it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { judge, stopJudge, workersStarted, RECYCLE_CALLS } from '../scripts/judge.mjs';

const fixture = (name) => ({ workerScript: new URL(`./fixtures/${name}`, import.meta.url) });

const scriptUrl = new URL('../scripts/judge.mjs', import.meta.url).href;

test('a judged page gets the same answer in the worker as in process, for content and for the built page\'s region', () => {
	assert.deepEqual(judge('content', '<p>fine</p>'), []);
	assert.ok(judge('content', '<b onclick=1>x</b>').some((p) => /onclick/.test(p)));
	const page = (body) => `<!doctype html><html><body><main><div class="sl-markdown-content">${body}</div></main></body></html>`;
	assert.deepEqual(judge('region', page('<p>ok</p>')), []);
	assert.ok(judge('region', page('<div id="starlight__search">x</div>')).length > 0);
});

test('a worker that does not answer in time is a named failure, never a clean verdict', () => {
	stopJudge();
	assert.throws(() => judge('content', '<p>x</p>', { timeoutMs: 1 }), /the HTML judge did not answer within 1 ms.*refused/);
	assert.deepEqual(judge('content', '<p>x</p>'), [], 'the next call starts a new worker and works');
});

test('3000 calls are answered by a worker that is thrown away every RECYCLE_CALLS, and the process stays small', () => {
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
		import { judge, workersStarted } from ${JSON.stringify(scriptUrl)};
		let bad = 0;
		for (let i = 0; i < 3000; i++) if (judge('content', '<p>call ' + i + ' <b>x</b></p>').length > 0) bad++;
		console.log(JSON.stringify({ bad, started: workersStarted(), rss: process.resourceUsage().maxRSS * 1024, heap: process.memoryUsage().heapUsed }));
	`], { encoding: 'utf8', timeout: 240000 });
	assert.equal(r.status, 0, r.stderr);
	const { bad, started, rss, heap } = JSON.parse(r.stdout);
	assert.equal(bad, 0);
	assert.equal(started, Math.ceil(3000 / RECYCLE_CALLS), 'the worker is recycled on schedule (a mutant that never recycles starts one)');
	assert.ok(rss < 1.2 * 1024 ** 3, `${rss} bytes of peak RSS`);
	assert.ok(heap < 200 * 1024 ** 2, `${heap} bytes of heap in the caller`);
});

test('a recycled worker is a new one: calls past the limit start another', () => {
	stopJudge();
	const before = workersStarted();
	for (let i = 0; i < 5; i++) judge('content', '<p>x</p>', { recycleCalls: 2 });
	assert.equal(workersStarted() - before, 3);
});

test('a judgement that throws in the worker is a named error, not an empty list', () => {
	assert.throws(() => judge('region', 12345), /the HTML judge failed: .*(?:TypeError|Error)/s);
	assert.throws(() => judge('nonsense', '<p>x</p>'), /the HTML judge failed: .*no such judgement: nonsense/s);
	assert.throws(() => judge('content', { length: 3 }), /the HTML judge failed/);
	assert.deepEqual(judge('content', '<p>x</p>'), [], 'and the worker still answers after a failed call');
});

test('a worker that hangs is a named timeout, and the port is closed', () => {
	const t0 = Date.now();
	assert.throws(() => judge('content', '<p>x</p>', { timeoutMs: 300, ...fixture('judge-hang.mjs') }), /did not answer within 300 ms.*refused/);
	assert.ok(Date.now() - t0 < 10000);
	assert.deepEqual(judge('content', '<p>x</p>'), [], 'the next call starts a new worker');
});

test('a worker that dies is noticed at once, not at the timeout', () => {
	const t0 = Date.now();
	assert.throws(() => judge('content', '<p>x</p>', { timeoutMs: 60000, ...fixture('judge-exit.mjs') }), /ended without answering.*refused/);
	assert.ok(Date.now() - t0 < 15000, `${Date.now() - t0} ms`);
	assert.deepEqual(judge('content', '<p>x</p>'), []);
});

test('a worker that dies while idle fails the next call at once, with its long timeout never reached', () => {
	const f = fixture('judge-idle-death.mjs');
	assert.deepEqual(judge('content', '<p>x</p>', { timeoutMs: 60000, recycleCalls: 1000, ...f }), []);
	// Give the idle death time to happen: a bounded wait on a private cell, so the call below meets a dead thread.
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
	const t0 = Date.now();
	assert.throws(() => judge('content', '<p>x</p>', { timeoutMs: 60000, recycleCalls: 1000, ...f }), /ended without answering.*refused/);
	assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
	assert.deepEqual(judge('content', '<p>x</p>'), [], 'the next call starts a new worker');
});

test('an answer that is not a list of strings, an empty port and a bare message are each a named refusal', () => {
	const f = fixture('judge-malformed.mjs');
	assert.throws(() => judge('content', 'nothing', f), /answered with nothing/);
	assert.throws(() => judge('content', 'string', f), /not a list of problems/);
	assert.throws(() => judge('content', 'numbers', f), /not a list of problems/);
	assert.throws(() => judge('content', 'bare', f), /answered with nothing|not a list of problems/);
});

test('the recycle limits are exact: at the limit the worker is replaced, one short of it it is kept', () => {
	stopJudge();
	let before = workersStarted();
	for (let i = 0; i < 5; i++) judge('content', '12345', { recycleChars: 10, recycleCalls: 1000 });
	assert.equal(workersStarted() - before, 3, 'characters: restarts on the calls that find the worker at 10');
	stopJudge();
	before = workersStarted();
	for (let i = 0; i < 4; i++) judge('content', '123456789', { recycleChars: 10, recycleCalls: 1000 });
	assert.equal(workersStarted() - before, 2, 'characters: 9 then 18');
	// A region question is counted by the length of its region, not as nothing.
	stopJudge();
	before = workersStarted();
	for (let i = 0; i < 4; i++) judge('region', { region: '<p>12345</p>'.padEnd(12, ' '), outsideIds: [] }, { recycleChars: 20, recycleCalls: 1000 });
	assert.equal(workersStarted() - before, 2, 'region characters: 12 then 24 meets the limit of 20');
	stopJudge();
	before = workersStarted();
	for (let i = 0; i < 4; i++) judge('content', 'x', { recycleCalls: 3 });
	assert.equal(workersStarted() - before, 2, 'calls: three on one worker, the fourth on another');
});

test('a built page reaches the judge as its region and the ids outside it, and the answer is the same as for its HTML', async () => {
	const { regionInput, regionProblems } = await import('../scripts/html-sanitize.mjs');
	const page = (body) => `<!doctype html><html><body><header id="site-title">T</header><main><div class="sl-markdown-content">${body}</div></main></body></html>`;
	for (const body of ['<p>ok</p>', '<h2 id="site-title">x</h2>', '<div id="starlight__search"><a class="pagefind-ui__result-link" href="https://example.org/">x</a></div>']) {
		const input = regionInput(page(body));
		assert.equal(typeof input.region, 'string');
		assert.deepEqual(input.outsideIds, ['site-title']);
		assert.deepEqual(judge('region', input), regionProblems(page(body)), body);
	}
	assert.deepEqual(regionInput('<html><body><p>no region</p></body></html>'), { region: null, outsideIds: [] });
	assert.deepEqual(judge('region', { region: null, outsideIds: [] }), []);
});

test('a region question that is neither a page nor a regionInput is refused, never read as a page with nothing to judge', () => {
	for (const bad of [undefined, null, {}, { region: 5 }, { region: 5, outsideIds: [] }, { region: undefined, outsideIds: [] }, { region: '<p>x</p>' }, { region: '<p>x</p>', outsideIds: 'a' }, [], 0]) {
		assert.throws(() => judge('region', bad), /the HTML judge failed: .*(?:regionProblems|TypeError)/s, JSON.stringify(bad));
	}
});

test('round 10: the reply port is closed whatever the answer, and a worker that hung or crashed is stopped, not reused', async () => {
	const closed = (port) => new Promise((resolve, reject) => {
		port.once('close', resolve);
		setTimeout(() => reject(new Error('the reply port was not closed')), 5000).unref();
	});
	let port;
	judge('content', '<p>x</p>', { onPort: (p) => { port = p; } });
	await closed(port);
	assert.throws(() => judge('nonsense', 'x', { onPort: (p) => { port = p; } }), /no such judgement/);
	await closed(port);
	// A hung worker is stopped: the next call with the same script starts another (a kept one would be reused, and hang again).
	const hang = { ...fixture('judge-hang.mjs'), timeoutMs: 300 };
	stopJudge();
	let before = workersStarted();
	assert.throws(() => judge('content', 'x', hang), /did not answer/);
	assert.throws(() => judge('content', 'x', hang), /did not answer/);
	assert.equal(workersStarted() - before, 2, 'each call after a timeout starts its own worker');
	const exit = { ...fixture('judge-exit.mjs'), timeoutMs: 60000 };
	stopJudge();
	before = workersStarted();
	assert.throws(() => judge('content', 'x', exit), /ended without answering/);
	assert.throws(() => judge('content', 'x', exit), /ended without answering/);
	assert.equal(workersStarted() - before, 2, 'each call after a crash starts its own worker');
	stopJudge();
});
