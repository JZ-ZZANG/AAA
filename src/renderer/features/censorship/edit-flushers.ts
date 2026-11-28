const censorEditFlushers = new Set<() => unknown>();

export function registerCensorEditFlusher(flush: () => unknown) {
  censorEditFlushers.add(flush);
  return () => { censorEditFlushers.delete(flush); };
}

export async function flushCensorEdits() {
  await Promise.all([...censorEditFlushers].map((flush) => flush()));
}
