// media/*: nothing of the environment (ORKSTACK_DIR, a path) is interpolated into
// code a shell hands to node, and the tools the scripts run are checked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { site, siteRoot, tracked } from './helpers/roots.mjs';

const files = () => tracked(siteRoot, 'media').filter((f) => /\.(sh|mjs|ts)$/.test(f));

test('no media script builds JavaScript for `node -p`/`node -e` from a shell variable', () => {
	const offenders = [];
	for (const f of files()) {
		site(f).split('\n').forEach((line, i) => {
			if (/node\s+(-p|-e|--print|--eval)\s+"[^"]*\$/.test(line)) offenders.push(`${f}:${i + 1}: ${line.trim()}`);
		});
	}
	assert.deepEqual(offenders, []);
});

test('the scan bites on the old form', () => {
	const line = `ui_pw="$(node -p "require('$REPO/ui/node_modules/playwright-core/package.json').version")"`;
	assert.match(line, /node\s+(-p|-e|--print|--eval)\s+"[^"]*\$/);
});

test('run.sh reads the Playwright versions with the path as an argument', () => {
	const run = site('media/run.sh');
	assert.match(run, /node -p 'require\(process\.argv\[1\]\)\.version' "\$REPO\/ui\/node_modules\/playwright-core\/package\.json"/);
	assert.match(run, /node -p 'require\(process\.argv\[1\]\)\.version' "\$SITE\/node_modules\/@playwright\/test\/package\.json"/);
});

test('run.sh checks for ffprobe, which finish.mjs runs', () => {
	assert.match(site('media/run.sh'), /command -v ffprobe >\/dev\/null \|\| need/);
});
