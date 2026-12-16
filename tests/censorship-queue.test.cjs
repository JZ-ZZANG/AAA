const test = require("node:test");
const assert = require("node:assert/strict");
const { createCensorshipQueue } = require("../electron/censorship-queue.cts");

test("같은 에셋의 동시 요청은 진행 중인 복사를 공유하고 다른 에셋은 기다리지 않는다", async () => {
  const queue = createCensorshipQueue();
  const copy = Promise.withResolvers();
  let calls = 0;
  const request = () => queue.enqueue("a", "copy", () => {
    calls++;
    return copy.promise;
  });
  const first = request();
  const second = request();
  assert.equal(await queue.enqueue("b", "copy", async () => "b"), "b");
  const third = request();
  assert.equal(calls, 1);
  assert.deepEqual(queue.allPending(), [first]);
  copy.resolve("a");
  assert.deepEqual(await Promise.all([first, second, third]), ["a", "a", "a"]);
  assert.equal(calls, 1);
  assert.equal(queue.pendingFor("a"), undefined);
});

test("복사 오류는 대기 중인 요청에 전달하고 자동으로 다시 시도하지 않는다", async () => {
  const queue = createCensorshipQueue();
  const error = Object.assign(new Error("파일 잠김"), { code: "EBUSY" });
  let calls = 0;
  const request = () => queue.enqueue("a", "copy", async () => {
    calls++;
    throw error;
  });
  const results = await Promise.allSettled([request(), request()]);
  assert.equal(calls, 1);
  assert.ok(results.every((result) => result.status === "rejected" && result.reason === error));
  assert.deepEqual(queue.allPending(), []);
  assert.equal(await queue.enqueue("a", "copy", async () => "새 요청"), "새 요청");
});

test("복사 사이의 저장과 초기화는 순서대로 실행하고 이후 요청끼리만 복사를 공유한다", async () => {
  const queue = createCensorshipQueue();
  const events = [];
  const copy = Promise.withResolvers();
  const first = queue.enqueue("a", "copy", async () => {
    await copy.promise;
    events.push("복사");
  });
  const save = queue.enqueue("a", "write", async () => events.push("저장"));
  const reset = queue.enqueue("a", "write", async () => events.push("초기화"));
  const last = queue.enqueue("a", "copy", async () => events.push("재확인"));
  copy.resolve();
  await first;
  assert.equal(queue.pendingFor("a"), last);
  const duplicate = queue.enqueue("a", "copy", async () => events.push("중복"));
  await Promise.all([save, reset, last, duplicate]);
  assert.deepEqual(events, ["복사", "저장", "초기화", "재확인"]);
  assert.deepEqual(queue.allPending(), []);
});
