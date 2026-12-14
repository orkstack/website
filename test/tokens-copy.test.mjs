// The site imports the UI's design tokens from a copy the sync makes of the
// checkout's ui/src/tokens.css (src/styles/generated/tokens.css), never from a
// path that climbs out of the site into a checkout laid out beside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { basic, sync } from './helpers/sync-fixture.mjs';
import { site, siteRoot } from './helpers/roots.mjs';

test('the sync copies ui/src/tokens.css to src/styles/generated/tokens.css, byte for byte', () => {
	const t = basic();
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
	const copy = path.join(t.site, 'src/styles/generated/tokens.css');
	assert.ok(existsSync(copy), 'no copy was written');
	assert.deepEqual(readFileSync(copy), readFileSync(path.join(t.ork, 'ui/src/tokens.css')));
});

test('the copy follows the checkout: a changed token reaches it', () => {
	const t = basic();
	const marker = '\n/* planted */\n';
	const p = path.join(t.ork, 'ui/src/tokens.css');
	writeFileSync(p, readFileSync(p, 'utf8') + marker);
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
	assert.ok(readFileSync(path.join(t.site, 'src/styles/generated/tokens.css'), 'utf8').endsWith(marker));
});

test('site.css imports the generated copy and nothing outside the site', () => {
	const css = site('src/styles/site.css');
	assert.match(css, /@import '\.\/generated\/tokens\.css';/);
	for (const m of css.matchAll(/@import\s+'([^']+)'/g)) {
		if (m[1].startsWith('.')) assert.ok(!m[1].startsWith('../..'), `${m[1]} climbs out of src/`);
	}
});

test('the site tree keeps no import of ui/ outside the sync', () => {
	for (const f of ['src/styles/site.css', 'src/styles/base.css', 'src/styles/starlight.css', 'src/styles/landing.css']) {
		assert.doesNotMatch(site(f), /@import\s+['"][^'"]*ui\/src/, f);
	}
	assert.ok(existsSync(path.join(siteRoot, 'src/styles/site.css')));
});
