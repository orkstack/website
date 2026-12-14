// The files the site ships as recordings and their sources carry no metadata
// and no identifying or secret-looking text:
//
//   node scripts/check-media.mjs public media
//
//   - a raster (webp gif png jpg jpeg avif) holds no EXIF, XMP, IPTC, Photoshop
//     block or text comment (sharp reads them; no second tool is needed);
//   - any file's bytes hold no home-directory path, token, access key or
//     private-key header (a tape's text, a caption, a recording's strings).
// A recording is still looked at by a person before it is committed: this is
// the check that finds what the eye misses. No established scanner is wired in:
// gitleaks needs a pinned binary or image and is not wired (see AGENTS.md
// section 4).
// An empty scan is a failure.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';

const RASTER = /\.(webp|gif|png|jpe?g|avif)$/i;

// Each pattern needs enough fixed text to be safe over compressed bytes: the
// shortest is six bytes, which a random byte stream matches about once in 2^48.
const LEAKS = [
	[/\/home\/[A-Za-z0-9._-]+/, 'a Linux home path'],
	[/\/Users\/[A-Za-z0-9._-]+/, 'a macOS home path'],
	[/[A-Za-z]:\\Users\\[A-Za-z0-9._-]+/, 'a Windows home path'],
	[/gh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
	[/github_pat_[A-Za-z0-9_]{30,}/, 'a GitHub fine-grained token'],
	[/\bA(?:KIA|SIA)[0-9A-Z]{16}\b/, 'an AWS access key id'],
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key block'],
	[/xox[abprs]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
	[/sk-ant-[A-Za-z0-9_-]{20,}/, 'an Anthropic key'],
	[/\bBearer [A-Za-z0-9._~+/=-]{20,}/, 'a bearer credential'],
];

/** What identifies or leaks in a file's bytes; [] when nothing does. */
export function leakProblems(buf) {
	const text = buf.toString('latin1');
	return LEAKS.filter(([re]) => re.test(text)).map(([, what]) => `holds ${what}`);
}

/** Metadata a raster carries that a recording should not; an unreadable image is a problem too. */
export async function metadataProblems(buf) {
	let m;
	try {
		// First frame only: an animation's total pixels would trip sharp's limit, and the metadata blocks are per file.
		m = await sharp(buf).metadata();
	} catch (e) {
		return [`cannot be read as an image: ${String(e.message).split('\n')[0]}`];
	}
	const out = [];
	for (const key of ['exif', 'xmp', 'iptc', 'tifftagPhotoshop']) if (m[key] && m[key].length > 0) out.push(`carries ${key} metadata`);
	if (Array.isArray(m.comments) && m.comments.length > 0) out.push('carries a text comment');
	return out;
}

const VIDEO = /\.(mp4|m4v|mov|webm|mkv)$/i;
/** The container and stream tags a re-encoded recording legitimately carries; any other tag (creation_time, location, title, comment ...) is metadata. */
export const ALLOWED_VIDEO_TAGS = new Set(['encoder', 'major_brand', 'minor_version', 'compatible_brands', 'handler_name', 'language', 'vendor_id', 'timecode']);

/** Whether ffprobe is on PATH. */
export function haveFfprobe(run = execFileSync) {
	try {
		run('ffprobe', ['-version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

/**
 * Tags a video carries beyond the allow-list: ["<where> tag <name>"]. Read with
 * ffprobe (`run` is injectable for a test). Never called without ffprobe.
 */
export function videoMetadataProblems(file, run = execFileSync) {
	let json;
	try {
		json = JSON.parse(run('ffprobe', ['-v', 'error', '-show_entries', 'format_tags:stream_tags', '-of', 'json', file], { encoding: 'utf8', maxBuffer: 1 << 24 }));
	} catch (e) {
		return [`cannot be read as a video: ${String(e.message).split('\n')[0].slice(0, 80)}`];
	}
	const out = [];
	const scan = (where, tags) => {
		for (const k of Object.keys(tags ?? {})) if (!ALLOWED_VIDEO_TAGS.has(k.toLowerCase())) out.push(`carries the ${where} tag ${k}`);
	};
	scan('format', json.format?.tags);
	(json.streams ?? []).forEach((st, i) => scan(`stream ${i}`, st.tags));
	return out;
}

/** Every regular file under dir; a symlink or anything else is refused. */
export function mediaFilesUnder(dir) {
	const out = [];
	const walk = (d) => {
		for (const name of readdirSync(d).sort()) {
			const p = path.join(d, name);
			const st = lstatSync(p);
			if (st.isSymbolicLink()) throw new Error(`${p} is a symlink`);
			if (st.isDirectory()) walk(p);
			else if (st.isFile()) out.push(p);
			else throw new Error(`${p} is not a regular file`);
		}
	};
	walk(dir);
	return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const dirs = process.argv.slice(2);
	if (dirs.length === 0) {
		console.error('usage: node scripts/check-media.mjs <dir>...');
		process.exit(2);
	}
	let files = [];
	try {
		for (const d of dirs) files = files.concat(mediaFilesUnder(d));
	} catch (e) {
		console.error(`check-media: ${e.message}`);
		process.exit(2);
	}
	if (files.length === 0) {
		console.error(`check-media: no file found under ${dirs.join(', ')}`);
		process.exit(2);
	}
	let bad = 0;
	const probe = haveFfprobe();
	if (!probe) {
		// A place that must check video (CI) sets ORKSTACK_REQUIRE_FFPROBE=1: a missing tool is then a failure, never a pass.
		if (process.env.ORKSTACK_REQUIRE_FFPROBE === '1') {
			console.error('check-media: ffprobe is not on PATH and ORKSTACK_REQUIRE_FFPROBE=1: install ffmpeg (it provides ffprobe)');
			process.exit(2);
		}
		console.error('check-media: ffprobe is not on PATH: video metadata is not checked here (install ffmpeg to check it, or set ORKSTACK_REQUIRE_FFPROBE=1 to refuse to run without it)');
	}
	for (const f of files) {
		const buf = readFileSync(f);
		const problems = [...leakProblems(buf), ...(RASTER.test(f) ? await metadataProblems(buf) : []), ...(probe && VIDEO.test(f) ? videoMetadataProblems(f) : [])];
		for (const p of problems) {
			bad++;
			console.error(`${f}: ${p}`);
		}
	}
	if (bad > 0) {
		console.error(`check-media: ${bad} problem(s) in ${files.length} file(s)`);
		process.exit(1);
	}
	console.log(`check-media: ${files.length} file(s) clean`);
}
