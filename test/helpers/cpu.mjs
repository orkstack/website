// CPU seconds of this thread (not the process: GC and native pool threads of other
// work would make a bound flaky) spent in `fn`.
export function threadCpuSeconds(fn) {
	const a = process.threadCpuUsage();
	fn();
	const b = process.threadCpuUsage();
	return (b.user - a.user + (b.system - a.system)) / 1e6;
}
