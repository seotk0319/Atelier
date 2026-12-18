import type { MatchStep } from './color-preset'
export interface ColorMatchStats {
  l01: number
  l50: number
  l99: number
  c90: number
  na: number | null
  nb: number | null
  neutralFraction: number
}

type Pixels = Uint8Array | Uint8ClampedArray
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v))
const linear = Float64Array.from({ length: 256 }, (_, i) =>
  i <= 10 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4
)
const labF = (t: number): number => (t > 216 / 24389 ? Math.cbrt(t) : (841 / 108) * t + 4 / 29)
const inverse = (t: number): number => (t > 6 / 29 ? t * t * t : ((t - 4 / 29) * 108) / 841)
const encode = (t: number): number =>
  Math.round(
    255 * (t <= 0.0031308 ? 12.92 * Math.max(t, 0) : 1.055 * Math.min(t, 1) ** (1 / 2.4) - 0.055)
  )

// sRGB → XYZ D65 → Lab. 화소마다 새 배열을 만들지 않는다.
function readLab(buf: Pixels, i: number, out: Float64Array): void {
  const r = linear[buf[i]],
    g = linear[buf[i + 1]],
    b = linear[buf[i + 2]]
  const fy = labF(0.2126729 * r + 0.7151522 * g + 0.072175 * b)
  out[0] = 116 * fy - 16
  out[1] = 500 * (labF((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047) - fy)
  out[2] = 200 * (fy - labF((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883))
}

/** 긴 변 256px 이하로 줄인 원본의 통계. 유효 화소가 없으면 맞추기를 생략한다. */
export function measureColorMatch(data: Pixels, channels: 3 | 4): ColorMatchStats | null {
  const lights = new Float64Array(data.length / channels)
  const chromas = new Float64Array(lights.length)
  const lab = new Float64Array(3)
  let n = 0,
    neutral = 0,
    sumA = 0,
    sumB = 0
  for (let i = 0; i < data.length; i += channels) {
    if (channels === 4 && data[i + 3] < 128) continue
    readLab(data, i, lab)
    const l = lab[0],
      a = lab[1],
      b = lab[2],
      c = Math.sqrt(a * a + b * b)
    lights[n] = l
    chromas[n++] = c
    if (l > 60 && c < 12) {
      neutral++
      sumA += a
      sumB += b
    }
  }
  if (n === 0) return null
  lights.subarray(0, n).sort()
  chromas.subarray(0, n).sort()
  function quantile(sorted: Float64Array, q: number): number {
    const x = (n - 1) * q,
      i = Math.floor(x)
    return sorted[i] + (x - i) * (sorted[Math.ceil(x)] - sorted[i])
  }
  const neutralFraction = neutral / n
  return {
    l01: quantile(lights, 0.01),
    l50: quantile(lights, 0.5),
    l99: quantile(lights, 0.99),
    c90: quantile(chromas, 0.9),
    na: neutralFraction < 0.01 ? null : sumA / neutral,
    nb: neutralFraction < 0.01 ? null : sumB / neutral,
    neutralFraction
  }
}

// 단조 3차 보간(PCHIP). 기울기를 정한 뒤 1025개 지점의 값을 미리 계산한다.
function pchip(x: number[], y: number[]): (l: number) => number {
  const h: number[] = [],
    d: number[] = [],
    m: number[] = [],
    n = x.length - 1
  for (let i = 0; i < n; i++) {
    h.push(x[i + 1] - x[i])
    d.push((y[i + 1] - y[i]) / h[i])
  }
  // 흑백 두 끝점만 남은 그림은 보간할 중간점이 없다.
  if (n === 1) return (l) => l
  const edge = (i: number, j: number): number =>
    clamp(((2 * h[i] + h[j]) * d[i] - h[i] * d[j]) / (h[i] + h[j]), 0, 3 * d[i])
  m[0] = edge(0, 1)
  m[n] = edge(n - 1, n - 2)
  for (let i = 1; i < n; i++) {
    const a = 2 * h[i] + h[i - 1],
      b = h[i] + 2 * h[i - 1]
    m[i] = (a + b) / (a / d[i - 1] + b / d[i])
  }
  const lut = new Float64Array(1025)
  for (let j = 0, i = 0; j <= 1024; j++) {
    const z = (j * 100) / 1024
    while (z > x[i + 1]) i++
    const t = (z - x[i]) / h[i],
      u = 1 - t
    lut[j] =
      y[i] * u * u * (1 + 2 * t) +
      y[i + 1] * t * t * (1 + 2 * u) +
      h[i] * t * u * (u * m[i] - t * m[i + 1])
  }
  return (l) => {
    const r = clamp(l / 100, 0, 1) * 1024,
      i = Math.min(1023, Math.floor(r))
    return lut[i] + (r - i) * (lut[i + 1] - lut[i])
  }
}

function smooth(t: number): number {
  t = clamp(t, 0, 1)
  return t * t * (3 - 2 * t)
}
function box(x: number, l: number, h: number, w: number): number {
  return smooth((x - l + w) / w) * smooth((h + w - x) / w)
}

function band(delta: number, spread: number): number {
  return Math.sign(delta) * Math.max(0, Math.abs(delta) - 0.5 * spread)
}
function toneCurve(
  { l01: x, l50: y, l99: z }: ColorMatchStats,
  s: number,
  step: MatchStep
): (l: number) => number {
  const { T, S } = step.target
  const delta = T[1] - y
  const pull = step.strong ? delta : 0.4 * clamp(band(delta, S[1]), -5, 5)
  // 양 끝은 범위를 넓히는 방향으로만 움직이고 안쪽 기울기는 0.8~1.25로 제한한다.
  const dark = Math.max(-0.2 * x, s * 0.6 * clamp(T[0] - x, -5, 0))
  const bright = Math.min(0.2 * (100 - z), s * 0.6 * clamp(T[2] - z, 0, 5))
  const lo = Math.max(dark - 0.2 * (y - x), bright - 0.25 * (z - y))
  const hi = Math.min(dark + 0.25 * (y - x), bright + 0.2 * (z - y))
  const mid =
    lo > hi || Math.min(y - x, z - y) < 4
      ? dark + ((bright - dark) * (y - x)) / Math.max(z - x, 0.001)
      : clamp(s * pull, lo, hi)
  const xs = [0],
    ys = [0]
  for (const [k, d] of [
    [x, dark],
    [y, mid],
    [z, bright]
  ]) {
    if (k > xs[xs.length - 1] && k < 100) {
      xs.push(k)
      ys.push(k + d)
    }
  }
  xs.push(100)
  ys.push(100)
  return pchip(xs, ys)
}

/** 색감 맞추기 — 프리셋 기준값과 피부 단계 적용. 세기 0은 원본 바이트를 그대로 복사한다. */
export function colorMatch(
  data: Pixels,
  channels: 3 | 4,
  percent: number,
  stats: ColorMatchStats | null,
  step: MatchStep
): Uint8Array {
  const out = new Uint8Array(data)
  const s = clamp(percent / 100, 0, 1)
  if (!(s > 0) || !stats) return out
  const { T, S } = step.target
  const da = T[4] - (stats.na ?? 0),
    db = T[5] - (stats.nb ?? 0)
  const mood = Math.max(
    Math.abs(stats.l50 - T[1]) / Math.max(S[1], 1e-9),
    stats.neutralFraction >= 0.01
      ? Math.hypot(da / Math.max(S[4], 1e-9), db / Math.max(S[5], 1e-9))
      : 0,
    (T[2] - stats.l99) / Math.max(S[2], 1e-9)
  )
  const q = step.strong ? s : s * (1 - 0.8 * smooth((mood - 2.5) / 1.5))
  const tone = toneCurve(stats, q, step)
  const k =
    q *
    0.8 *
    smooth((stats.neutralFraction - 0.01) / 0.04) *
    Math.min(1, 4 / (Math.hypot(da, db) || 1))
  const shiftA = k * da,
    shiftB = k * db
  const delta = T[3] - Math.log(Math.max(stats.c90, 1))
  const chromaGain = Math.exp(
    q *
      (step.strong ? 1 : 0.4) *
      clamp(step.strong ? delta : band(delta, S[3]), Math.log(0.9), Math.log(1.12))
  )
  const lab = new Float64Array(3)
  for (let i = 0; i < data.length; i += channels) {
    readLab(data, i, lab)
    // 중성색은 무채색으로 옮기되 원본 채도 24 이상에서는 색상각을 보호한다.
    const originalC = Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2])
    const weight = Math.min(1.25, (lab[0] + 16) / 96) * (1 - smooth((originalC - 8) / 16))
    const a = lab[1] + shiftA * weight,
      b = lab[2] + shiftB * weight,
      c = Math.sqrt(a * a + b * b)
    const l = tone(lab[0]),
      hueMask = box((Math.atan2(b, a) * 180) / Math.PI, 20, 70, 8)
    const skin = hueMask * box(c, 10, 45, 5) * box(l, 45, 90, 5)
    const gain =
      1 + (chromaGain - 1) * (1 - 0.5 * skin) * (chromaGain > 1 ? 1 - smooth((c - 60) / 30) : 1)
    // 채도 조절 뒤 피부색 영역을 다시 구해 명도를 최대 5 올리고 채도를 최대 20% 줄인다.
    const mask = s * step.skinWhite * hueMask * box(c * gain, 10, 45, 5) * box(l, 45, 92, 5)
    const g = gain * (1 - 0.1 * mask)
    const fy = (l + 2.5 * mask + 16) / 116,
      X = 0.95047 * inverse(fy + (a * g) / 500),
      Y = inverse(fy),
      Z = 1.08883 * inverse(fy - (b * g) / 200)
    out[i] = encode(3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z)
    out[i + 1] = encode(-0.969266 * X + 1.8760108 * Y + 0.041556 * Z)
    out[i + 2] = encode(0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z)
  }
  return out
}
