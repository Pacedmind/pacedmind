import { useEffect, useState } from "react";
import { Animated, Easing, StyleSheet } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { COLOR, useReducedMotion } from "./theme";

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedPath = Animated.createAnimatedComponent(Path);
// PacedMind's connected pd (public/brand/pacedmind-emblem.svg): a ring, the p's stem down from its left, the d's up
// from its right.
const RING = 2 * Math.PI * 48;
const STEM = 120;

/**
 * The app opening: PacedMind's mark draws itself where the system's splash left its icon, then fades as Home shows.
 * It waits for `ready` (Home has something to show), at most a little over a second.
 */
export function Opening({ ready, onDone }) {
  const reduced = useReducedMotion();
  const [draw] = useState(() => new Animated.Value(0));
  const [out] = useState(() => new Animated.Value(1));
  const [drawn, setDrawn] = useState(false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    Animated.timing(draw, { toValue: 1, duration: reduced ? 1 : 560, easing: Easing.inOut(Easing.cubic), useNativeDriver: false })
      .start(() => setDrawn(true));
    const timer = setTimeout(() => setLate(true), 1300);
    return () => clearTimeout(timer);
  }, [draw, reduced]);
  useEffect(() => {
    if (!drawn || !(ready || late)) return;
    Animated.timing(out, { toValue: 0, duration: reduced ? 1 : 240, easing: Easing.out(Easing.quad), useNativeDriver: true })
      .start(() => onDone());
  }, [drawn, ready, late, out, reduced, onDone]);
  const ring = draw.interpolate({ inputRange: [0, 0.62], outputRange: [RING, 0], extrapolate: "clamp" });
  const stem = draw.interpolate({ inputRange: [0.42, 1], outputRange: [STEM, 0], extrapolate: "clamp" });
  return (
    <Animated.View pointerEvents="none" accessibilityLabel="PacedMind" style={[styles.cover, { opacity: out }]}>
      <Animated.View style={{ transform: [{ scale: out.interpolate({ inputRange: [0, 1], outputRange: [1.08, 1] }) }] }}>
        <Svg width={120} height={120} viewBox="0 0 256 256">
          <AnimatedCircle cx={128} cy={128} r={48} fill="none" stroke={COLOR.ink} strokeWidth={16.8}
            strokeDasharray={`${RING} ${RING}`} strokeDashoffset={ring} rotation={-90} origin="128, 128" />
          <AnimatedPath d="M80 128V248" stroke={COLOR.ink} strokeWidth={16.8} strokeDasharray={`${STEM} ${STEM}`} strokeDashoffset={stem} />
          <AnimatedPath d="M176 128V8" stroke={COLOR.ink} strokeWidth={16.8} strokeDasharray={`${STEM} ${STEM}`} strokeDashoffset={stem} />
        </Svg>
      </Animated.View>
    </Animated.View>
  );
}

/** PacedMind's mark drawn whole, still: the lock screen's (lock.jsx). */
export function Emblem({ size = 120, color = COLOR.ink }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 256 256">
      <Circle cx={128} cy={128} r={48} fill="none" stroke={color} strokeWidth={16.8} />
      <Path d="M80 128V248" stroke={color} strokeWidth={16.8} />
      <Path d="M176 128V8" stroke={color} strokeWidth={16.8} />
    </Svg>
  );
}

const styles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, backgroundColor: COLOR.bg, alignItems: "center", justifyContent: "center", zIndex: 10, elevation: 10 },
});
