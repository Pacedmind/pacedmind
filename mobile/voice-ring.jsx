import { useEffect } from "react";
import { BlendMode, BlurStyle, Canvas, PaintStyle, Picture, Skia, createPicture } from "@shopify/react-native-skia";
import { useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { COLOR } from "./theme";

/**
 * A voice note's shape: a ring of fine threads. In silence they lie on one another as a single still circle. Your
 * voice pulls them apart into a ribbon that swells where it's loud, nothing added (the threads only spread as far as
 * the microphone's level says). The place where a word lands travels around the ring, faster the louder you are, and
 * what you said in the last half second trails behind it. The ribbon is twisted, so its threads cross over as it
 * turns, and after each pause the next words spread another way: more or fewer twists, other waves.
 * While it's written down, one swell travels around the ring instead.
 *
 * One Skia canvas drawn on the UI thread, as the dot display is. `level` is how loud it is now (a shared value, 0 to
 * 1), `phase` the take's ("recording", "working", "failed", anything else is still), `size` the square it has.
 */
const THREADS = 28;
const POINTS = 84;
/** How many past moments the ring holds, one a frame: about half a second from where a word lands to the end of its trail. */
const PAST = 34;
/** How much of the ring the trail behind that place takes; the rest rises to it from the front. */
const TRAIL = 0.72;
/** How fast that place goes around (radians a second): a drift in silence, and this much more at the loudest. */
const DRIFT = 0.5;
const CARRIED = 2.6;
const FULL = Math.PI * 2;
const STILL = 0;
const RECORDING = 1;
const WORKING = 2;
const OFF = 3;

// Each point's place on the circle, from the top, clockwise.
const SIN = [];
const COS = [];
for (let i = 0; i < POINTS; i++) {
  const angle = (i / POINTS) * FULL;
  SIN.push(Math.sin(angle));
  COS.push(Math.cos(angle));
}
const STROKE = PaintStyle.Stroke;
const PLUS = BlendMode.Plus;
const SOFT = BlurStyle.Normal;

export function VoiceRing({ level, phase, size, reduced }) {
  const center = size / 2;
  const radius = size * 0.25;
  const reach = size * 0.15;
  const time = useSharedValue(0);
  // How loud each past frame was, the newest first: the level itself, eased over a couple of frames so a word's edge
  // is a slope on the ring and not a step.
  const past = useSharedValue([]);
  // Where on the ring the newest moment lands, and which way of spreading the ribbon has (it changes while the ring
  // rests, so nothing jumps).
  const head = useSharedValue(0);
  const manner = useSharedValue(0);
  const rested = useSharedValue(true);
  const mode = useSharedValue(STILL);
  useEffect(() => {
    mode.set(phase === "recording" ? RECORDING : phase === "working" ? WORKING : phase === "failed" ? OFF : STILL);
  }, [phase, mode]);

  const frames = useFrameCallback((frame) => {
    "worklet";
    if (mode.get() === RECORDING) {
      const before = past.get();
      const last = before[0] ?? 0;
      const next = before.slice(0, PAST - 1);
      next.unshift(last + (Math.max(0, Math.min(1, level.get())) - last) * 0.4);
      past.set(next);
      const seconds = Math.min(0.05, (frame.timeSincePreviousFrame ?? 16) / 1000);
      head.set((head.get() + seconds * (DRIFT + CARRIED * next[0])) % FULL);
      let most = 0;
      for (let i = 0; i < next.length; i++) if (next[i] > most) most = next[i];
      if (most < 0.04 && !rested.get()) {
        rested.set(true);
        manner.set(manner.get() + 1);
      } else if (most > 0.12) rested.set(false);
    } else if (past.get().length) past.set([]);
    time.set(frame.timestamp);
  }, false);
  useEffect(() => {
    frames.setActive(!reduced);
    return () => frames.setActive(false);
  }, [frames, reduced]);

  const picture = useDerivedValue(() => createPicture((canvas) => {
    const t = time.get() / 1000;
    const now = mode.get();
    const heard = past.get();
    const loud = now === RECORDING ? heard[0] ?? 0 : 0;
    const turn = (t * 2.6) % FULL;
    const at0 = now === RECORDING ? head.get() : 0;
    // This stretch's way of spreading: how often the ribbon is twisted, and where its waves stand.
    const way = manner.get();
    const twists = 1 + (way % 3);
    const stand = (way * 2.399963) % FULL;
    const lean = (way * 4.712389) % FULL;

    // How far each point of the ring is pulled apart, and which side of the ribbon is outside there: the same for
    // every thread, so worked out once.
    const swells = [];
    const sides = [];
    for (let at = 0; at < POINTS; at++) {
      const angle = (at / POINTS) * FULL;
      let swell = 0;
      if (now === RECORDING) {
        // Behind the place the newest moment lands, the moments before it; in front, a short rise to it.
        const behind = (((at0 - angle) % FULL) + FULL) % FULL;
        const part = behind <= TRAIL * FULL ? behind / (TRAIL * FULL) : (FULL - behind) / ((1 - TRAIL) * FULL);
        const along = ((1 - Math.cos(Math.PI * part)) / 2) * (PAST - 1);
        const first = Math.floor(along);
        const a = heard[first] ?? 0;
        const then = a + ((heard[first + 1] ?? 0) - a) * (along - first);
        swell = loud * 0.22 + then * 0.78;
      } else if (now === WORKING) {
        let away = Math.abs(angle - turn);
        if (away > Math.PI) away = FULL - away;
        swell = 0.5 * Math.exp(-(away * away) / 0.42);
      }
      swells.push(swell);
      sides.push(Math.cos(twists * (angle - at0 * 0.6) + lean + t * 0.35));
    }

    // A soft light under the ring, as bright as the voice.
    const glow = Skia.Paint();
    glow.setAntiAlias(true);
    glow.setStyle(STROKE);
    glow.setColor(Skia.Color(COLOR.strong));
    glow.setStrokeWidth(10 + loud * 26);
    glow.setAlphaf(now === OFF ? 0 : 0.05 + loud * 0.2);
    glow.setMaskFilter(Skia.MaskFilter.MakeBlur(SOFT, 16, true));
    canvas.drawCircle(center, center, radius + loud * 6, glow);

    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    paint.setStyle(STROKE);
    paint.setStrokeWidth(1.15);
    paint.setBlendMode(PLUS);
    paint.setColor(Skia.Color(now === OFF ? COLOR.faint : COLOR.strong));
    const line = Skia.PathBuilder.Make();
    const xs = [];
    const ys = [];
    // The waves turn with the ring, at their own pace, so they never stand the same way twice.
    const drift = at0 * 0.45;
    for (let k = 0; k < THREADS; k++) {
      // Where this thread lies in the ribbon: -0.5 (one edge) to 0.5 (the other).
      const lane = k / (THREADS - 1) - 0.5;
      line.reset();
      for (let at = 0; at < POINTS; at++) {
        const angle = (at / POINTS) * FULL;
        const wave = 0.5 * Math.sin(2 * (angle + drift) + stand + t * 0.9 + lane * 2.3)
          + 0.32 * Math.sin(3 * (angle - drift) - t * 1.4 + lane * 3.4 + 1.7 + lean)
          + 0.18 * Math.sin(5 * angle + t * 2.2 + lane * 4.6 + 0.6);
        const r = radius + swells[at] * (reach * (wave * 0.8 + lane * 1.7 * sides[at]) + 5)
          + (now === OFF || reduced ? 0 : 1.1 * Math.sin(3 * angle + t * 0.7 + lane * 3));
        xs[at] = center + r * SIN[at];
        ys[at] = center - r * COS[at];
      }
      // A curve through the middle of every two points, bent at the points: no corners, however sharp a word starts.
      line.moveTo((xs[POINTS - 1] + xs[0]) / 2, (ys[POINTS - 1] + ys[0]) / 2);
      for (let at = 0; at < POINTS; at++) {
        const next = (at + 1) % POINTS;
        line.quadTo(xs[at], ys[at], (xs[at] + xs[next]) / 2, (ys[at] + ys[next]) / 2);
      }
      line.close();
      // The middle threads are the brightest; lying together they add up to one white line.
      const middle = 1 - Math.abs(lane) * 2;
      paint.setAlphaf(0.12 + 0.34 * middle * middle);
      canvas.drawPath(line.build(), paint);
    }
  }, { width: size, height: size }));

  return (
    <Canvas style={{ width: size, height: size }} pointerEvents="none">
      <Picture picture={picture} />
    </Canvas>
  );
}
