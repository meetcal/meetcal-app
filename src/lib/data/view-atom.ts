import * as Atom from "effect/reactivity/Atom";

function sameFields(shown: object, next: object) {
  const shownFields = new Map<string, unknown>(Object.entries(shown));
  return Object.entries(next).every(([field, value]) => Object.is(shownFields.get(field), value));
}

export const viewAtom = <T extends object>(initial: T): Atom.Writable<T> => Atom.make(initial).pipe(Atom.withEquality<T>(sameFields));
