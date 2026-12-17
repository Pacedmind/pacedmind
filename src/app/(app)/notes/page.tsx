import { NotesView } from "@/components/views/notes";
import { projectColor } from "@/lib/colors";
import { noteViews } from "@/server/notes";
import * as repo from "@/server/repo";

/** Notes: what you wrote or said before it was a task. `?note=<id>` opens one. */
export default async function NotesPage(props: PageProps<"/notes">) {
  const sp = await props.searchParams;
  const [notes, areas, projects] = await Promise.all([noteViews(), repo.listAreas(), repo.listProjects()]);
  return (
    <NotesView
      notes={notes}
      areas={areas.map((a) => ({ id: a.id, name: a.name, color: a.color }))}
      projects={projects.map((p) => ({ id: p.id, name: p.name, areaId: p.areaId, color: projectColor(p, areas) }))}
      initialId={typeof sp.note === "string" && /^\d{1,15}$/.test(sp.note) ? Number(sp.note) : null}
    />
  );
}
