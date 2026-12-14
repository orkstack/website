// A judging thread that never answers (test double for scripts/judge.mjs: a hung judge is a fault a real one cannot be made to show on demand).
import { parentPort } from 'node:worker_threads';
parentPort.on('message', () => {});
