import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator, Animated, BackHandler, Easing, KeyboardAvoidingView, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { SignedOut, cache, cached } from "./api";
import { COLOR, COMPOSER_H, EDGE, HAIRLINE, HEAD_H, ICON, Icon, LABEL, SURFACE, Skeleton, TAB_H, animateLayout, haptic, useReducedMotion } from "./theme";
import { AreaMark, Button, Empty, Fact, Group, Page, RoundButton, Row, SCRIM } from "./ui";
import { Markdown, setCheck } from "./markdown";
import { cardOf } from "./note-card.cjs";
import { useSheet } from "./sheet";
import { useLock } from "./lock";
import { Dictate, voiceKey } from "./voice";
import { PlaceSheet, areaOf } from "./places";
import { THREAD_WORDS, handTo, summarize, threadNow, voiceId, voiceThreads } from "./voice-agent";
import { withSummary, wordsOf, worthSumming } from "./voice-summary.cjs";
import { pairedComputer } from "./execute";

const FILTERS = [["all", "All"], ["unsorted", "Not sorted"], ["voice", "Voice"]];
const BODY_MAX = 20000;
const SOURCE = { voice: "Voice note", agent: "By an agent" };

/** What you were writing when its box closed: a new note's text (`new`) and each note's unsaved edit, until saved. */
const drafts = new Map();
/** Forgets them: another account signs in. */
export const forgetDrafts = () => drafts.clear();

/** A local "YYYY-MM-DDTHH:mm:ss" as a date. */
function dateOf(stamp) {
  const [y, m, d] = stamp.slice(0, 10).split("-").map(Number);
  const [h = 0, min = 0] = stamp.slice(11, 16).split(":").map(Number);
  return new Date(y, m - 1, d, h, min);
}

/** A note's day as a heading: Today, Yesterday, then "Monday 14 Dec" (with its year once it isn't this one). */
function dayLabel(stamp, today) {
  const day = dateOf(stamp);
  const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()) - new Date(day.getFullYear(), day.getMonth(), day.getDate())) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", ...(day.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
}

const count = (n) => `${n} ${n === 1 ? "task" : "tasks"}`;

/**
 * Notes as a tab (GET /api/mobile/notes, src/server/notes.ts): what you wrote or said before it was a task, newest
 * first, by day. Each note is a card of one height with its title and the start of its text; a tap opens the note
 * out of its card (`onOpenNote(note, where the card is)`), where **Make tasks** is. The bar at the foot writes
 * a new one (`controls.write`, App.jsx). Opens on the phone's last copy; a PacedMind from before notes says so.
 */
export function NotesTab({ origin, api, onOpenNote, onSignedOut, controls: controlsRef, reload = 0 }) {
  const [notes, setNotes] = useState(() => cached(origin, "notes")?.data ?? null);
  const [error, setError] = useState(null);
  const [missing, setMissing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState("all");
  const [writing, setWriting] = useState(false);

  const keep = useCallback((update) => setNotes((current) => {
    const next = update(current ?? []);
    cache(origin, "notes", next);
    return next;
  }), [origin]);

  const refresh = useCallback(() => api.notes().then((answer) => {
    keep(() => answer.notes);
    setError(null);
    setMissing(false);
  }, (e) => {
    if (e instanceof SignedOut) onSignedOut?.();
    else if (e.status === 404 || e.status === 405) setMissing(true);
    else setError(e.message);
  }), [api, keep, onSignedOut]);

  useEffect(() => { refresh(); }, [refresh, reload]);
  useEffect(() => {
    controlsRef.current = { write: () => setWriting(true) };
  }, [controlsRef]);

  async function pull() {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }

  async function add(text, voice) {
    const answer = await api.addNote(text, voice);
    animateLayout();
    keep((all) => [answer.note, ...all.filter((n) => n.id !== answer.note.id)]);
    setFilter((f) => (f === "voice" ? "all" : f));
  }

  const today = new Date();
  const shown = (notes ?? []).filter((n) => (filter === "unsorted" ? !n.areaId && !n.projectId : filter === "voice" ? n.source === "voice" : true));
  const days = [];
  for (const n of shown) {
    const label = dayLabel(n.createdAt, today);
    if (days.at(-1)?.label === label) days.at(-1).notes.push(n);
    else days.push({ label, notes: [n] });
  }

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl}
          progressViewOffset={HEAD_H} />}>
        {missing ? <Empty title="Notes come with the next PacedMind update" text="This PacedMind doesn't keep notes yet. Pull down to look again." />
          : <>
            <View style={styles.filters} accessibilityRole="radiogroup">
              {FILTERS.map(([id, label]) => (
                <Pressable key={id} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ selected: filter === id }} hitSlop={4}
                  onPress={() => {
                    if (filter !== id) haptic.select();
                    setFilter(id);
                  }} style={({ pressed }) => [styles.filter, filter === id && styles.filterOn, pressed && styles.pressed]}>
                  <Text style={[styles.filterText, filter === id && styles.filterTextOn]}>{label}</Text>
                </Pressable>
              ))}
            </View>
            {error ? <Text style={styles.stale} accessibilityLiveRegion="polite">{error}</Text> : null}
            {!notes && !error && [0, 1, 2].map((i) => (
              <View key={i} style={[styles.card, styles.loading]}>
                <Skeleton width={`${92 - i * 9}%`} height={14} />
                <Skeleton width={`${70 - i * 12}%`} height={14} />
                <Skeleton width="30%" height={10} />
              </View>
            ))}
            {days.map((day) => (
              <View key={day.label} style={styles.day}>
                <Text style={[LABEL, styles.dayLabel]}>{day.label}</Text>
                {day.notes.map((n) => <NoteCard key={n.id} note={n} onOpen={(from) => onOpenNote(n, from)} />)}
              </View>
            ))}
            {notes && !shown.length && (filter === "all"
              ? <Empty title="No notes yet" text="Write down a thought before it's a task. Your agents can read your notes and make tasks from them."
                action="Write a note" onAction={() => setWriting(true)} />
              : <Empty title={filter === "voice" ? "No voice notes" : "Every note is sorted"}
                text={filter === "voice" ? "" : "Notes in no project or area show here."} />)}
          </>}
      </ScrollView>
      {writing && <NoteBox draft="new" onClose={() => setWriting(false)} onSave={add} />}
    </View>
  );
}

/** Every card's height, and how much of its foot the text fades out over. */
const CARD_H = 176;
const CARD_FOOT = 40;
const CARD_FADE = 50;

/**
 * A note as a card, every one the same height: its title, under it the start of what follows (note-card.cjs: text,
 * list items, boxes as boxes) fading out towards the foot, and at the foot when it was made, where it's sorted and
 * how many tasks came of it. A tap opens the note, growing out of the card (`onOpen` gets where the card is).
 */
function NoteCard({ note, onOpen }) {
  const card = useMemo(() => cardOf(note.body), [note.body]);
  const box = useRef(null);
  const made = note.tasks.length;
  const about = [note.createdAt.slice(11, 16), note.source === "agent" ? SOURCE.agent : null, note.place].filter(Boolean).join(" · ");
  const open = () => {
    const node = box.current;
    if (!node?.measureInWindow) return onOpen(null);
    node.measureInWindow((x, y, width, height) => onOpen(width > 0 && height > 0 ? { x, y, width, height } : null));
  };
  return (
    <Pressable ref={box} accessibilityRole="button" accessibilityLabel={note.title} accessibilityHint="Opens the note." onPress={open}
      style={({ pressed }) => [styles.card, pressed && styles.cardPressed]}>
      <Text numberOfLines={card.rows.length ? 1 : 4} style={styles.cardTitle}>{card.title || "Empty note"}</Text>
      <View style={styles.cardBody} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {card.rows.map((row, i) => (row.kind === "check" || row.kind === "item"
          ? <View key={i} style={styles.cardItem}>
            {row.kind === "check"
              ? <View style={[styles.cardBox, row.checked && styles.cardBoxOn]}>{row.checked && <Icon d={ICON.check} size={10} width={2.8} color={SURFACE.backgroundColor} />}</View>
              : <View style={styles.cardDot} />}
            <Text numberOfLines={1} style={[styles.cardLine, styles.cardItemText, row.checked && styles.doneText]}>{row.text}</Text>
          </View>
          : <Text key={i} numberOfLines={row.kind === "head" ? 1 : 3} style={[styles.cardLine, row.kind === "head" && styles.cardHead]}>{row.text}</Text>))}
      </View>
      {/* The text leaves softly over the foot instead of being cut. */}
      <View pointerEvents="none" style={styles.cardFade}>
        <Svg width="100%" height="100%" preserveAspectRatio="none">
          <Defs>
            <LinearGradient id="noteFade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={SURFACE.backgroundColor} stopOpacity="0" />
              <Stop offset="0.85" stopColor={SURFACE.backgroundColor} stopOpacity="1" />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#noteFade)" />
        </Svg>
      </View>
      <View style={styles.cardFoot}>
        <View style={styles.cardAbout}>
          {note.source === "voice" && <Icon d={ICON.mic} size={13} width={1.8} color={COLOR.dim} />}
          <Text numberOfLines={1} style={styles.cardAboutText}>{about}</Text>
        </View>
        {made > 0 && <Text numberOfLines={1} style={styles.cardMade}>{count(made)}</Text>}
      </View>
    </Pressable>
  );
}

/**
 * One note as a page: when it was made, its text as Markdown (its check boxes tick), where it's sorted (its area's mark
 * and name; a tap opens the sheet that sorts it into an area or a project, places.jsx), the tasks made from it, and Make tasks. Its menu edits and deletes it. `note` is the
 * list's copy, shown at once; the page then reads it fresh. `onChanged` tells the list that something changed.
 */
export function NoteScreen({ note: row, api, origin, onClose, onOpenTask, onThread, onSignedOut, onChanged, active = true }) {
  const [note, setNote] = useState(row);
  // The agent's conversation about this note, when it has one (kept on this phone), and how far it is there.
  const [thread, setThread] = useState(null);
  const [threadState, setThreadState] = useState(null);
  // The computer Agents is paired with (null: none), and the account's computers: an agent on any of them that
  // shares its Execute can take the note. `handing` says how far that is.
  const [computer, setComputer] = useState(null);
  const [computers, setComputers] = useState(() => cached(origin, "computers")?.data ?? null);
  const [handing, setHanding] = useState(null);
  // Your key for voice notes, whose service also sums a note up (null: no key on this phone).
  const [key, setKey] = useState(null);
  useEffect(() => {
    let live = true;
    voiceThreads.of(row.id).then((link) => { if (live) setThread(link); });
    pairedComputer().then((found) => { if (live) setComputer(found); });
    voiceKey.get().then((found) => { if (live) setKey(found); });
    api.computers().then(({ computers: next }) => {
      if (!live) return;
      setComputers(next);
      cache(origin, "computers", next);
    }, () => {
      // Offline, or no account: the paired computer alone.
    });
    return () => { live = false; };
  }, [api, origin, row.id]);
  // Asked while the note is open and its agent is at work; once the agent is done, the note is read again for what
  // it added.
  useEffect(() => {
    if (!thread || !active) return;
    let live = true;
    let timer = null;
    let worked = false;
    const look = async () => {
      const now = await threadNow(thread);
      if (!live) return;
      setThreadState(now?.state ?? null);
      if (now?.state === "working") {
        worked = true;
        timer = setTimeout(look, 4000);
      } else if (worked && now?.state === "idle") {
        api.note(row.id).then((answer) => { if (live) setNote(answer.note); }, () => {});
      }
    };
    look();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [thread, active, api, row.id]);
  const [busy, setBusy] = useState(null);
  const [editing, setEditing] = useState(false);
  const [sorting, setSorting] = useState(false);
  // Your areas and projects, for the mark next to Where and its sheet: the phone's last copy first.
  const [places, setPlaces] = useState(() => cached(origin, "places")?.data ?? null);
  const { ask, note: say, askText } = useSheet();

  const failed = useCallback((e) => {
    if (e instanceof SignedOut) onSignedOut?.();
    else {
      haptic.warning();
      say(e.message);
    }
  }, [onSignedOut, say]);

  useEffect(() => {
    let live = true;
    api.note(row.id).then((answer) => { if (live) setNote(answer.note); }, (e) => {
      if (!live) return;
      if (e instanceof SignedOut) onSignedOut?.();
      else if (e.status === 404 && /note/i.test(e.message)) {
        say("That note isn't there any more.");
        onChanged?.();
        onClose();
      }
      // Offline, or a server that can't be reached: the list's copy stays.
    });
    return () => { live = false; };
    // Read once when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, row.id]);

  useEffect(() => {
    if (!active || editing) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [active, editing, onClose]);

  /** Runs a change the server answers with the note. */
  async function change(what, run) {
    setBusy(what);
    try {
      const answer = await run();
      animateLayout();
      setNote(answer.note);
      onChanged?.();
      return true;
    } catch (e) {
      failed(e);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function check(line, checked) {
    const before = note.body;
    const body = setCheck(before, line, checked);
    if (body === before) return;
    haptic.select();
    setNote((n) => ({ ...n, body }));
    try {
      const answer = await api.updateNote(note.id, { body });
      setNote(answer.note);
      onChanged?.();
    } catch (e) {
      setNote((n) => ({ ...n, body: before }));
      failed(e);
    }
  }

  useEffect(() => {
    let live = true;
    api.newTaskOptions().then((next) => {
      if (!live) return;
      setPlaces(next);
      cache(origin, "places", next);
    }, () => {
      // Offline, or a PacedMind from before it: the last copy stays, and the note still says where it is.
    });
    return () => { live = false; };
  }, [api, origin]);

  function sort() {
    haptic.select();
    setSorting(true);
  }

  /** The computers whose agent could take this note: your account's that share their Execute, the one Agents uses first. */
  function agentComputers() {
    const list = (computers ?? []).filter((c) => c.takes !== "off" && Array.isArray(c.origins) && c.origins.length).map((c) => {
      const here = !!computer && (c.id === computer.id || c.origins.includes(computer.origin));
      return { id: c.id, name: c.name, origins: c.origins, online: !!c.online, here, ...(here ? { origin: computer.origin } : {}) };
    }).sort((a, b) => Number(b.here) - Number(a.here) || Number(b.online) - Number(a.online));
    // Paired with a code, or a list that isn't in yet: the paired computer still takes it.
    return computer && !list.some((c) => c.here) ? [{ name: computer.name, origin: computer.origin, online: true, here: true }, ...list] : list;
  }

  /**
   * Hands the note to an agent on `target` (one of agentComputers), as a voice note's is. A computer the phone has
   * no session with is asked through your account first, which may want a two-factor code or your yes there.
   */
  async function toAgent(target) {
    setBusy("agent");
    setHanding(`Handing it to ${target.name}…`);
    try {
      const started = await handTo(target, { id: voiceId(), text: note.body, note: note.id }, {
        api,
        askCode: (problem) => askText({
          title: problem ? "That code didn't work" : "Your two-factor code",
          message: problem ?? `${target.name} asks for a current code from your authenticator app before it lets your phone in.`,
          input: { placeholder: "6-digit code", keyboardType: "number-pad", maxLength: 6 },
          confirm: "Ask",
        }),
        onState: (text) => {
          setHanding(text);
          if (text.startsWith("Allow it on")) say(`PacedMind on ${target.name} shows your phone's request: allow it there.`);
        },
      });
      if (!started) return;
      const link = { ...started, note: note.id, at: Date.now() };
      await voiceThreads.add(link);
      haptic.success();
      animateLayout();
      setThread(link);
    } catch (e) {
      failed(e);
    } finally {
      setBusy(null);
      setHanding(null);
    }
  }

  /** Has the model of your key's service write the note's summary over your words (again: over the last one). */
  async function sumUp() {
    const said = wordsOf(note.body);
    setBusy("summary");
    try {
      const body = withSummary(said, await summarize(said, key), BODY_MAX);
      if (body === said) throw new Error("No summary came back. Try again in a moment.");
      const answer = await api.updateNote(note.id, { body });
      haptic.success();
      animateLayout();
      setNote(answer.note);
      onChanged?.();
    } catch (e) {
      failed(e);
    } finally {
      setBusy(null);
    }
  }

  function menu() {
    haptic.select();
    const said = wordsOf(note.body);
    const targets = busy === "agent" ? [] : agentComputers();
    ask({
      title: note.title,
      actions: [
        { text: "Edit", primary: true, onPress: () => setEditing(true) },
        ...(key && busy !== "summary" && worthSumming(said) ? [{ text: said === note.body ? "Summarise" : "Summarise again", onPress: sumUp }] : []),
        ...(targets.length === 1 ? [{ text: `Hand to an agent on ${targets[0].name}`, onPress: () => toAgent(targets[0]) }] : []),
        ...(targets.length > 1 ? [{ text: "Hand to an agent…", onPress: () => ask({
          title: "On which computer?",
          message: "Its agent reads the note, sums it up and makes its tasks.",
          actions: targets.map((c) => ({ text: c.online ? c.name : `${c.name} · offline`, onPress: () => toAgent(c) })),
        }) }] : []),
        { text: "Delete", destructive: true, onPress: () => ask({
          title: "Delete this note?",
          message: note.tasks.length ? "The tasks made from it stay." : "It can't be undone.",
          actions: [{ text: "Delete", destructive: true, onPress: async () => {
            try {
              await api.deleteNote(note.id);
              drafts.delete(note.id);
              onChanged?.();
              onClose();
            } catch (e) {
              failed(e);
            }
          } }],
        }) },
      ],
    });
  }

  const day = dateOf(note.createdAt);
  const made = [
    day.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short", ...(day.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }),
    note.createdAt.slice(11, 16), SOURCE[note.source], note.updatedAt !== note.createdAt ? "edited" : null,
  ].filter(Boolean).join(" · ");
  const area = areaOf(places, note);

  return (
    <Page title="Note" onBack={onClose} bottom={60} right={<RoundButton icon={ICON.more} label="Edit or delete" size={46} onPress={menu} />}
      foot={editing && <NoteBox draft={note.id} initial={note.body} edit onClose={() => setEditing(false)}
        onSave={async (body) => {
          const answer = await api.updateNote(note.id, { body });
          setNote(answer.note);
          onChanged?.();
        }} />}>
        <View style={styles.madeLine}>
          {note.source === "voice" && <Icon d={ICON.mic} size={14} width={1.8} color={COLOR.dim} />}
          <Text style={styles.madeText}>{made}</Text>
        </View>
        <Markdown text={note.body} onCheck={check} />

        <Group style={styles.facts}>
          {busy === "summary" && <Fact icon={ICON.spark} label="Summary" value="Writing it…" />}
          {(thread || busy === "agent") && <Fact icon={ICON.spark} label="Agent"
            value={busy === "agent" ? handing ?? "Handing it over…" : `${thread.computer} · ${THREAD_WORDS[threadState] ?? "Open the conversation"}`}
            onPress={thread && busy !== "agent" ? () => onThread?.(thread) : undefined} />}
          <Fact icon={ICON.box} label="Where" value={note.place ?? "Not sorted"} onPress={sort} last
            mark={area ? <AreaMark area={area} origin={origin} size={22} /> : note.place ? <AreaMark area={{ name: note.place, color: note.color }} size={22} /> : null} />
        </Group>
        <PlaceSheet open={sorting} places={places} value={note} origin={origin} onClose={() => setSorting(false)}
          onChoose={(next) => change("place", () => api.updateNote(note.id, next))} />

        {note.tasks.length > 0 && <Group label="Tasks from this note" count={note.tasks.length} style={styles.tasks}>
          {note.tasks.map((t, i) => (
            <Row key={t.id} label={t.title} title={t.title} meta={t.key} muted={t.done} last={i === note.tasks.length - 1} chevron
              start={<View style={[styles.ring, styles.ringRow, t.done && styles.ringDone]} />} onPress={() => onOpenTask(t)} />
          ))}
        </Group>}
        <Button label={note.tasks.length ? "Make tasks from what's new" : "Make tasks"} icon={ICON.plus} busy={busy === "tasks"} style={styles.makeWide}
          onPress={() => {
            haptic.select();
            change("tasks", () => api.noteTasks(note.id)).then((ok) => { if (ok) haptic.success(); });
          }} />
        <Text style={styles.hint}>One task for each list item that isn’t checked off. A note without a list becomes one task. They go where the note is sorted.</Text>
    </Page>
  );
}

/**
 * The box a note is written in, over the keyboard: a new one, or (`edit`) one you change, starting from `initial`.
 * `onSave(text)` saves it; what it throws shows under the text. Closed without saving, the text waits as a draft
 * (`draft`: "new" or the note's id) and is there when the box opens again.
 */
function NoteBox({ draft, initial = "", edit, onClose, onSave }) {
  const { locked } = useLock();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const [text, setText] = useState(() => drafts.get(draft) ?? initial);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  // The microphone has the bar while it records; a note with something said in it is a voice note.
  const [dictating, setDictating] = useState(false);
  const [voiced, setVoiced] = useState(false);
  const [rise] = useState(() => new Animated.Value(reduced ? 1 : 0));

  useEffect(() => {
    if (!reduced) Animated.timing(rise, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [rise, reduced]);

  function close() {
    if (text.trim() && text !== initial) drafts.set(draft, text);
    else drafts.delete(draft);
    onClose();
  }

  async function submit() {
    const value = text.trim();
    if (!value || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await onSave(value, voiced);
      drafts.delete(draft);
      haptic.success();
      onClose();
    } catch (e) {
      haptic.warning();
      setProblem(e instanceof SignedOut ? "Sign in again first." : e.message);
      setBusy(false);
    }
  }

  const ready = !!text.trim() && !(edit && text.trim() === initial.trim());
  return (
    <Modal visible={!locked} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
      <KeyboardAvoidingView behavior="padding" style={styles.modal}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close, keeping what you wrote as a draft" onPress={close} />
        <Animated.View accessibilityViewIsModal style={[styles.box, { marginBottom: insets.bottom + 10,
          transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [36, 0] }) }] }]}>
          <TextInput value={text} onChangeText={(v) => { setText(v); setProblem(null); }} autoFocus multiline maxLength={BODY_MAX}
            placeholder="Write a note…" placeholderTextColor={COLOR.dim} accessibilityLabel={edit ? "The note's text" : "New note"}
            style={[styles.input, { maxHeight: height * (edit ? 0.5 : 0.36) }]} />
          {problem && <Text style={styles.problem} accessibilityLiveRegion="polite">{problem}</Text>}
          <View style={styles.bar}>
            <Dictate onActive={setDictating} onProblem={setProblem} onText={(said) => {
              setText((now) => (now.trim() ? `${now.replace(/\s+$/, "")} ${said}` : said).slice(0, BODY_MAX));
              setVoiced(true);
              setProblem(null);
            }} />
            {!dictating && <>
              <View style={styles.barHint} />
              <Pressable accessibilityRole="button" accessibilityLabel={edit ? "Save the note" : "Keep the note"} accessibilityState={{ disabled: !ready, busy }}
                disabled={!ready || busy} onPress={submit} hitSlop={6} style={({ pressed }) => [styles.send, !ready && styles.sendOff, pressed && styles.pressed]}>
                {busy ? <ActivityIndicator color={COLOR.onLight} /> : <Icon d={edit ? ICON.check : ICON.up} size={20} width={2.4} color={COLOR.onLight} />}
              </Pressable>
            </>}
          </View>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLOR.bg },
  // Under the menu's button and the tab's name floating at the top, and over the bar and the tabs at the foot.
  scroll: { paddingHorizontal: EDGE, paddingTop: HEAD_H + 8, paddingBottom: TAB_H + COMPOSER_H + 56 },
  filters: { flexDirection: "row", gap: 6, marginLeft: -4 },
  filter: { height: 36, borderRadius: 18, paddingHorizontal: 15, justifyContent: "center" },
  filterOn: { backgroundColor: "rgba(255,255,255,0.13)" },
  filterText: { color: COLOR.mut, fontSize: 14.5, fontWeight: "500" },
  filterTextOn: { color: COLOR.ink },
  pressed: { opacity: 0.6 },
  stale: { color: COLOR.dim, fontSize: 13, marginTop: 12 },
  day: { marginTop: 24 },
  dayLabel: { marginBottom: 2 },
  card: { ...SURFACE, height: CARD_H, paddingHorizontal: 17, paddingTop: 15, paddingBottom: CARD_FOOT, marginTop: 10, overflow: "hidden" },
  cardPressed: { opacity: 0.9, transform: [{ scale: 0.985 }] },
  loading: { gap: 10, marginTop: 14 },
  cardTitle: { color: COLOR.strong, fontSize: 16.5, lineHeight: 22, fontWeight: "600" },
  cardBody: { flex: 1, overflow: "hidden", marginTop: 7, gap: 5 },
  cardLine: { color: COLOR.mut, fontSize: 14.5, lineHeight: 20 },
  cardHead: { color: COLOR.fg2, fontWeight: "500" },
  cardItem: { flexDirection: "row", alignItems: "center", gap: 9 },
  cardItemText: { flex: 1 },
  cardBox: { width: 15, height: 15, borderRadius: 4.5, borderWidth: 1.5, borderColor: COLOR.mut2, alignItems: "center", justifyContent: "center" },
  cardBoxOn: { backgroundColor: COLOR.mut2 },
  cardDot: { width: 5, height: 5, borderRadius: 2.5, marginHorizontal: 5, backgroundColor: COLOR.dim },
  cardFade: { position: "absolute", left: 0, right: 0, bottom: CARD_FOOT - 6, height: CARD_FADE },
  cardFoot: { position: "absolute", left: 17, right: 17, bottom: 0, height: CARD_FOOT, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  cardAbout: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  cardAboutText: { color: COLOR.dim, fontSize: 13, flexShrink: 1 },
  cardMade: { color: COLOR.mut2, fontSize: 13 },
  doneText: { color: COLOR.dim, textDecorationLine: "line-through" },
  ring: { width: 14, height: 14, borderRadius: 7, borderWidth: 1.5, borderColor: COLOR.mut2 },
  ringRow: { width: 20, height: 20, borderRadius: 10 },
  ringDone: { backgroundColor: COLOR.mut2 },
  // A note's page.
  madeLine: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 16 },
  madeText: { color: COLOR.dim, fontSize: 13.5 },
  facts: { marginTop: 30 },
  tasks: { marginTop: 26 },
  makeWide: { marginTop: 26 },
  hint: { color: COLOR.dim, fontSize: 13, lineHeight: 19, marginTop: 12 },
  // The box over the keyboard, as the new task's.
  modal: { flex: 1, justifyContent: "flex-end", backgroundColor: SCRIM },
  box: { marginHorizontal: 12, borderRadius: 26, backgroundColor: "#2a2a2c", borderWidth: 1, borderColor: HAIRLINE, paddingTop: 12, paddingBottom: 10, paddingHorizontal: 18 },
  input: { color: COLOR.strong, fontSize: 17, lineHeight: 25, minHeight: 100, paddingVertical: 6, paddingHorizontal: 0, textAlignVertical: "top" },
  problem: { color: COLOR.danger, fontSize: 14, lineHeight: 20, marginTop: 10 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 12, marginRight: -6 },
  barHint: { flex: 1 },
  send: { width: 38, height: 38, borderRadius: 19, backgroundColor: COLOR.strong, alignItems: "center", justifyContent: "center" },
  sendOff: { opacity: 0.3 },
});
