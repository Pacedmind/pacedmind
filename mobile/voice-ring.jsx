import { useEffect } from "react";
import { BlendMode, BlurStyle, Canvas, PaintStyle, Picture, Skia, createPicture } from "@shopify/react-native-skia";
import { useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { COLOR } from "./theme";

/**
 * A voice note's shape: a ring of fine threads. In silence they lie on one another as a single still circle. Your
 * voice pulls them apart into a ribbon that swells where it's loud: each word starts at the top and runs down both
 * sides, so the ring carries the last half second of what you said, nothing added (the threads only spread as far as
 * the microphone's level says). While it's written down, one swell travels around the ring instead.
 *
 * One Skia canvas drawn on the UI thread, as the dot display is. `level` is how loud it is now (a shared value, 0 to
 * 1), `phase` the take's ("recording", "working", "failed", anything else is still), `size` the square it has.
 */
const THREADS = 28;
const POINTS = 84;
/** How many past moments the ring holds, one a frame: about half a second from the top to the bottom. */
const PAST = 34;
const STILL = 0;
const RECORDING = 1;
const WORKING = 2;
const OFF = 3;

// Each point's place on the circle (from the top, clockwise) and how far it is from the top (0 to 1).
// `ALONG` is which past moment a point shows (0 the newest, at the top; PAST - 1 at the bottom), eased so the two
// sides meet without a corner at either end.
const SIN = [];
const COS = [];
const ALONG = [];
for (let i = 0; i < POINTS; i++) {
  const angle = (i / POINTS) * Math.PI * 2;
  SIN.push(Math.sin(angle));
  COS.push(Math.cos(angle));
  ALONG.push(((1 - Math.cos(Math.min(angle, Math.PI * 2 - angle))) / 2) * (PAST - 1));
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
      next.unshift(last + (Math.max(0, Math.min(1, level.get())) - last) * 0.45);
      past.set(next);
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
    const turn = (t * 2.6) % (Math.PI * 2);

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
    for (let k = 0; k < THREADS; k++) {
      // Where this thread lies in the ribbon: -0.5 (inside) to 0.5 (outside).
      const lane = k / (THREADS - 1) - 0.5;
      line.reset();
      for (let at = 0; at < POINTS; at++) {
        const angle = (at / POINTS) * Math.PI * 2;
        let swell = 0;
        if (now === RECORDING) {
          const first = Math.floor(ALONG[at]);
          const a = heard[first] ?? 0;
          const then = a + ((heard[first + 1] ?? 0) - a) * (ALONG[at] - first);
          swell = loud * 0.3 + then * 0.7;
        } else if (now === WORKING) {
          let away = Math.abs(angle - turn);
          if (away > Math.PI) away = Math.PI * 2 - away;
          swell = 0.5 * Math.exp(-(away * away) / 0.42);
        }
        const wave = 0.5 * Math.sin(2 * angle + t * 0.9 + lane * 2.3)
          + 0.32 * Math.sin(3 * angle - t * 1.4 + lane * 3.4 + 1.7)
          + 0.18 * Math.sin(5 * angle + t * 2.2 + lane * 4.6 + 0.6);
        const r = radius + swell * (reach * (wave + lane * 1.5) + 5)
          + (now === OFF || reduced ? 0 : 1.1 * Math.sin(3 * angle + t * 0.7 + lane * 3));
        const x = center + r * SIN[at];
        const y = center - r * COS[at];
        if (at === 0) line.moveTo(x, y);
        else line.lineTo(x, y);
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
