// scripts/check-media.mjs: a recording must carry no metadata and no
// identifying or secret-looking text. Planted files, each refusal seen to bite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { mkdtempSync } from './helpers/tmpdirs.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { leakProblems, metadataProblems, mediaFilesUnder, videoMetadataProblems, haveFfprobe } from '../scripts/check-media.mjs';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-media.mjs');
const tmp = (p) => mkdtempSync(path.join(tmpdir(), p));

const leaks = {
	'a home path': 'recorded in /home/someone/work',
	'a macOS home path': 'cd /Users/someone/work',
	'a Windows home path': 'C:\\Users\\someone\\work',
	'a GitHub token': `token ghp_${'a1'.repeat(15)}`,
	'a fine-grained GitHub token': `github_pat_${'A1'.repeat(20)}`,
	'an AWS access key id': 'AKIA' + 'ABCDEFGHIJKLMNOP', // built here so no scanner reads the test file as a leak
	'a private key block': '-----BEGIN OPENSSH PRIVATE KEY-----',
	'a Slack token': `xoxb-${'1'.repeat(12)}-abc`,
	'an Anthropic key': `sk-ant-${'x'.repeat(24)}`,
	'a bearer credential': `Authorization: Bearer ${'abcDEF123'.repeat(3)}`,
};
for (const [name, text] of Object.entries(leaks)) {
	test(`refuses ${name}, in text and inside binary bytes`, () => {
		assert.notDeepEqual(leakProblems(Buffer.from(text)), [], name);
		assert.notDeepEqual(leakProblems(Buffer.concat([Buffer.from([0, 1, 2, 255]), Buffer.from(text), Buffer.from([0, 9])])), [], `${name} (binary)`);
	});
}

test('ordinary text and commands pass', () => {
	assert.deepEqual(leakProblems(Buffer.from('$ orkctl run submit hello\nrun ork-abc submitted\nhttp://localhost:8080\n')), []);
});

test('a raster with EXIF, XMP or a PNG comment is refused; a bare one passes', async () => {
	const base = () => sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } });
	const bare = await base().png().toBuffer();
	assert.deepEqual(await metadataProblems(bare), []);
	const withExif = await base().withExif({ IFD0: { Copyright: 'someone' } }).png().toBuffer();
	assert.notDeepEqual(await metadataProblems(withExif), []);
	const withXmp = await base().withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta>').webp().toBuffer();
	assert.notDeepEqual(await metadataProblems(withXmp), []);
	const jpegExif = await base().withExif({ IFD0: { Software: 'a tool' } }).jpeg().toBuffer();
	assert.notDeepEqual(await metadataProblems(jpegExif), []);
});

test('an image sharp cannot read is a problem, never a pass', async () => {
	assert.notDeepEqual(await metadataProblems(Buffer.from('not an image')), []);
});

test('the walk lists regular files and refuses a symlink', () => {
	const dir = tmp('media-walk-');
	mkdirSync(path.join(dir, 'a'));
	writeFileSync(path.join(dir, 'a', 'x.webp'), 'x');
	writeFileSync(path.join(dir, 'y.txt'), 'y');
	assert.deepEqual(mediaFilesUnder(dir).map((f) => path.relative(dir, f)).sort(), ['a/x.webp', 'y.txt']);
	symlinkSync(path.join(dir, 'y.txt'), path.join(dir, 'link'));
	assert.throws(() => mediaFilesUnder(dir), /symlink/);
});

test('the command exits 0 for a clean tree, 1 naming the file for a leak or metadata, 2 for an empty scan or a missing directory', async () => {
	const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
	const good = tmp('media-good-');
	writeFileSync(path.join(good, 'a.png'), await sharp({ create: { width: 2, height: 2, channels: 3, background: '#000' } }).png().toBuffer());
	writeFileSync(path.join(good, 'run.tape'), 'Type "orkctl run submit hello"\n');
	assert.equal(run(good).status, 0, run(good).stderr);
	const leaky = tmp('media-leak-');
	writeFileSync(path.join(leaky, 'demo.vtt'), 'WEBVTT\n\n00:00.000 --> 00:01.000\n/home/someone/code\n');
	const r = run(leaky);
	assert.equal(r.status, 1);
	assert.match(r.stderr, /demo\.vtt/);
	const meta = tmp('media-meta-');
	writeFileSync(path.join(meta, 'a.png'), await sharp({ create: { width: 2, height: 2, channels: 3, background: '#000' } }).withExif({ IFD0: { Copyright: 'x' } }).png().toBuffer());
	const m = run(meta);
	assert.equal(m.status, 1);
	assert.match(m.stderr, /a\.png/);
	assert.equal(run(path.join(good, 'nope')).status, 2);
	assert.equal(run(tmp('media-empty-')).status, 2);
});

// ------------------------------------------------------------ round 2: video container metadata (ffprobe)

const probeAnswer = (json) => () => JSON.stringify(json);

test('video tags: the encoder and brand tags a re-encode writes pass; creation_time, location, title and comment are refused', () => {
	const clean = { format: { tags: { major_brand: 'isom', minor_version: '512', compatible_brands: 'isomiso2avc1mp41', encoder: 'Lavf61.7.103' } }, streams: [{ tags: { language: 'und', handler_name: 'VideoHandler', encoder: 'Lavc61 libx264' } }] };
	assert.deepEqual(videoMetadataProblems('a.mp4', probeAnswer(clean)), []);
	const dirty = { format: { tags: { creation_time: '2026-01-01T00:00:00Z', 'com.apple.quicktime.location.ISO6709': '+1+1/', title: 'x', comment: 'y' } }, streams: [{ tags: { encoder: 'x' } }, { tags: { Title: 'z' } }] };
	const found = videoMetadataProblems('a.mp4', probeAnswer(dirty)).join('\n');
	for (const tag of ['creation_time', 'com.apple.quicktime.location.ISO6709', 'title', 'comment']) assert.match(found, new RegExp(`carries the format tag ${tag.replace(/\./g, '\\.')}`), tag);
	assert.match(found, /carries the stream 1 tag Title/);
	assert.doesNotMatch(found, /stream 0/);
});

test('video tags: ffprobe failing on a file is a problem of that file', () => {
	const boom = () => {
		throw new Error('Invalid data found when processing input');
	};
	assert.match(videoMetadataProblems('a.mp4', boom).join(), /cannot be read as a video: Invalid data/);
});

test('ffprobe present or absent is told, never failed on', () => {
	assert.equal(haveFfprobe(() => ''), true);
	assert.equal(haveFfprobe(() => { throw new Error('ENOENT'); }), false);
});

const checkMedia = script;
const REQUIRED = process.env.ORKSTACK_REQUIRE_FFPROBE === '1';

/**
 * A test that needs ffmpeg. Without it the test is SKIPPED, visibly, unless
 * ORKSTACK_REQUIRE_FFPROBE=1 (CI), which turns the absence into a failure.
 * scripts/run-tests.mjs also fails a run with any skipped test, so a machine
 * without ffmpeg cannot pass `bun run check` either way.
 */
function needFfmpeg(t) {
	if (haveFfprobe() && spawnSync('ffmpeg', ['-version']).status === 0) return true;
	assert.ok(!REQUIRED, 'ORKSTACK_REQUIRE_FFPROBE=1 but ffmpeg/ffprobe is not installed');
	t.skip('ffmpeg/ffprobe is not installed: the video-container checks were not run');
	return false;
}

test('a real mp4 with a creation_time and a title is refused', (t) => {
	if (!needFfmpeg(t)) return;
	const d = mkdtempSync(path.join(tmpdir(), 'video-'));
	const f = path.join(d, 'tagged.mp4');
	const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=16x16:d=0.2', '-metadata', 'title=Secret', '-metadata', 'creation_time=2026-01-01T00:00:00Z', '-y', f]);
	assert.equal(made.status, 0, String(made.stderr));
	const p = videoMetadataProblems(f).join('\n');
	assert.match(p, /carries the format tag title/);
	assert.match(p, /carries the format tag creation_time/);
	const out = spawnSync(process.execPath, [checkMedia, d], { encoding: 'utf8' });
	assert.equal(out.status, 1);
	assert.match(out.stderr, /tagged\.mp4: carries the format tag title/);
});

test('the recordings the site ships (public/media) are read by ffprobe and pass', (t) => {
	if (!needFfmpeg(t)) return;
	const media = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'media');
	const mp4s = mediaFilesUnder(media).filter((f) => f.endsWith('.mp4'));
	assert.ok(mp4s.length > 0, 'no recording under public/media: the test would prove nothing');
	const out = spawnSync(process.execPath, [checkMedia, media], { encoding: 'utf8', env: { ...process.env, ORKSTACK_REQUIRE_FFPROBE: '1' } });
	assert.equal(out.status, 0, out.stderr);
	assert.match(out.stdout, /file\(s\) clean/);
	assert.doesNotMatch(out.stderr, /ffprobe is not on PATH/);
});

test('ORKSTACK_REQUIRE_FFPROBE=1 without ffprobe on PATH exits 2 and says why; without it, the run only says so', async () => {
	const d = mkdtempSync(path.join(tmpdir(), 'noprobe-'));
	writeFileSync(path.join(d, 'a.webp'), await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).webp().toBuffer());
	const env = { PATH: '/nonexistent', HOME: process.env.HOME };
	const req = spawnSync(process.execPath, [checkMedia, d], { encoding: 'utf8', env: { ...env, ORKSTACK_REQUIRE_FFPROBE: '1' } });
	assert.equal(req.status, 2, req.stderr);
	assert.match(req.stderr, /ORKSTACK_REQUIRE_FFPROBE=1: install ffmpeg/);
	const lax = spawnSync(process.execPath, [checkMedia, d], { encoding: 'utf8', env });
	assert.match(lax.stderr, /ffprobe is not on PATH: video metadata is not checked here/);
	assert.doesNotMatch(lax.stderr, /ORKSTACK_REQUIRE_FFPROBE=1: install/);
});
