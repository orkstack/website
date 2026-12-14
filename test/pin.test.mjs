// The pin: a build against one orkstack release (ORKSTACK_REF, ORKSTACK_SHA)
// links the tag, never the branch; SITE_REPO moves only the site's own links;
// and every read of an orkstack file refuses a symlink. Pure functions are
// tested on planted strings; the sync and the libraries are run for real
// against planted trees.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO, BRANCH, PIN, LINK_BRANCHES, parseSemver, pinLinks, readPin, repoUrl, siteRepoFrom, resolveSource, editUrl } from '../site.config.mjs';
import { plant, sync, basic, BLOB, TREE, page, GO_MOD } from './helpers/sync-fixture.mjs';

const siteHere = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHA = 'a'.repeat(40);

// ------------------------------------------------------------ pinLinks

test('pinLinks rewrites blob/main and tree/main to the tag, keeping path, anchor and query', () => {
	const t = `[a](${BLOB}/docs/DSL.md#fan-out) [b](${TREE}/docs) ${BLOB}/x.go?plain=1#L3-L9 <${TREE}/examples/>`;
	assert.equal(
		pinLinks(t, 'v0.4.0'),
		`[a](${REPO}/blob/v0.4.0/docs/DSL.md#fan-out) [b](${REPO}/tree/v0.4.0/docs) ${REPO}/blob/v0.4.0/x.go?plain=1#L3-L9 <${REPO}/tree/v0.4.0/examples/>`,
	);
});

test('pinLinks with no ref leaves the branch (the next build)', () => {
	const t = `[a](${BLOB}/docs/DSL.md)`;
	assert.equal(pinLinks(t, undefined), t);
	assert.equal(pinLinks(t, ''), t);
});

test('pinLinks leaves every URL that is not orkstack main: other repos, branches, kinds, longer names', () => {
	const keep = [
		'https://github.com/orkstack/orkstack-site/blob/main/x',
		'https://github.com/other/orkstack/blob/main/x',
		'https://github.com/orkstack/orkstack/blob/mainline/x',
		'https://github.com/orkstack/orkstack/blob/main-2/x',
		'https://github.com/orkstack/orkstack/blob/v0.3.0/x',
		'https://github.com/orkstack/orkstack/edit/main/x',
		'https://github.com/orkstack/orkstack/releases/tag/main',
		'https://example.com/orkstack/orkstack/blob/main/x',
	];
	for (const u of keep) assert.equal(pinLinks(`[x](${u})`, 'v0.4.0'), `[x](${u})`, u);
});

test('pinLinks takes a bare URL at the end of a sentence and of the text', () => {
	assert.equal(pinLinks(`See ${TREE}/docs.`, 'v1.2.3'), `See ${REPO}/tree/v1.2.3/docs.`);
	assert.equal(pinLinks(`${TREE}`, 'v1.2.3'), `${REPO}/tree/v1.2.3`);
});

test('pinLinks skips the matches skip() names, by offset', () => {
	const t = `a ${BLOB}/x b ${BLOB}/y`;
	const second = t.lastIndexOf(BLOB);
	assert.equal(pinLinks(t, 'v0.4.0', { skip: (at) => at === second }), `a ${REPO}/blob/v0.4.0/x b ${BLOB}/y`);
});

test('pinLinks refuses a ref that is not a tag, so nothing odd reaches a URL or $-pattern', () => {
	for (const bad of ['main', 'v1.2', 'v1.2.3/../x', '$&', 'v1.2.3-rc1', ' v1.2.3']) {
		assert.throws(() => pinLinks(`${BLOB}/x`, bad), /not a vX\.Y\.Z tag/, bad);
	}
});

test('repoUrl is the branch by default and the tag when given one', () => {
	assert.equal(repoUrl('docs/A.md', { ref: 'main' }), `${REPO}/blob/main/docs/A.md`);
	assert.equal(repoUrl('/docs', { dir: true, ref: 'v0.4.0' }), `${REPO}/tree/v0.4.0/docs`);
});

// ------------------------------------------------------------ readPin

test('readPin: none, or a tag with its commit', () => {
	assert.equal(readPin({}), null);
	assert.deepEqual(readPin({ ORKSTACK_REF: 'v0.4.0', ORKSTACK_SHA: SHA }), { ref: 'v0.4.0', sha: SHA });
});

test('readPin refuses a branch name, a prerelease, a short or upper-case sha, and a sha with no ref', () => {
	assert.throws(() => readPin({ ORKSTACK_REF: 'main' }), /vX\.Y\.Z/);
	assert.throws(() => readPin({ ORKSTACK_REF: 'v0.4.0-rc1' }), /vX\.Y\.Z/);
	assert.throws(() => readPin({ ORKSTACK_REF: 'v0.4.0', ORKSTACK_SHA: 'abc123' }), /40 lowercase hex/);
	assert.throws(() => readPin({ ORKSTACK_REF: 'v0.4.0', ORKSTACK_SHA: 'A'.repeat(40) }), /40 lowercase hex/);
	assert.throws(() => readPin({ ORKSTACK_SHA: SHA }), /without ORKSTACK_REF/);
});

test('a version with a leading zero is no tag, anywhere a tag is read', () => {
	for (const bad of ['v01.2.3', 'v1.02.3', 'v1.2.03', 'v00.0.0', 'v1.2.3.', 'v1.2.3\n']) {
		assert.equal(parseSemver(bad), null, bad);
		assert.throws(() => readPin({ ORKSTACK_REF: bad, ORKSTACK_SHA: SHA }), /vX\.Y\.Z/, bad);
	}
	assert.deepEqual(parseSemver('v0.0.0'), [0, 0, 0]);
	assert.deepEqual(parseSemver('v10.20.30'), [10, 20, 30]);
});

test('readPin refuses a ref with no sha: a pin the checkout cannot be verified against', () => {
	assert.throws(() => readPin({ ORKSTACK_REF: 'v0.4.0' }), /ORKSTACK_REF is set without ORKSTACK_SHA/);
	assert.throws(() => readPin({ ORKSTACK_REF: 'v0.4.0', ORKSTACK_SHA: '' }), /without ORKSTACK_SHA/);
});

// ------------------------------------------------------------ SITE_REPO and resolveSource

test('pinLinks stops at markdown and table delimiters too: *, _, | and a backtick', () => {
	for (const d of ['*', '_', '|', '`']) {
		assert.equal(pinLinks(`${BLOB}/docs/A.md${d}x`, 'v0.4.0'), `${REPO}/blob/v0.4.0/docs/A.md${d}x`, JSON.stringify(d));
	}
	assert.equal(pinLinks(`${BLOB}x/docs`, 'v0.4.0'), `${BLOB}x/docs`, 'a longer branch name is not main');
});

test('SITE_REPO: unset is the website repository at its root; set names another repository, also at its root', () => {
	assert.deepEqual(siteRepoFrom({}), { url: 'https://github.com/orkstack/website', prefix: '' });
	assert.deepEqual(siteRepoFrom({ SITE_REPO: 'https://github.com/orkstack/other-site' }), {
		url: 'https://github.com/orkstack/other-site',
		prefix: '',
	});
});

test('SITE_REPO refuses anything but an https github.com owner/repo', () => {
	for (const bad of ['http://github.com/a/b', 'https://evil.example/a/b', 'https://github.com/a', 'https://github.com/a/b/c', 'https://github.com/a/b/', 'javascript:alert(1)', 'https://github.com/a/b?x=1', 'https://github.com/./b', 'https://github.com/a/..', 'https://github.com/../b', 'https://github.com/a/.']) {
		assert.throws(() => siteRepoFrom({ SITE_REPO: bad }), /SITE_REPO/, bad);
	}
});

test('resolveSource: site/ is the site side, anything else is orkstack, and REPO stays orkstack for orkstack files', () => {
	const moved = { siteRepo: { url: 'https://github.com/o/site', prefix: '' } };
	assert.deepEqual(resolveSource('site/content/a.md', moved), { side: 'site', rel: 'content/a.md', repoUrl: 'https://github.com/o/site', repoPath: 'content/a.md' });
	assert.deepEqual(resolveSource('docs/DSL.md', moved), { side: 'orkstack', rel: 'docs/DSL.md', repoUrl: REPO, repoPath: 'docs/DSL.md' });
	assert.deepEqual(resolveSource('site/content/a.md', { siteRepo: { url: REPO, prefix: 'site/' } }).repoPath, 'site/content/a.md');
});

test('resolveSource refuses a path that leaves its tree', () => {
	for (const bad of ['../etc/passwd', 'site/../ui/x', '/etc/passwd', '', 'a\\b', 'docs/../../x']) {
		assert.throws(() => resolveSource(bad), /not a path inside a tree/, JSON.stringify(bad));
	}
});

test('editUrl sends a site page to the site repository\'s next branch and an orkstack page to orkstack\'s development branch', () => {
	const moved = { siteRepo: { url: 'https://github.com/o/site', prefix: '' } };
	assert.equal(editUrl('site/content/a.md', moved), 'https://github.com/o/site/edit/next/content/a.md');
	assert.equal(editUrl('docs/A.md', moved), `${REPO}/edit/develop/docs/A.md`);
});

// ------------------------------------------------------------ the sync, for real

test('sync with no pin keeps the branch in every link', () => {
	const r = sync(basic());
	assert.equal(r.status, 0, r.stderr);
	const a = r.out('docs/a');
	assert.match(a, new RegExp(`\\(${BLOB}/docs/GUIDE.md#part\\)`));
	assert.doesNotMatch(a, /blob\/v\d/);
});

test('sync with a pin links the tag in link targets and bare URLs, and leaves code alone', () => {
	const r = sync(basic(), { ORKSTACK_REF: 'v0.4.0', ORKSTACK_SHA: SHA });
	assert.equal(r.status, 0, r.stderr);
	const a = r.out('docs/a');
	assert.match(a, new RegExp(`\\(${REPO}/blob/v0.4.0/docs/GUIDE.md#part\\)`));
	assert.match(a, new RegExp(`\\(${REPO}/tree/v0.4.0/docs\\)`));
	assert.match(a, new RegExp(`Bare ${REPO}/blob/v0.4.0/docs/GUIDE.md here`));
	// A fence and a code span show the URL as written.
	assert.match(a, new RegExp(`# an example: ${BLOB}/docs/GUIDE.md`));
	assert.match(a, new RegExp(`\`${BLOB}/docs/GUIDE.md\``));
	// The See also citation too; and a page never ends up half pinned.
	assert.match(a, new RegExp(`${REPO}/blob/v0.4.0/docs/DEPLOY.md`));
	assert.equal([...a.matchAll(/blob\/main/g)].length, 2, 'only the two code examples keep main');
});

test('sync with a malformed pin fails before writing anything', () => {
	const r = sync(basic(), { ORKSTACK_REF: 'main' });
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /ORKSTACK_REF must be a vX\.Y\.Z tag/);
});

test('sync with no SITE_REPO: a site page is edited in the website repository, a ported doc in orkstack', () => {
	const r = sync(basic());
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.out('docs/a'), /editUrl: https:\/\/github\.com\/orkstack\/website\/edit\/next\/content\/a\.md/);
});

test('sync with SITE_REPO: a site page is edited in the site repository, a ported doc in orkstack', () => {
	const t = basic();
	const r = sync(t, { SITE_REPO: 'https://github.com/orkstack/other-site' });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.out('docs/a'), /editUrl: https:\/\/github\.com\/orkstack\/other-site\/edit\/next\/content\/a\.md/);
});

test('sync refuses a relative link in a site page that leaves content/', () => {
	const t = basic({ a: page('Page A', 'See [the doc](../docs/GUIDE.md).', ['docs/DEPLOY.md', 'docs/GUIDE.md']) });
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /site\/content\/a\.md: link to \.\.\/docs\/GUIDE\.md leaves content\//);
});

// ------------------------------------------------------------ symlinks: planted

const linkInto = (ork, rel, target) => {
	rmSync(path.join(ork, rel), { force: true });
	symlinkSync(target, path.join(ork, rel));
};
const outside = () => {
	const d = mkdtempSync(path.join(tmpdir(), 'outside-'));
	writeFileSync(path.join(d, 'secret'), 'SECRET-OUTSIDE');
	return path.join(d, 'secret');
};

for (const rel of ['ui/src/tokens.css', 'ui/src/lib/tooltip.ts', 'ui/static/favicon-light.svg', 'ui/src/lib/icons.ts', 'docs/GUIDE.md', 'docs/DEPLOY.md', 'internal/config/config.go']) {
	test(`sync refuses ${rel} as a symlink out of the checkout`, () => {
		const t = basic();
		const target = outside();
		linkInto(t.ork, rel, target);
		const r = sync(t);
		assert.notEqual(r.status, 0, `${rel} followed`);
		assert.match(r.stderr, /symlink/);
		assert.doesNotMatch(r.stdout + r.stderr, /SECRET-OUTSIDE/);
	});
}

test('sync refuses a symlinked directory in the middle of a path (docs -> elsewhere)', () => {
	const t = basic();
	const elsewhere = mkdtempSync(path.join(tmpdir(), 'elsewhere-'));
	mkdirSync(path.join(elsewhere, 'x'));
	rmSync(path.join(t.ork, 'ui/static'), { recursive: true });
	symlinkSync(elsewhere, path.join(t.ork, 'ui/static'));
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /symlink/);
});

test('sync refuses a content page that is a symlink (the content loader)', () => {
	const t = basic();
	linkInto(t.site, 'content/c.md', outside());
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /symlink/);
});

test('sync refuses a symlinked entry in docs/ listed for the uncited-doc rule', () => {
	const t = basic();
	symlinkSync(outside(), path.join(t.ork, 'docs', 'LINK.md'));
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /symlink/);
});

test('sync refuses a citation that names a symlink', () => {
	const t = basic({ docs: {} });
	symlinkSync(outside(), path.join(t.ork, 'docs', 'EVIL.md'));
	writeFileSync(path.join(t.site, 'content', 'c.md'), page('Page C', 'x', ['docs/DEPLOY.md', 'docs/EVIL.md']));
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /symlink/);
});

// ------------------------------------------------------------ src/lib read through the roots

// A child's environment with the build's own settings cleared, as sync-fixture does.
const cleanEnv = () => {
	const e = { ...process.env };
	for (const k of ['ORKSTACK_REF', 'ORKSTACK_SHA', 'SITE_REPO', 'ORKSTACK_DIR', 'SITE_DIR']) delete e[k];
	return e;
};

const lib = (name, ork, extra = {}) =>
	spawnSync(
		process.execPath,
		['--input-type=module', '-e', `const m = await import(${JSON.stringify(path.join(siteHere, 'src/lib', name))}); console.log(JSON.stringify(m));`],
		{ cwd: siteHere, env: { ...cleanEnv(), ORKSTACK_DIR: ork, ...extra }, encoding: 'utf8' },
	);

function orkWith(files) {
	const ork = mkdtempSync(path.join(tmpdir(), 'lib-ork-'));
	// What roots.mjs asks of any checkout.
	files = { 'go.mod': GO_MOD, 'ui/src/tokens.css': ':root {}\n', ...files };
	for (const [rel, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(ork, rel)), { recursive: true });
		writeFileSync(path.join(ork, rel), text);
	}
	return ork;
}

test('quickstart.ts reads the README of ORKSTACK_DIR, not of the working directory\'s parent', () => {
	const ork = orkWith({ 'README.md': '# R\n\n## Quickstart\n\n```bash\nmake up\norkctl x\n```\n' });
	const r = lib('quickstart.ts', ork);
	assert.equal(r.status, 0, r.stderr);
	assert.deepEqual(JSON.parse(r.stdout).quickstartCommands, ['make up', 'orkctl x']);
});

test('release.ts and example.ts read ORKSTACK_DIR', () => {
	const changelog = '# C\n\n## [Unreleased]\n\n## [9.8.7] - 2030-01-01\n';
	const r = lib('release.ts', orkWith({ 'CHANGELOG.md': changelog }));
	assert.equal(r.status, 0, r.stderr);
	assert.equal(JSON.parse(r.stdout).releasedVersion, '9.8.7');
	const yaml = 'apiVersion: orkstack/v1\nkind: Orkflow\nname: planted\nversion: "1"\ntasks:\n  - id: render\n    with:\n      src: |\n        hi\n';
	const e = lib('example.ts', orkWith({ 'examples/config_from_git.ork.yaml': yaml }));
	assert.equal(e.status, 0, e.stderr);
	assert.equal(JSON.parse(e.stdout).example.name, 'planted');
});

test('quickstart.ts, release.ts and example.ts refuse a symlinked file', () => {
	for (const [name, rel] of [['quickstart.ts', 'README.md'], ['release.ts', 'CHANGELOG.md'], ['example.ts', 'examples/config_from_git.ork.yaml']]) {
		const ork = orkWith({ 'x': '' });
		mkdirSync(path.dirname(path.join(ork, rel)), { recursive: true });
		symlinkSync(outside(), path.join(ork, rel));
		const r = lib(name, ork);
		assert.notEqual(r.status, 0, name);
		assert.match(r.stderr, /symlink/, name);
		assert.doesNotMatch(r.stdout + r.stderr, /SECRET-OUTSIDE/, name);
	}
});

test('a lib reading from a checkout that lacks its file says which and where', () => {
	const r = lib('quickstart.ts', orkWith({ 'x': '' }));
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /README\.md/);
	assert.match(r.stderr, /ORKSTACK_DIR/);
});

test('the diagrams script refuses to write through a symlinked docs/images', () => {
	const real = (rel) => readFileSync(path.join(process.env.ORKSTACK_DIR, rel), 'utf8');
	const ork = orkWith({
		'ui/src/tokens.css': real('ui/src/tokens.css'),
		'examples/each_fan_out.ork.yaml': real('examples/each_fan_out.ork.yaml'),
		'docs/.keep': '',
	});
	const elsewhere = mkdtempSync(path.join(tmpdir(), 'images-'));
	symlinkSync(elsewhere, path.join(ork, 'docs', 'images'));
	const r = spawnSync(process.execPath, [path.join(siteHere, 'scripts/readme-diagrams.mjs')], {
		cwd: siteHere,
		env: { ...cleanEnv(), ORKSTACK_DIR: ork },
		encoding: 'utf8',
	});
	assert.notEqual(r.status, 0, r.stdout);
	assert.match(r.stderr, /symlink/);
	assert.deepEqual(readdirSync(elsewhere), []);
});

// ------------------------------------------------------------ non-markdown site sources and links

const withContent = (extra) =>
	plant({
		content: { 'a.md': page('Page A', 'Body.', ['docs/DEPLOY.md']), ...extra },
		pages: [{ route: 'docs/a', title: 'Page A', description: 'a', file: 'a.md' }],
	});

test('accepts.yaml is read as YAML, never split as a page with front matter', () => {
	const t = withContent({});
	writeFileSync(path.join(t.site, 'content/configuration/accepts.yaml'), '---\n{}\n');
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
});

test('sync refuses accepts.yaml as a symlink', () => {
	const t = withContent({});
	rmSync(path.join(t.site, 'content/configuration/accepts.yaml'));
	symlinkSync(outside(), path.join(t.site, 'content/configuration/accepts.yaml'));
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /symlink/);
});

test('a site page links a non-markdown file of content/ against the site tree, and to the site repository', () => {
	const t = withContent({ 'a.md': page('Page A', 'See [the data](configuration/accepts.yaml).', ['docs/DEPLOY.md']) });
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.out('docs/a'), /\(https:\/\/github\.com\/orkstack\/website\/blob\/next\/content\/configuration\/accepts\.yaml\)/);
	const moved = sync(t, { SITE_REPO: 'https://github.com/o/site', ORKSTACK_REF: 'v0.4.0', ORKSTACK_SHA: SHA });
	assert.equal(moved.status, 0, moved.stderr);
	assert.match(moved.out('docs/a'), /\(https:\/\/github\.com\/o\/site\/blob\/next\/content\/configuration\/accepts\.yaml\)/);
});

test('a site page linking a file missing from the site tree is refused', () => {
	const t = withContent({ 'a.md': page('Page A', 'See [x](configuration/nope.yaml).', ['docs/DEPLOY.md']) });
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /nope\.yaml, which does not exist/);
});

// ------------------------------------------------------------ generated example pages

/** A planted site with an examples gallery whose table cells link orkstack's main, and one example. */
function withExamples(branch = 'main') {
	const blob = BLOB.replace('/main', `/${branch}`);
	const tree = TREE.replace('/main', `/${branch}`);
	const t = plant({
		docs: { 'GUIDE.md': '# Guide\n\n## Part\n' },
		content: {
			'examples.md': page(
				'Examples',
				`## The examples\n\n| Example | What it shows | Needs |\n|---|---|---|\n| [demo](/docs/examples/demo/) | the [guide](${blob}/docs/GUIDE.md#part) and ${tree}/docs | a [dir](${tree}/examples/) |\n`,
				['docs/DEPLOY.md', 'docs/GUIDE.md'],
			),
		},
		pages: [{ route: 'docs/examples', title: 'Examples', description: 'e', file: 'examples.md', examples: 'docs/examples' }],
	});
	mkdirSync(path.join(t.ork, 'examples/automation'), { recursive: true });
	writeFileSync(
		path.join(t.ork, 'examples/demo.ork.yaml'),
		`# Header: see ${blob}/docs/GUIDE.md\napiVersion: orkstack/v1\nkind: Orkflow\nname: demo\ndescription: Demo, see ${blob}/docs/GUIDE.md.\ntasks: []\n`,
	);
	return t;
}

const walkFiles = (dir) =>
	readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
/** Lines of a built page outside fenced code that still link a main-branch blob or tree of orkstack. */
const mainLinksOutsideCode = (text) => {
	let fence = false;
	return text.split('\n').filter((l) => {
		if (/^\s*(```|~~~)/.test(l)) fence = !fence;
		return !fence && /github\.com\/orkstack\/orkstack\/(blob|tree)\/main/.test(l);
	});
};

test('a pinned build leaves no blob/main or tree/main link outside code in any generated page, example pages included', () => {
	const t = withExamples();
	const r = sync(t, { ORKSTACK_REF: 'v0.4.0', ORKSTACK_SHA: SHA });
	assert.equal(r.status, 0, r.stderr);
	const dir = path.join(t.site, 'src/content/docs/docs');
	const files = walkFiles(dir);
	assert.ok(files.some((f) => f.endsWith('examples/demo.md')), 'the example page was not generated');
	for (const f of files) assert.deepEqual(mainLinksOutsideCode(readFileSync(f, 'utf8')), [], path.relative(dir, f));
	const demo = readFileSync(path.join(dir, 'examples/demo.md'), 'utf8');
	assert.match(demo, new RegExp(`${REPO}/blob/v0.4.0/docs/GUIDE.md#part`));
	assert.match(demo, new RegExp(`${REPO}/tree/v0.4.0/examples/`));
});

test('an unpinned build keeps the branch on the example pages', () => {
	const t = withExamples();
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
	assert.match(readFileSync(path.join(t.site, 'src/content/docs/docs/examples/demo.md'), 'utf8'), new RegExp(`${REPO}/blob/main/docs/GUIDE.md#part`));
});

// ------------------------------------------------------------ accepts.yaml values are rendered into HTML

test('sync refuses a javascript: link in an accepts.yaml value, naming the key, and writes no page', () => {
	const t = withContent({});
	writeFileSync(
		path.join(t.site, 'content/configuration/accepts.yaml'),
		'orker.docker.cli: "`docker` or `podman`, see [the guide](javascript:onerror=alert;throw/**/document.domain)"\n',
	);
	const r = sync(t);
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /accepts\.yaml orker\.docker\.cli: the link target javascript:/);
	assert.equal(existsSync(path.join(t.site, 'src/content/docs/docs/a.md')), false);
});

test('pinLinks also pins raw.githubusercontent.com URLs and matches the owner and repository in any case', () => {
	const raw = 'https://raw.githubusercontent.com/orkstack/orkstack/main/docs/images/a.svg';
	assert.equal(pinLinks(`![a](${raw})`, 'v0.4.0'), '![a](https://raw.githubusercontent.com/orkstack/orkstack/v0.4.0/docs/images/a.svg)');
	assert.equal(pinLinks('https://raw.githubusercontent.com/OrkStack/OrkStack/main/x.png.', 'v0.4.0'), 'https://raw.githubusercontent.com/orkstack/orkstack/v0.4.0/x.png.');
	assert.equal(pinLinks('https://github.com/OrkStack/orkstack/blob/main/docs/A.md#x', 'v0.4.0'), `${REPO}/blob/v0.4.0/docs/A.md#x`);
	assert.equal(pinLinks('https://github.com/ORKSTACK/ORKSTACK/tree/main/docs', 'v0.4.0'), `${REPO}/tree/v0.4.0/docs`);
	assert.equal(pinLinks(raw, undefined), raw, 'unpinned, the branch stays');
	assert.equal(pinLinks('https://raw.githubusercontent.com/orkstack/orkstack/mainline/x', 'v0.4.0'), 'https://raw.githubusercontent.com/orkstack/orkstack/mainline/x');
	assert.equal(pinLinks('https://raw.githubusercontent.com/other/repo/main/x', 'v0.4.0'), 'https://raw.githubusercontent.com/other/repo/main/x');
	assert.equal(pinLinks(`a ${raw} b`, 'v0.4.0', { skip: () => true }), `a ${raw} b`, 'code is left as written');
});

// ------------------------------------------------------------ the next build tracks develop; the text may say main or develop

test('the next build links orkstack\'s development branch, a pinned one its tag, and the edit link is develop either way', () => {
	assert.equal(BRANCH, 'develop');
	assert.deepEqual(LINK_BRANCHES, ['main', 'develop']);
	// The default ref is the ambient pin when one is set (a pinned `bun run check`), else develop.
	const ambient = PIN?.ref ?? 'develop';
	assert.equal(repoUrl('docs/A.md'), `${REPO}/blob/${ambient}/docs/A.md`);
	assert.equal(repoUrl('docs', { dir: true }), `${REPO}/tree/${ambient}/docs`);
	assert.equal(repoUrl('docs/A.md', { ref: 'v0.4.1' }), `${REPO}/blob/v0.4.1/docs/A.md`);
	assert.equal(editUrl('docs/A.md'), `${REPO}/edit/develop/docs/A.md`);
});

test('pinLinks turns blob/develop, tree/develop and raw develop URLs into the tag as it does main, and nothing that only starts like a branch', () => {
	const t = `[a](${REPO}/blob/develop/docs/DSL.md#x) [b](${REPO}/tree/develop/docs) [c](${REPO}/blob/main/docs/B.md) ${REPO}/tree/main/ https://raw.githubusercontent.com/orkstack/orkstack/develop/docs/i.svg https://raw.githubusercontent.com/orkstack/orkstack/main/docs/j.svg`;
	assert.equal(
		pinLinks(t, 'v0.4.1'),
		`[a](${REPO}/blob/v0.4.1/docs/DSL.md#x) [b](${REPO}/tree/v0.4.1/docs) [c](${REPO}/blob/v0.4.1/docs/B.md) ${REPO}/tree/v0.4.1/ https://raw.githubusercontent.com/orkstack/orkstack/v0.4.1/docs/i.svg https://raw.githubusercontent.com/orkstack/orkstack/v0.4.1/docs/j.svg`,
	);
	for (const same of [`${REPO}/blob/developer/x`, `${REPO}/blob/develop-2/x`, `${REPO}/blob/mainline/x`, `${REPO}/edit/develop/x`, `${REPO}/blob/Develop2/x`, 'https://github.com/other/orkstack/blob/develop/x']) assert.equal(pinLinks(same, 'v0.4.1'), same, same);
	// Code is skipped by its offset, as for main.
	assert.equal(pinLinks(`${REPO}/blob/develop/a ${REPO}/blob/develop/b`, 'v0.4.1', { skip: (at) => at > 10 }), `${REPO}/blob/v0.4.1/a ${REPO}/blob/develop/b`);
});

test('a pinned build leaves no blob/develop link either, in the gallery and the example file that say develop', () => {
	const t = withExamples('develop');
	const r = sync(t, { ORKSTACK_REF: 'v0.4.0', ORKSTACK_SHA: SHA });
	assert.equal(r.status, 0, r.stderr);
	const dir = path.join(t.site, 'src/content/docs/docs');
	const files = walkFiles(dir);
	assert.ok(files.some((f) => f.endsWith('examples/demo.md')));
	// (the fenced file stays as written, as for main)
	const outside = (text) => { let fence = false; return text.split('\n').filter((l) => { if (/^\s*(```|~~~)/.test(l)) fence = !fence; return !fence && new RegExp(`${REPO}/(?:blob|tree)/develop`).test(l); }); };
	for (const f of files) assert.deepEqual(outside(readFileSync(f, 'utf8')), [], path.relative(dir, f));
	assert.match(readFileSync(path.join(dir, 'examples/demo.md'), 'utf8'), new RegExp(`${REPO}/blob/v0.4.0/docs/GUIDE.md#part`));
});

test('an unpinned build\'s own links to orkstack\'s files are develop\'s, and the example page\'s edit link is develop\'s', () => {
	const t = withExamples();
	const r = sync(t);
	assert.equal(r.status, 0, r.stderr);
	const demo = readFileSync(path.join(t.site, 'src/content/docs/docs/examples/demo.md'), 'utf8');
	assert.match(demo, new RegExp(`editUrl: ${REPO}/edit/develop/examples/`));
	assert.match(demo, new RegExp(`${REPO}/blob/develop/examples/`), 'the link to the example file');
	assert.doesNotMatch(demo, new RegExp(`editUrl: ${REPO}/edit/main/`));
});

test('round 8: the refs/heads form of raw.githubusercontent.com and github.com/<repo>/raw/<branch> are pinned, with the same boundaries', () => {
	const G = 'https://github.com/orkstack/orkstack';
	const R = 'https://raw.githubusercontent.com/orkstack/orkstack';
	for (const b of ['main', 'develop']) {
		assert.equal(pinLinks(`${R}/refs/heads/${b}/docs/i.svg`, 'v0.4.1'), `${R}/v0.4.1/docs/i.svg`, b);
		assert.equal(pinLinks(`![a](${G}/raw/${b}/docs/i.svg)`, 'v0.4.1'), `![a](${G}/raw/v0.4.1/docs/i.svg)`, b);
		assert.equal(pinLinks(`${R}/${b}/x`, 'v0.4.1'), `${R}/v0.4.1/x`, b);
	}
	assert.equal(pinLinks('https://GitHub.com/OrkStack/OrkStack/RAW/Main/x.png.', 'v0.4.1'), `${G}/raw/v0.4.1/x.png.`);
	for (const keep of [`${R}/refs/heads/developer/x`, `${G}/raw/developer/x`, `${R}/refs/heads/mainline/x`, `${G}/raw/mainline/x`, `${R}/refs/tags/v0.4.0/x`, `${R}/refs/heads/feature/x`, 'https://github.com/other/repo/raw/main/x', 'https://raw.githubusercontent.com/other/repo/refs/heads/main/x']) assert.equal(pinLinks(keep, 'v0.4.1'), keep, keep);
	assert.equal(pinLinks(`${G}/raw/main/x`, ''), `${G}/raw/main/x`);
});

test('round 10: every spelling of a repository page is pinned: scheme, www, refs/heads, blame, commits, raw', () => {
	const G = 'https://github.com/orkstack/orkstack';
	for (const [from, to] of [
		[`${G}/blob/refs/heads/main/docs/A.md`, `${G}/blob/v0.4.1/docs/A.md`],
		[`${G}/tree/refs/heads/develop/docs`, `${G}/tree/v0.4.1/docs`],
		[`${G}/raw/refs/heads/main/x.png`, `${G}/raw/v0.4.1/x.png`],
		['http://github.com/orkstack/orkstack/blob/main/docs/A.md', `${G}/blob/v0.4.1/docs/A.md`],
		['https://www.github.com/orkstack/orkstack/blob/develop/docs/A.md', `${G}/blob/v0.4.1/docs/A.md`],
		['http://www.GitHub.com/OrkStack/OrkStack/tree/main/docs', `${G}/tree/v0.4.1/docs`],
		[`${G}/blame/main/docs/A.md`, `${G}/blame/v0.4.1/docs/A.md`],
		[`${G}/commits/develop/docs/A.md`, `${G}/commits/v0.4.1/docs/A.md`],
		[`${G}/raw/develop/x.png`, `${G}/raw/v0.4.1/x.png`],
	]) assert.equal(pinLinks(`[a](${from})`, 'v0.4.1'), `[a](${to})`, from);
	for (const keep of [`${G}/blame/developer/x`, `${G}/commits/mainline`, 'https://github.com/other/repo/blame/main/x', `${G}/issues/1`, `${G}/blob/refs/tags/v0.4.0/x`]) assert.equal(pinLinks(keep, 'v0.4.1'), keep, keep);
});
