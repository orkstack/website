// A judging thread that answers its first question and then ends while idle (a crash between two calls, which a real
// judge cannot be made to show on demand).
import { parentPort } from 'node:worker_threads';
parentPort.on('message', ({ flag, port }) => {
	port.postMessage({ problems: [] });
	Atomics.store(flag, 0, 1);
	Atomics.notify(flag, 0);
	setTimeout(() => process.exit(3), 20);
});
