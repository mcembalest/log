// Pure page-render scheduler for PdfViewer: defers new page fetches while scrolling rapidly so abandoned intermediate
// pages never flood range requests, prioritizes visible pages nearest viewport center, caps concurrency, and triggers
// immediate cancel + cleanup as pages leave the viewport.

export type PdfRenderHandle = {
	cancel: () => void;
	cleanup?: () => void;
};

export type PdfSchedulerOptions = {
	settleMs?: number;
	maxConcurrent?: number;
	/** Return distance from viewport center (smaller = higher priority). */
	distance: (page: number) => number;
	/** Start fetching and rendering `page`. Calls `done()` in finally when finished or canceled. */
	start: (page: number, done: () => void) => PdfRenderHandle;
	/** Called whenever a page leaves the viewport or the scheduler is disposed. */
	evict: (page: number, handle?: PdfRenderHandle) => void;
	setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
	clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
};

export function createPdfScheduler({
	settleMs = 110,
	maxConcurrent = 2,
	distance,
	start,
	evict,
	setTimer = setTimeout,
	clearTimer = clearTimeout,
}: PdfSchedulerOptions) {
	const visible = new Set<number>();
	const drawn = new Map<number, PdfRenderHandle>();
	const inFlight = new Set<number>();
	let scrolling = false;
	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	let disposed = false;

	const clearSettle = () => {
		if (settleTimer !== undefined) {
			clearTimer(settleTimer);
			settleTimer = undefined;
		}
	};

	const pump = () => {
		if (disposed || scrolling) return;
		if (inFlight.size >= maxConcurrent) return;
		const pending = [...visible].filter((n) => !drawn.has(n));
		if (!pending.length) return;
		pending.sort((a, b) => distance(a) - distance(b));
		for (const n of pending) {
			if (inFlight.size >= maxConcurrent || disposed || scrolling) break;
			if (!visible.has(n) || drawn.has(n)) continue;
			inFlight.add(n);
			let finished = false;
			let handle: PdfRenderHandle | undefined;
			const done = () => {
				if (finished) return;
				finished = true;
				inFlight.delete(n);
				if (!disposed) pump();
			};
			handle = start(n, done);
			// Only retain in `drawn` if still visible and not synchronously evicted.
			if (!disposed && visible.has(n)) drawn.set(n, handle);
			else {
				inFlight.delete(n);
				evict(n, handle);
			}
		}
	};

	return {
		onScroll() {
			if (disposed) return;
			scrolling = true;
			clearSettle();
			settleTimer = setTimer(() => {
				settleTimer = undefined;
				scrolling = false;
				pump();
			}, settleMs);
		},
		/** Programmatic jump: settle immediately so the target page renders without scroll-debounce delay. */
		settleNow() {
			if (disposed) return;
			clearSettle();
			scrolling = false;
			pump();
		},
		setVisible(page: number, isVisible: boolean) {
			if (disposed) return;
			if (isVisible) {
				visible.add(page);
				if (!scrolling) pump();
			} else {
				visible.delete(page);
				const handle = drawn.get(page);
				if (handle) {
					drawn.delete(page);
					inFlight.delete(page);
					evict(page, handle);
					if (!scrolling) pump();
				} else {
					evict(page, undefined);
				}
			}
		},
		/** Remove a failed page from `drawn` so a subsequent intersection/pump can retry it. */
		markFailed(page: number, handle: PdfRenderHandle) {
			if (drawn.get(page) === handle) drawn.delete(page);
			inFlight.delete(page);
		},
		dispose() {
			disposed = true;
			clearSettle();
			for (const [page, handle] of drawn) evict(page, handle);
			drawn.clear();
			visible.clear();
			inFlight.clear();
		},
		stats() {
			return { visible: visible.size, drawn: drawn.size, inFlight: inFlight.size, scrolling };
		},
	};
}
