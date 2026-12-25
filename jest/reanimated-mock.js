const { View } = require("react-native");

module.exports = {
  __esModule: true,
  default: { View },
  Easing: { out: () => () => 0, cubic: () => 0 },
  runOnJS: (fn) => fn,
  useSharedValue: (value) => ({ value }),
  useAnimatedStyle: () => ({}),
  withTiming: (value) => value,
  withSpring: (value) => value,
};
