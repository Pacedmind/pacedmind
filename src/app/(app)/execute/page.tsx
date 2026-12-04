import { getTranslation } from "@/server/i18n";
import { ExecuteView } from "@/components/views/execute";
import { MODE } from "@/server/supabase";
import { computerAccessProblem } from "@/server/computer-access";
import { ensureEngine } from "@/server/execute/engine";

/**
 * Execute: agent threads on this computer, in PacedMind's fork of T3 Code's web app (execute-ui/), run by T3's
 * server (src/server/execute). Desktop app only: the agents run where the window is.
 */
export default async function ExecutePage() {
  const tx = await getTranslation();
  if (MODE !== "desktop") {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-center">
        <p className="max-w-[420px] text-[13px] text-mut">{tx("Execute runs agents on your computer. Open PacedMind's desktop app there to use it.")}</p>
      </div>
    );
  }
  const access = await computerAccessProblem();
  if (!access) void ensureEngine();
  return <ExecuteView access={access} />;
}
