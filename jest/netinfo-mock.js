const mock = require("@react-native-community/netinfo/jest/netinfo-mock.js");

const listeners = new Set();

mock.addEventListener.mockImplementation((listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
});

mock.configure.mockImplementation(() => listeners.clear());

module.exports = { ...mock, __listeners: listeners };
