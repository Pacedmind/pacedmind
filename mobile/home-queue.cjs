// Home's order is local to this day. Keep the planner's order for ties and unscheduled tasks.
function taskTime(task) {
  return task.plannedTime || (task.dueToday && task.due?.slice(11, 16)) || "";
}

function orderedTasks(tasks, order, focusId) {
  const result = tasks.slice();
  if (order === "priority") result.sort((a, b) => (a.priority || 5) - (b.priority || 5));
  if (order === "time") result.sort((a, b) => (taskTime(a) || "99").localeCompare(taskTime(b) || "99"));
  const at = result.findIndex((t) => t.id === focusId);
  if (at > 0) result.unshift(...result.splice(at, 1));
  return result;
}

module.exports = { orderedTasks, taskTime };
