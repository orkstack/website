// The media tooling's Orkflow names, held to the checkout's own files: every
// Orkflow path media/capture.ts, media/run.sh, media/tapes/*.tape and
// src/assets/media/manifest.json names exists (`site/...` in this repository,
// anything else in the orkstack checkout), and the capture's own Orkflows
// declare snake_case names. v0.4.0 renamed every authored name to snake_case;
// a stale kebab-case path here breaks the next `bun run media` capture.
// Reads only through test/helpers/roots.mjs. A missing input fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ork, site, siteRoot, tracked } from './helpers/roots.mjs';

/** Every `examples/...(.ork|.source).yaml` path a media source names, including path.join(repo, 'examples', ...). */
export function examplesRefs(text) {
	const refs = new Set();
	for (const m of text.matchAll(/examples\/[A-Za-z0-9_./-]+\.(?:ork|source)\.yaml\b/g)) refs.add(m[0]);
	for (const m of text.matchAll(/path\.join\(repo,\s*'examples',\s*'([^']+)'\)/g)) refs.add(`examples/${m[1]}`);
	return [...refs].sort();
}

/** Every `site/...` Orkflow path a media source names. */
export function siteRefs(text) {
	return [...new Set([...text.matchAll(/site\/[A-Za-z0-9_./-]+\.(?:ork|source)\.yaml\b/g)].map((m) => m[0]))].sort();
}

/**
 * Problems of named Orkflow files: `site/...` is this repository's tree, any
 * other `examples/...` path is the orkstack checkout's. Each must be readable;
 * an unknown prefix is refused. `read` is injectable for planted tests.
 */
export function orkflowRefProblems(refs, read = { ork, site }) {
	const bad = [];
	for (const ref of refs) {
		try {
			if (ref.startsWith('site/')) read.site(ref.slice('site/'.length));
			else if (ref.startsWith('examples/')) read.ork(ref);
			else bad.push(`${ref}: not under site/ or examples/`);
		} catch (e) {
			bad.push(`${ref}: ${e.message}`);
		}
	}
	return bad;
}

/** Problems of an Orkflow file's top-level `name:`: it must be declared and snake_case. */
export function nameProblems(text, file = '') {
	const where = file ? `${file}: ` : '';
	const lines = text.split('\n').filter((l) => /^name:/.test(l));
	if (lines.length === 0) return [`${where}declares no top-level name:`];
	const bad = [];
	for (const line of lines) {
		const m = /^name:\s*(.*?)\s*$/.exec(line);
		const name = m ? m[1].replace(/^['"]|['"]$/g, '') : '';
		if (!/^[a-z][a-z0-9_]*$/.test(name)) bad.push(`${where}name ${JSON.stringify(name)} is not snake_case`);
	}
	return bad;
}

/** The top-level name an Orkflow file declares. */
function declaredName(text) {
	const line = text.split('\n').find((l) => /^name:/.test(l));
	return line ? line.replace(/^name:\s*/, '').replace(/\s+$/, '').replace(/^['"]|['"]$/g, '') : undefined;
}

test('every Orkflow path the media tooling and manifest name exists', () => {
	const manifest = JSON.parse(site('src/assets/media/manifest.json'));
	const examples = new Set();
	for (const file of ['media/capture.ts', 'media/run.sh', ...tracked(siteRoot, 'media/tapes').filter((f) => f.endsWith('.tape'))]) {
		for (const ref of examplesRefs(site(file))) examples.add(ref);
	}
	const sitePaths = new Set(siteRefs(site('media/capture.ts')));
	for (const ref of manifest.orkflows ?? []) {
		if (ref.startsWith('site/')) sitePaths.add(ref);
		else examples.add(ref);
	}
	// empty-scan guards: a changed shape must not pass with nothing read
	assert.ok(examples.size >= 6, `${examples.size} examples paths read from media tooling and manifest, want at least 6`);
	assert.ok(sitePaths.size >= 2, `${sitePaths.size} site Orkflow paths read, want at least 2 (greet and render_configs)`);
	assert.deepEqual(orkflowRefProblems([...examples, ...sitePaths]), []);
});

test('media/orkflows declares snake_case names, and render_configs is render_configs', () => {
	const files = tracked(siteRoot, 'media/orkflows').filter((f) => f.endsWith('.ork.yaml'));
	assert.ok(files.length >= 2, `${files.length} Orkflow files under media/orkflows, want at least 2`);
	for (const f of files) assert.deepEqual(nameProblems(site(f), f), []);
	assert.equal(declaredName(site('media/orkflows/render_configs.ork.yaml')), 'render_configs');
});

// ---- the checks bite: planted bad inputs -----------------------------------

test('the guard refuses a missing Orkflow path', () => {
	const bad = orkflowRefProblems(['examples/no_such_orkflow.ork.yaml', 'site/media/orkflows/no_such.ork.yaml']);
	assert.equal(bad.length, 2);
	assert.match(bad[0], /examples\/no_such_orkflow\.ork\.yaml/);
	assert.match(bad[1], /site\/media\/orkflows\/no_such\.ork\.yaml/);
	assert.match(orkflowRefProblems(['other/thing.ork.yaml']).join('\n'), /not under site\/ or examples\//);
});

test('the guard catches a planted kebab-case name and a planted tape path', () => {
	assert.deepEqual(nameProblems('name: render_configs\n'), []);
	assert.match(nameProblems('name: render-configs\n').join('\n'), /not snake_case/);
	assert.match(nameProblems('kind: Orkflow\n').join('\n'), /declares no top-level name/);
	const refs = examplesRefs('Type "orkctl orkflow create examples/does-not-exist.ork.yaml"');
	assert.deepEqual(refs, ['examples/does-not-exist.ork.yaml']);
	assert.match(orkflowRefProblems(refs).join('\n'), /does-not-exist/);
});
