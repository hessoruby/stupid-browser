export interface SampleSummary {
  count: number;
  median: number;
  p95: number;
  min: number;
  max: number;
  mean: number;
}

export function summarize(samples: readonly number[]): SampleSummary {
  if (!samples.length) throw new Error("At least one sample is required");
  for (const sample of samples) {
    if (!Number.isFinite(sample)) throw new Error("Samples must be finite numbers");
  }
  const sorted = [...samples].sort((left, right) => left - right);
  const midpoint = Math.floor(sorted.length / 2);
  const upper = sorted[midpoint];
  const lower = sorted[midpoint - 1];
  const median = sorted.length % 2 ? upper : lower < 0 && upper > 0
    ? lower / 2 + upper / 2 : lower + (upper - lower) / 2;
  const scale = Math.max(Math.abs(sorted[0]), Math.abs(sorted[sorted.length - 1]));
  const normalizedMean = scale === 0 ? 0 : sorted.reduce((total, value) => total + value / scale, 0) / sorted.length;
  return {
    count: sorted.length,
    median,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    min: sorted[0],
    max: sorted[sorted.length - 1],
    mean: Math.max(-1, Math.min(1, normalizedMean)) * scale,
  };
}

export interface Trial<T> {
  repetition: number;
  case: T;
}

export const trialOrderAlgorithm = "fnv1a32-mulberry32-fisher-yates-v1";

export function createTrialOrder<T>(cases: readonly T[], repetitions: number, seed: string | number): Trial<T>[] {
  if (!cases.length) throw new Error("At least one case is required");
  if (!Number.isSafeInteger(repetitions) || repetitions < 1) throw new Error("Repetitions must be a positive integer");
  if (typeof seed === "string" ? !seed.length : !Number.isFinite(seed)) throw new Error("A finite number or nonempty string seed is required");
  let state = 2166136261;
  for (const character of `${typeof seed}:${seed}`) {
    state = Math.imul(state ^ character.codePointAt(0)!, 16777619) >>> 0;
  }
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ state >>> 15, state | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
  const trials: Trial<T>[] = [];
  for (let repetition = 1; repetition <= repetitions; repetition++) {
    const ordered = [...cases];
    for (let index = ordered.length - 1; index > 0; index--) {
      const swap = Math.floor(random() * (index + 1));
      [ordered[index], ordered[swap]] = [ordered[swap], ordered[index]];
    }
    trials.push(...ordered.map(value => ({repetition, case: value})));
  }
  return trials;
}
