import { CloudReadOnly } from "./billing";

/**
 * Runs `work` on each item in turn, going on past an item whose write the database refused for billing
 * (`CloudReadOnly`: that session's workspace, or the account, is read-only), so one such session can't stall a loop over
 * all of a computer's sessions. That refusal is expected and comes back every round, so it isn't logged. Any other
 * error (no network, signed out) stops the loop as before, so the caller doesn't save what it changed and the next round
 * tries again.
 */
export async function eachOnItsOwn<T>(items: Iterable<T>, work: (item: T) => Promise<unknown>): Promise<void> {
  for (const item of items) {
    try {
      await work(item);
    } catch (e) {
      if (!(e instanceof CloudReadOnly)) throw e;
    }
  }
}
