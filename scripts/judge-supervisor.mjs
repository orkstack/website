// The thread between the caller and the judging thread (scripts/judge.mjs). The caller blocks on a shared flag and
// cannot hear its judging thread die (its own event loop is stopped), so this thread starts the judge, forwards each
// question and, when the judge ends without having answered, sets the flag to 2 so the caller fails at once and not at
// its timeout; a judge that ended while idle fails the next question the same way. A judge that answered has set the flag to 1 first, and a flag that is not 0 is never changed here.
import { Worker, parentPort, workerData } from 'node:worker_threads';

const child = new Worker(new URL(workerData.script), { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 1536 } });
let flag = null;
let dead = false; // the judge has ended: a question asked now is answered with the failure flag at once
const crashed = () => {
	dead = true;
	if (!flag) return;
	const f = flag;
	flag = null;
	if (Atomics.compareExchange(f, 0, 0, 2) === 0) Atomics.notify(f, 0);
};
child.on('error', crashed);
child.on('exit', crashed);
parentPort.on('message', (m) => {
	flag = m.flag;
	if (dead) {
		crashed();
		return;
	}
	child.postMessage(m, [m.port]);
});
