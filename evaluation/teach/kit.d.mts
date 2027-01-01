export type Dice = { pick: <T>(xs: T[]) => T; int: (lo: number, hi: number) => number; money: (lo: number, hi: number) => number; chance: (p: number) => boolean; some: <T>(xs: T[], n: number) => T[] };
export function rng(seed: number): () => number;
export function dice(r: () => number): Dice;
