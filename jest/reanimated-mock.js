const { useRef } = require("react");
const { View } = require("react-native");

const passThrough = (value) => value;

const transition = {};
for (const setting of ["duration", "delay", "springify", "easing"]) transition[setting] = () => transition;

module.exports = {
  __esModule: true,
  default: { View },
  createAnimatedComponent: passThrough,
  ReduceMotion: { Never: "never" },
  useReducedMotion: () => false,
  useAnimatedProps: () => ({}),
  Easing: { cubic: passThrough, out: passThrough },
  FadeIn: transition,
  FadeInDown: transition,
  FadeInUp: transition,
  interpolate: () => 0,
  interpolateColor: () => "#000000",
  runOnJS: passThrough,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value) => useRef({ value }).current,
  withDelay: (_ms, value) => value,
  withRepeat: passThrough,
  withSequence: passThrough,
  withSpring: passThrough,
  withTiming: passThrough,
};
