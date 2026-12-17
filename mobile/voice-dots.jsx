import { useEffect, useMemo } from "react";
import { Canvas, Picture, Skia, createPicture } from "@shopify/react-native-skia";
import { useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { COLOR } from "./theme";

/**
 * A voice note's shape in dots, for a Home that shows today in dots (dots.jsx): the same field of LEDs, as wide as the
 * screen. What you say runs across it from the right as bars of light around the middle row: each bar is how loud
 * it was at that moment, nothing added, so the picture is your voice, and a pause is a flat stretch. Bars dim as they
 * age; while it's written down a wave runs along the middle instead. One Skia canvas drawn on the UI
 * thread, as the dot display is.
 *
 * `level` is how loud it is now (a shared value, 0 to 1), `phase` the take's ("recording", "working", anything else
 * is still), `width` the room it has.
 */
const PITCH = 6;
const R = 2.05;
const ROWS = 33;
const MID = (ROWS - 1) / 2;
const OFF = "#141416";
/** A column of the past for each of these: the screen holds about three seconds of what you said. */
const STEP_MS = 50;
const FRAME_MS = 1000 / 30 - 1;
const STILL = 0;
const RECORDING = 1;
const WORKING = 2;

export function VoiceDots({ level, phase, width, reduced }) {
  const cols = Math.floor(width / PITCH);
  const w = cols * PITCH;
  const h = ROWS * PITCH;
  const time = useSharedValue(0);
  // How loud each past moment was, the newest last.
  const past = useSharedValue([]);
  const steppedAt = useSharedValue(0);
  const mode = useSharedValue(STILL);
  useEffect(() => {
    mode.set(phase === "recording" ? RECORDING : phase === "working" ? WORKING : STILL);
  }, [phase, mode]);

  const frames = useFrameCallback((frame) => {
    "worklet";
    const t = frame.timestamp;
    if (mode.get() === RECORDING && t - steppedAt.get() >= STEP_MS) {
      steppedAt.set(t);
      const next = past.get().slice(-(cols - 5));
      next.push(Math.max(0, Math.min(1, level.get())));
      past.set(next);
    }
    if (t - time.get() >= FRAME_MS) time.set(t);
  }, false);
  useEffect(() => {
    frames.setActive(!reduced);
    return () => frames.setActive(false);
  }, [frames, reduced]);

  // The dark dots, drawn once, fading toward the edges.
  const grid = useMemo(() => createPicture((canvas) => {
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    paint.setColor(Skia.Color(OFF));
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < ROWS; r++) {
        const edge = Math.min(Math.min(c, cols - 1 - c) / 4, Math.min(r, ROWS - 1 - r) / 3);
        paint.setAlphaf(Math.min(1, 0.2 + 0.8 * edge));
        canvas.drawCircle(c * PITCH + PITCH / 2, r * PITCH + PITCH / 2, R, paint);
      }
    }
  }, { width: w, height: h }), [cols, w, h]);

  const lit = useDerivedValue(() => createPicture((canvas) => {
    const t = time.get();
    const now = mode.get();
    const bars = past.get();
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    paint.setColor(Skia.Color(COLOR.strong));
    const first = 2;
    const last = cols - 3;
    const dot = (c, r, a) => {
      if (a <= 0.02) return;
      paint.setAlphaf(Math.min(1, a));
      canvas.drawCircle(c * PITCH + PITCH / 2, r * PITCH + PITCH / 2, R, paint);
    };

    // The middle row, faintly lit: where the bars stand.
    for (let c = first; c <= last; c++) dot(c, MID, 0.2);

    // What was said: the newest at the right, each bar up and down from the middle, its tips dimmer.
    const dim = now === RECORDING ? 1 : 0.22;
    const reach = MID - 2;
    for (let i = 0; i < bars.length; i++) {
      const c = last - (bars.length - 1 - i);
      if (c < first) continue;
      const age = 0.3 + 0.7 * ((c - first) / Math.max(1, last - first));
      const tall = Math.round(bars[i] * reach);
      for (let k = 0; k <= tall; k++) {
        const a = dim * age * (1 - 0.6 * (k / (reach + 1)));
        dot(c, MID - k, a);
        if (k > 0) dot(c, MID + k, a);
      }
    }

    // Written down: a wave along the middle, running to the right, flat at both ends.
    if (now === WORKING) {
      for (let c = first; c <= last; c++) {
        const taper = Math.sin((Math.PI * (c - first)) / Math.max(1, last - first));
        const y = Math.sin(c / 4.4 - t / 240) * 3.4 * taper;
        const r = Math.round(MID + y);
        dot(c, r, 0.95);
        dot(c, r + (y > 0 ? -1 : 1), 0.28);
      }
    }
  }, { width: w, height: h }));

  return (
    <Canvas style={{ width: w, height: h }} pointerEvents="none">
      <Picture picture={grid} />
      <Picture picture={lit} />
    </Canvas>
  );
}
