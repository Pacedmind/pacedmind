import { createTranslator, type Translator } from "./i18n";

/** "4 min ago", "3 h ago", "yesterday", "5 days ago" or "on 12 Sep". */
export function ago(iso: string, now: number, tx: Translator = createTranslator("en")): string {
  const at = Date.parse(iso);
  // A time it can't read says nothing, rather than breaking the page it's on.
  if (Number.isNaN(at)) return "";
  const min = Math.floor((now - at) / 60_000);
  if (min < 1) return tx("just now");
  if (min < 60) return tx("{0} min ago", [min]);
  const h = Math.floor(min / 60);
  if (h < 24) return tx("{0} h ago", [h]);
  const days = Math.floor(h / 24);
  if (days < 7) return days === 1 ? tx("yesterday") : tx("{0} days ago", [days]);
  return tx("on {0}", [tx.date(new Date(iso), "d MMM")]);
}
