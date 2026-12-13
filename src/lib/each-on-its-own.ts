/**
 * Runs `work` on each item in turn. A failure on one item (a write the database refused, say, because that session's
 * workspace turned read-only) is logged with `name` and doesn't keep the items after it from their turn, so one session
 * can't stall a loop over all of a computer's sessions.
 */
export async function eachOnItsOwn<T>(items: Iterable<T>, name: string, work: (item: T) => Promise<unknown>): Promise<void> {
  for (const item of items) {
    try {
      await work(item);
    } catch (e) {
      console.error(`[organizer] ${name}`, e);
    }
  }
}
