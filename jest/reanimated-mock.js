const { useRef } = require("react");
const { View } = require("react-native");

module.exports = {
  __esModule: true,
  default: { View },
  Easing: { out: () => () => 0, cubic: () => 0 },
  runOnJS: (fn) => fn,
  useSharedValue: (value) => useRef({ value }).current,
  useAnimatedStyle: () => ({}),
  withTiming: (value) => value,
  withSpring: (value) => value,
};
