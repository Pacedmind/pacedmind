import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { getRandomBytes } from "expo-crypto";
import { NeedsCode, SignedOut, cache, cached } from "./api";
import { pairKey, unseal } from "./pairing-crypto.cjs";
import { pairUrl, sealedPairing } from "./navigation.cjs";
import { COLOR, EDGE, ICON, INSET, Icon, SUBTITLE, SURFACE, TYPE, animateLayout, haptic } from "./theme";
import { LoadingGroup } from "./tasks";
import { Button, Empty, Group, PageHead, Row } from "./ui";
import { useSheet } from "./sheet";

const POLL_MS = 1500;
const WAIT_MS = 10 * 60_000;
const SYSTEM = { windows: "Windows", macos: "Mac", linux: "Linux" };

/** What the phone calls itself where the computer asks you: its model. */
const phoneName = () => String(Platform.constants?.Model ?? (Platform.OS === "ios" ? "iPhone" : "Android phone")).slice(0, 60);

/** Whether the phone gets through to an origin within a couple of seconds (any answer will do). */
async function reaches(origin) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 2500);
  try {
    await fetch(`${origin}/`, { method: "GET", signal: abort.signal, credentials: "omit" });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** A computer's line under its name: whether you can use its agents from here, and if not, what to change there. */
function status(c) {
  if (c.takes === "off") return "Doesn't take requests from elsewhere";
  if (!c.origins) return c.online ? "Online · Execute isn't shared" : "Offline";
  return `${c.online ? "Online" : "Offline"} · ${c.takes === "ask" ? "Asks you there" : "Answers by itself"}`;
}

/**
 * Your computers, for the Agents tab: pick one and the phone asks it for its Execute through your account (the way
 * another computer does, src/server/execute/phone.ts). The phone makes a key for the request and keeps it; the
 * computer decides by its setting for requests from elsewhere (it may ask you there) and answers with its one-time
 * pairing code sealed to that key, which only the phone opens. Then the Execute view pairs at the computer's own
 * address: its tailnet's when the phone reaches it, else its Wi-Fi's. `onPaired(origin, url, name, id)` takes it from there.
 * `autoPair` (a computer's id, or its ids) asks that computer once the list is in: when it forgot this phone, or when
 * a new thread's Run on in Execute picked it.
 */
export function Computers({ api, origin, paired, onPaired, onCode, onSignedOut, autoPair }) {
  const [computers, setComputers] = useState(() => cached(origin, "computers")?.data ?? null);
  const [error, setError] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  // { computer, state: "asking" | "waiting" | "opening" | "failed", asks?, note?, id? }
  const [pairing, setPairing] = useState(null);
  const cancelled = useRef(null);
  const autoAsked = useRef(false);
  const { note, askText } = useSheet();

  const refresh = useCallback(() => api.computers().then(({ computers: next }) => {
    setComputers(next);
    setError(null);
    cache(origin, "computers", next);
  }, (e) => {
    if (e instanceof SignedOut) onSignedOut?.();
    else setError(e.message);
  }), [api, origin, onSignedOut]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (!autoPair || autoAsked.current || !computers) return;
    const ids = Array.isArray(autoPair) ? autoPair : [autoPair];
    const computer = computers.find((c) => ids.includes(c.id));
    if (!computer) return;
    autoAsked.current = true;
    pair(computer);
  });
  // Leaving the screen takes back a request still waiting.
  useEffect(() => () => cancelled.current?.(), []);

  async function pull() {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }

  function show(next) {
    animateLayout();
    setPairing(next);
  }

  async function pair(computer) {
    if (pairing && pairing.state !== "failed") return;
    if (computer.takes === "off") {
      note(`${computer.name} doesn't take requests from elsewhere. Change that there, in Settings → Computers.`);
      return;
    }
    if (!computer.origins) {
      note(`Turn on Execute on your other computers on ${computer.name}: Settings → General.`);
      return;
    }
    let stop = false;
    let requestId = null;
    cancelled.current = () => {
      stop = true;
      if (requestId) api.withdrawPair(requestId).catch(() => {});
    };
    show({ computer, state: "asking" });
    try {
      const key = pairKey(getRandomBytes(32));
      let code = null;
      let request = null;
      while (!request) {
        try {
          request = await api.askToPair({ deviceId: computer.id, publicKey: key.publicKey, code, name: phoneName() });
        } catch (e) {
          if (!(e instanceof NeedsCode)) throw e;
          code = await askText({
            title: code ? "That code didn't work" : "Your two-factor code",
            message: code ? e.message : `${computer.name} asks for a current code from your authenticator app before it lets your phone in.`,
            input: { placeholder: "6-digit code", keyboardType: "number-pad", maxLength: 6 },
            confirm: "Ask",
          });
          if (!code || stop) {
            show(null);
            return;
          }
        }
      }
      requestId = request.id;
      show({ computer, state: "waiting", asks: request.asks, id: request.id });
      const until = Date.now() + WAIT_MS;
      let answer = { state: "waiting" };
      while (!stop && answer.state === "waiting" && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (stop) return;
        answer = await api.pairState(request.id).catch((e) => (e instanceof SignedOut ? { state: "gone", note: e.message } : { state: "waiting" }));
      }
      if (stop) return;
      requestId = null;
      if (answer.state !== "sent") {
        const why = answer.note ?? (answer.state === "refused" ? `${computer.name} refused.` : `${computer.name} didn't answer in time.`);
        show({ computer, state: "failed", note: why });
        return;
      }
      let found;
      try {
        found = sealedPairing(unseal(request.id, key.privateKey, answer.sealed));
      } catch {
        found = null;
      }
      if (!found) {
        show({ computer, state: "failed", note: `${computer.name}'s answer couldn't be opened here. Ask again.` });
        return;
      }
      show({ computer, state: "opening" });
      const ok = await Promise.all(found.origins.map(reaches));
      const at = found.origins[ok.indexOf(true)] ?? found.origins[0];
      haptic.success();
      cancelled.current = null;
      show(null);
      onPaired(at, pairUrl(at, found.code), computer.name, computer.id);
    } catch (e) {
      if (!stop) show({ computer, state: "failed", note: e.message });
    }
  }

  function cancel() {
    cancelled.current?.();
    cancelled.current = null;
    show(null);
  }

  const busy = pairing && pairing.state !== "failed";
  return (
    <ScrollView contentContainerStyle={styles.scroll}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={pull} tintColor={COLOR.mut} colors={[COLOR.accent]} progressBackgroundColor={COLOR.ctl} />}>
      <PageHead bare title="Your agents">
        <Text style={[SUBTITLE, styles.lead]}>
          Pick a computer to see and start its agents&apos; threads here. Your phone needs the same Wi-Fi, or Tailscale on both.
        </Text>
      </PageHead>

      {/* Where a request to a computer stands, on its own surface; its one main action (Try again) in white. */}
      {pairing && <Group>
        <View style={styles.status}>
          {pairing.state === "failed"
            ? <Text style={styles.statusTitle}>Couldn&apos;t use {pairing.computer.name}</Text>
            : <View style={styles.statusRow}>
              <ActivityIndicator color={COLOR.mut} />
              <Text style={styles.statusTitle}>
                {pairing.state === "opening" ? `Connecting to ${pairing.computer.name}…` : `Asking ${pairing.computer.name}…`}
              </Text>
            </View>}
          <Text style={styles.statusText}>
            {pairing.state === "failed" ? pairing.note
              : pairing.state === "waiting" && pairing.asks ? `Allow it on ${pairing.computer.name}: PacedMind there shows your phone's request.`
                : pairing.state === "opening" ? "Finding the address your phone reaches." : "It answers within a few seconds while PacedMind is open there."}
          </Text>
          <View style={styles.statusButtons}>
            {pairing.state === "failed"
              ? <>
                <Button small label="Close" onPress={() => show(null)} />
                <Button small kind="primary" label="Try again" onPress={() => pair(pairing.computer)} />
              </>
              : <Button small label="Cancel" onPress={cancel} />}
          </View>
        </View>
      </Group>}

      {error && <Text style={styles.error} accessibilityLiveRegion="polite">{error}</Text>}
      {!computers && !error && <LoadingGroup rows={3} />}
      {/* A computer per row, its dot when it's online; while a request is out, the rows wait. */}
      {computers && computers.length > 0 && <Group>
        {computers.map((c, i) => {
          const here = !!paired && !!c.origins?.includes(paired);
          const usable = c.takes !== "off" && !!c.origins;
          return (
            <Row key={c.id} label={`${c.name}, ${status(c)}`} onPress={busy ? undefined : () => pair(c)} last={i === computers.length - 1}
              start={<View style={[styles.icon, usable && styles.iconOn]}>
                <Icon d={ICON.computer} size={22} color={usable ? COLOR.strong : COLOR.mut2} />
                {c.online && <View style={styles.online} />}
              </View>}
              title={c.name} meta={`${SYSTEM[c.platform] ?? c.platform} · ${here ? "This phone uses it" : status(c)}`}
              end={here ? <Icon d={ICON.check} size={20} color={COLOR.accentFg} width={2.4} /> : null} chevron={!here} />
          );
        })}
      </Group>}
      {computers && !computers.length && <Empty title="No computer to use yet"
        text="Open PacedMind on your computer, signed in to this account, and turn on Execute on your other computers in Settings → General." />}

      <Button kind="quiet" icon={ICON.key} label="Use a pairing code instead" onPress={onCode} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // The Agents tab already stops above the tab bar (App.jsx aboveTabs).
  scroll: { paddingHorizontal: EDGE, paddingTop: 18, paddingBottom: 40 },
  lead: { lineHeight: 20, marginTop: 6 },
  status: { padding: INSET, gap: 8 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  statusTitle: { color: COLOR.strong, fontSize: 17, flexShrink: 1 },
  statusText: { color: COLOR.mut2, fontSize: 14.5, lineHeight: 21 },
  statusButtons: { flexDirection: "row", justifyContent: "flex-end", gap: 10, marginTop: 8 },
  error: { color: COLOR.dim, fontSize: TYPE.meta, marginBottom: 16 },
  icon: { width: 42, height: 42, borderRadius: 21, backgroundColor: COLOR.ctl, alignItems: "center", justifyContent: "center" },
  iconOn: { backgroundColor: COLOR.lineStrong },
  // On the round's edge, as a presence dot sits.
  online: { position: "absolute", right: 0, bottom: 0, width: 12, height: 12, borderRadius: 6, backgroundColor: COLOR.fg2, borderWidth: 2, borderColor: SURFACE.backgroundColor },
});
