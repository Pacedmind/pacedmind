import { getTranslation } from "@/server/i18n";
import { TaskList } from "@/components/task-list";
import * as repo from "@/server/repo";
import { groupByStatus, isOpen, taskContext } from "@/server/views";

export default async function InboxPage(props: PageProps<"/inbox">) {
  const tx = await getTranslation();
  const sp = await props.searchParams;
  // A note can link back to a completed task that is normally absent from the inbox.
  const tasks = (await repo.listTasks({ areaId: null, projectId: null })).filter((t) => isOpen(t) || t.key === sp.task);
  return (
    <TaskList
      icon="inbox"
      title={tx("Inbox")}
      subtitle={tx("Tasks without an area or project")}
      groups={groupByStatus(tasks)}
      ctx={await taskContext(tasks)}
      initialKey={typeof sp.task === "string" ? sp.task : null}
      empty={tx("Your inbox is clear")}
    />
  );
}
