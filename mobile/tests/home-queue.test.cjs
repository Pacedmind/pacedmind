/* eslint-disable @typescript-eslint/no-require-imports */
const test = require("node:test");
const assert = require("node:assert/strict");
const { orderedTasks } = require("../home-queue.cjs");

const tasks = [
  { id: 1, overdue: true, due: "2026-12-15T07:00", priority: 2 },
  { id: 2, dueToday: true, due: "2026-12-17T14:00", priority: 0 },
  { id: 3, plannedTime: "08:00", priority: 1 },
  { id: 4, plannedTime: "16:00", priority: 2 },
];
const ids = (rows) => rows.map((t) => t.id);
test("order by priority or time without changing planner data", () => {
  assert.deepEqual(ids(orderedTasks(tasks, "priority")), [3, 1, 4, 2]);
  assert.deepEqual(ids(orderedTasks(tasks, "time")), [3, 2, 4, 1]);
  assert.deepEqual(ids(tasks), [1, 2, 3, 4]);
});
test("focus survives refresh, then advances when the task leaves", () => {
  assert.deepEqual(ids(orderedTasks(tasks, "priority", 4)), [4, 3, 1, 2]);
  assert.deepEqual(ids(orderedTasks(tasks.slice(0, 3), "priority", 4)), [3, 1, 2]);
});
test("empty, short and long queues retain each task exactly once", () => {
  for (const n of [0, 1, 8, 25]) {
    const rows = Array.from({ length: n }, (_, id) => ({ id }));
    assert.deepEqual(ids(orderedTasks(rows, "planner", n - 1)), ids(rows.slice(-1).concat(rows.slice(0, -1))));
  }
});
