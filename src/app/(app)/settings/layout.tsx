import { getTranslation } from "@/server/i18n";
import { SettingsShell } from "@/components/views/settings";
import { settingsMenu } from "@/lib/settings-menu";
import { readPlan } from "@/server/billing";
import { MODE, authState } from "@/server/supabase";

/**
 * Settings' menu stays while its pages change; which pages it has depends on the account, its plan and the app, and
 * whether Execute runs here (its pages are in the menu, and its settings frame stays loaded in the shell).
 */
export default async function SettingsLayout({ children }: LayoutProps<"/settings">) {
  const tx = await getTranslation();
  const [state, plan] = await Promise.all([authState(), readPlan()]);
  const desktop = MODE === "desktop";
  const execute = desktop && (await import("@/server/execute/engine")).engineAvailable();
  return <SettingsShell menu={settingsMenu({ account: !!state, plan: !!plan?.enforced, desktop, execute }, tx)}>{children}</SettingsShell>;
}
