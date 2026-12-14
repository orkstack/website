// A judging thread that ends the moment it is asked (a crash a real judge cannot be made to show on demand).
import { parentPort } from 'node:worker_threads';
parentPort.on('message', () => process.exit(3));
