/**
 * 九宫 Plus · 确定性 PRNG
 *
 * 联机对战要求「同一颗种子 + 同一串调用 = 同一串结果」（R-4）。
 * 因此随机源必须：
 *   1. 状态显式携带在 GameState 里（不依赖 Math.random）
 *   2. 可序列化（一个 uint32 足够）
 *
 * 用 xorshift32：实现短、无依赖、跨语言易于对照复现。
 */

/** PRNG 状态类型（uint32） */
export type RngState = number;

/** 推进一次 xorshift32，返回 [新状态, 0–1 的浮点数] */
export function nextRandom(state: RngState): [RngState, number] {
  let x = state >>> 0;
  if (x === 0) x = 0x9e3779b9; // 0 是不动点，必须躲开
  x ^= x << 13;
  x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  x >>>= 0;
  return [x, x / 4294967296];
}

/** 生成 [0, max) 的整数 */
export function nextInt(state: RngState, max: number): [RngState, number] {
  if (max <= 0) return [state, 0];
  const [s, r] = nextRandom(state);
  return [s, Math.floor(r * max)];
}

/** 按权重挑一个下标；权重数组全 0 时返回 0 */
export function pickWeighted(state: RngState, weights: readonly number[]): [RngState, number] {
  let total = 0;
  for (const w of weights) total += w;
  if (total <= 0) return [state, 0];
  const [s, r] = nextRandom(state);
  let acc = r * total;
  for (let i = 0; i < weights.length; i++) {
    acc -= weights[i] ?? 0;
    if (acc < 0) return [s, i];
  }
  return [s, weights.length - 1];
}
