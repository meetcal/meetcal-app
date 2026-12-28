import { AppState, type AppStateStatus } from "react-native";
import { act } from "react-test-renderer";

export function appStateChanges(): (state: AppStateStatus) => void {
  const listeners = new Set<(state: AppStateStatus) => void>();
  const listen = (_type: unknown, listener: (state: AppStateStatus) => void) => {
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  };
  jest.spyOn(AppState, "addEventListener").mockImplementation(listen as unknown as typeof AppState.addEventListener);
  return (state) => {
    act(() => listeners.forEach((listener) => listener(state)));
  };
}
