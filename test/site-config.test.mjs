// Where the site is served: https://orkstack.io at the root, so no URL the
// site builds carries a base and none names a repository. Pure checks on
// site.config.mjs, plus a scan of the tracked sources for a base assumption
// that survived the move off a GitHub Pages project site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SITE, BASE, BASE_PATH, route, siteRepoFrom, REPO } from '../site.config.mjs';
import { site, siteRoot, tracked } from './helpers/roots.mjs';

test('the site is served at the root of https://orkstack.io', () => {
	assert.equal(SITE, 'https://orkstack.io');
	assert.equal(BASE, '/');
	assert.equal(BASE_PATH, '');
});

test('route yields root-relative paths with a trailing slash', () => {
	assert.equal(route(), '/');
	assert.equal(route(''), '/');
	assert.equal(route('docs'), '/docs/');
	assert.equal(route('/docs/a/'), '/docs/a/');
	assert.equal(route('docs/get-started/run-locally'), '/docs/get-started/run-locally/');
});

test('the default site repository is the website repository, at its root; REPO stays orkstack', () => {
	assert.deepEqual(siteRepoFrom({}), { url: 'https://github.com/orkstack/website', prefix: '' });
	assert.equal(REPO, 'https://github.com/orkstack/orkstack');
});

// Built from parts so this file is not its own offender.
const PAGES_HOST = ['orkstack', 'github', 'io'].join('.');
const PROJECT_BASE = ['', 'orkstack'].join('/');
// A string, template, attribute or markdown link target that starts with the project base.
const BASE_ASSUMPTION = new RegExp(`['"\`(]${PROJECT_BASE}(/|['"\`)])|\\}${PROJECT_BASE}/`);

test('no tracked source names the GitHub Pages host, and no code builds a path under /orkstack', () => {
	const offenders = [];
	for (const f of tracked(siteRoot)) {
		// AGENTS.md names the host as the example of a wrong deployment.
		if (!/\.(mjs|ts|astro|md|css|json|sh|yml|yaml)$/.test(f) || f.startsWith('test/') || f === 'bun.lock' || f === 'AGENTS.md') continue;
		const code = /\.(mjs|ts|astro)$/.test(f) || f.startsWith('src/');
		site(f).split('\n').forEach((line, i) => {
			if (line.includes(PAGES_HOST)) offenders.push(`${f}:${i + 1}: names ${PAGES_HOST}`);
			// A string, template or attribute that starts with the project base. (A page may
			// write /orkstack/ as a container path; only code builds routes.)
			if (code && BASE_ASSUMPTION.test(line)) offenders.push(`${f}:${i + 1}: base assumption: ${line.trim()}`);
		});
	}
	assert.deepEqual(offenders, []);
});

test('the scan bites: planted lines are caught', () => {
	const re = BASE_ASSUMPTION;
	assert.ok(re.test("const a = '/orkstack/docs/'"));
	assert.ok(re.test('href={`${SITE}/orkstack/docs/`}'));
	assert.ok(re.test('- [The docs home](/orkstack/docs/) has a card'));
	assert.ok(!re.test('const a = `${BASE_PATH}/docs/`'));
});
