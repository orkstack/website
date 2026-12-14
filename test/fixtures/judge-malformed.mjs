// A judging thread that answers with something that is not a list of problems; MALFORMED chooses what.
import { parentPort } from 'node:worker_threads';
parentPort.on('message', ({ html, flag, port }) => {
	if (html === 'nothing') {
		// sets the flag and posts no message
	} else if (html === 'string') port.postMessage({ problems: 'none' });
	else if (html === 'numbers') port.postMessage({ problems: [1] });
	else if (html === 'bare') port.postMessage(null);
	else if (html === 'error-is-empty-list') port.postMessage({ error: '', problems: [] });
	Atomics.store(flag, 0, 1);
	Atomics.notify(flag, 0);
});
