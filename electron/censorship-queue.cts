type Operation = "copy" | "write";

function createCensorshipQueue() {
  const pending = new Map<string, { operation: Operation; promise: Promise<unknown> }>();

  function enqueue(id: string, operation: Operation, task: () => Promise<unknown>) {
    const previous = pending.get(id);
    // 저장이나 초기화가 사이에 들어오면 그 작업 이후에 검열본을 다시 확인한다.
    if (operation === "copy" && previous?.operation === "copy") return previous.promise;

    const ready = previous ? previous.promise.catch(() => {}) : Promise.resolve();
    const promise = ready.then(() => task()).finally(() => {
      if (pending.get(id)?.promise === promise) pending.delete(id);
    });
    pending.set(id, { operation, promise });
    return promise;
  }

  return {
    enqueue,
    pendingFor: (id: string) => pending.get(id)?.promise,
    allPending: () => Array.from(pending.values(), (entry) => entry.promise)
  };
}

module.exports = { createCensorshipQueue };
