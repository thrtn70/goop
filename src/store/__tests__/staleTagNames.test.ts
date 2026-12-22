import { expect, it } from "vitest";
import { sameFileName } from "../staleTagReach";

// R18-1, R19-1: the whole alphabet, not chosen examples. Changing the case or
// the accent form of a name must never stop it matching. The spellings come
// from those changes, never from the rule under test.
const characters = Array.from({ length: 0x110000 }, (_, code) => code)
  .filter(code => code < 0xd800 || code > 0xdfff)
  .map(code => String.fromCodePoint(code));
const cased = characters.filter(letter => letter.toLowerCase() !== letter || letter.toUpperCase() !== letter);
const greek = cased.filter(letter => /\p{Script=Greek}/u.test(letter));
const accentsOf = (letters: readonly string[]) =>
  [...new Set(letters.flatMap(letter => [...letter.normalize("NFD")].slice(1)).filter(mark => /\p{M}/u.test(mark)))];
const accents = accentsOf(characters);
const greekAccents = accentsOf(greek);

const changes: readonly ((name: string) => string)[] = [
  name => name.normalize("NFD"),
  name => name.normalize("NFC"),
  name => name.toUpperCase(),
  name => name.toLowerCase(),
];

function spellings(name: string): string[] {
  const found = new Set([name]);
  // A Set visits what is added while it is walked, so this ends once no
  // change makes a new spelling.
  for (const spelling of found) for (const change of changes) found.add(change(spelling));
  return [...found];
}

function missedAmong(names: Iterable<string>) {
  const missed: string[] = [];
  let pairs = 0;
  for (const name of names) {
    const [first, ...others] = spellings(name);
    for (const other of others) {
      pairs += 1;
      if (!sameFileName(`/earlier/${first}`, `/album/${other}`)) missed.push(`${first} / ${other}`);
    }
  }
  return { pairs, missed: missed.length, first: missed.slice(0, 5) };
}

function* accented(letters: readonly string[], endings: readonly string[]) {
  for (const letter of letters) for (const ending of endings) yield `x${letter}${ending}y`;
}

it("matches every letter and accent to its other spellings", () => {
  expect(cased.length).toBeGreaterThan(2_500);
  expect(accents.length).toBeGreaterThan(50);
  const { pairs, ...result } = missedAmong(accented(cased, ["", ...accents]));
  expect(pairs).toBeGreaterThan(500_000);
  expect(result).toEqual({ missed: 0, first: [] });
}, 60_000);

it("R19-1: matches every Greek letter with two accents to its other spellings", () => {
  const twice = greekAccents.flatMap(one => greekAccents.map(other => one + other));
  expect(greek.length).toBeGreaterThan(200);
  expect(twice.length).toBeGreaterThan(50);
  const { pairs, ...result } = missedAmong(accented(greek, twice));
  expect(pairs).toBeGreaterThan(50_000);
  expect(result).toEqual({ missed: 0, first: [] });
}, 60_000);

// A fixed seed, so a failure is the same on every run.
function randomNames(count: number) {
  let state = 20_261_221;
  const below = (limit: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
  const pools = [cased, greek, greek, accents, greekAccents, ["\u0345", "\u03B9", "\u0399", "\u1FBE", "\u03A3", "\u03C3", "\u03C2"], ["a", ".", " ", "1", "I", "i", "\u0130", "\u0131"]];
  const oneOf = <T>(items: readonly T[]): T => items[below(items.length)]!;
  // One character changes on its own, as when a name is retyped in part.
  const inPart = (name: string, change: (text: string) => string) => {
    const at = below([...name].length);
    return [...name].map((character, index) => (index === at ? change(character) : character)).join("");
  };
  return Array.from({ length: count }, () => {
    const name = Array.from({ length: 1 + below(6) }, () => oneOf(oneOf(pools))).join("");
    let changed = name;
    for (let left = 1 + below(4); left > 0; left -= 1) {
      const change = oneOf(changes);
      changed = below(2) === 0 ? change(changed) : inPart(changed, change);
    }
    return { name, changed };
  });
}

it("R19-1: matches random names after several case and accent changes", () => {
  const missed = randomNames(200_000).filter(({ name, changed }) => !sameFileName(`/earlier/${name}`, `/album/${changed}`));
  expect({ missed: missed.length, first: missed.slice(0, 5) }).toEqual({ missed: 0, first: [] });
}, 60_000);

// The rule before R18-1, kept here only to show that it joins nothing the
// current one keeps apart.
function earlierFolds(name: string): readonly string[] {
  const joined = name.normalize("NFC");
  const lower = joined.toLowerCase();
  return [`lower:${lower}`, `upper:${joined.toUpperCase().toLowerCase()}`, `both:${lower.toUpperCase().toLowerCase()}`];
}

it("R19-1: still matches every pair the earlier rule matched", () => {
  const holder = new Map<string, string>();
  const lost: string[] = [];
  let joined = 0;
  const visit = (name: string) => {
    for (const fold of earlierFolds(name)) {
      const other = holder.get(fold);
      if (other === undefined) holder.set(fold, name);
      else if (other !== name) {
        joined += 1;
        if (!sameFileName(`/earlier/${other}`, `/album/${name}`)) lost.push(`${other} / ${name}`);
      }
    }
  };
  for (const letter of accented(cased, ["", ...greekAccents])) spellings(letter).forEach(visit);
  for (const { name, changed } of randomNames(100_000)) [name, changed].forEach(visit);
  expect(joined).toBeGreaterThan(100_000);
  expect({ lost: lost.length, first: lost.slice(0, 5) }).toEqual({ lost: 0, first: [] });
}, 60_000);
