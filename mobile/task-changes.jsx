import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { SignedOut } from "./api";
import { useSheet } from "./sheet";
import { animateLayout, haptic, useReducedMotion } from "./theme";

const UNDO_MS = 6_000;
const Context = createContext(null);

export const useTaskChanges = () => useContext(Context);

/** Hold Done and Tomorrow locally through the Undo window. In particular, a repeating task only advances once saved. */
export function TaskChangesProvider({ api, children }) {
  const { note, setUndo } = useSheet();
  const reduced = useReducedMotion();
  const queued = useRef(new Map());
  const [changes, setChanges] = useState(() => new Map());
  const [revision, setRevision] = useState(0);
  const publish = useCallback(() => setChanges(new Map(queued.current)), []);

  const clear = useCallback(() => {
    for (const change of queued.current.values()) clearTimeout(change.timer);
    queued.current.clear();
    publish();
  }, [publish]);

  const undo = useCallback((id) => {
    const change = queued.current.get(id);
    if (!change?.timer) return;
    clearTimeout(change.timer);
    if (!reduced) animateLayout();
    queued.current.delete(id);
    haptic.select();
    publish();
  }, [publish, reduced]);

  const save = useCallback(async (id) => {
    const change = queued.current.get(id);
    if (!change?.timer) return;
    clearTimeout(change.timer);
    const saving = { ...change, timer: null };
    queued.current.set(id, saving);
    publish();
    try {
      const result = await (change.kind === "done" ? api.done(id, true) : api.tomorrow(id));
      if (queued.current.get(id) !== saving) return;
      change.onSaved?.(result);
      setRevision((n) => n + 1);
      if (result?.again) note(`Done. It comes back as ${result.again}.`);
    } catch (e) {
      if (queued.current.get(id) !== saving) return;
      if (e instanceof SignedOut) change.onSignedOut?.();
      else {
        if (!reduced) animateLayout();
        haptic.warning();
        note(`Couldn't change the task. ${e.message}`);
      }
    } finally {
      if (queued.current.get(id) === saving) {
        queued.current.delete(id);
        publish();
      }
    }
  }, [api, note, publish, reduced]);

  const stage = useCallback((id, kind, onSaved, onSignedOut) => {
    if (queued.current.has(id)) return;
    if (!reduced) animateLayout();
    queued.current.set(id, { kind, onSaved, onSignedOut, timer: setTimeout(() => save(id), UNDO_MS) });
    publish();
  }, [publish, reduced, save]);

  useEffect(() => {
    const latest = [...changes].findLast(([, change]) => change.timer);
    setUndo(latest ? {
      text: latest[1].kind === "done" ? "Task done." : "Moved to tomorrow.",
      onPress: () => undo(latest[0]),
    } : null);
  }, [changes, setUndo, undo]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") for (const id of queued.current.keys()) save(id);
    });
    return () => subscription.remove();
  }, [save]);

  const value = useMemo(() => ({ changes, clear, revision, stage }), [changes, clear, revision, stage]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
