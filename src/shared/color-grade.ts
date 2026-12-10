/**
 * 색감 보정 — 정해진 식 하나로 그림을 「대비가 조금 강하고 약하게 쨍한」 쪽으로 맞춘다.
 * 그림마다 값을 따로 맞추지 않는다. 같은 그림·같은 세기면 늘 같은 결과가 나온다.
 *
 * 단계 (모든 값은 0~1, sRGB 값 그대로 계산)
 *  1) 검정점: 밝기 1% 분위(p1)를 0.04 쪽으로 세기만큼 내린다. p1이 이미 0.04 이하면 손대지 않는다. 흰 쪽은 고정.
 *  2) S곡선: c = (1-k)c + k·smoothstep(c), k = 0.42·세기. 끝점 0·1 고정.
 *  3) 채도: 밝기 축에서 색을 벌린다. 올림 폭 = 0.55·세기·(1-채도)^1.5,
 *     주황 색상(10~50도, 피부색 쪽)은 절반, 밝기 0.85 위는 줄인다(흰 옷·하이라이트 보호).
 */

const LR = Math.fround(0.2126)
const LG = Math.fround(0.7152)
const LB = Math.fround(0.0722)

const BLACK_FLOOR = 0.04
const CURVE_MAX = 0.42
const VIBRANCE_MAX = 0.55

/** 오름차순 배열의 분위값 (선형 보간) */
function percentileSorted(sorted: Float32Array, q: number): number {
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.min(sorted.length - 1, lo + 1)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/** 그림 전체 밝기의 1% 분위값(0~1). data는 8비트 RGB 또는 RGBA. */
export function lumaP1(data: Uint8Array | Uint8ClampedArray, channels: 3 | 4): number {
  const n = Math.floor(data.length / channels)
  if (n === 0) return 0
  const ys = new Float32Array(n)
  for (let i = 0, p = 0; i < n; i++, p += channels) {
    ys[i] = (data[p] / 255) * LR + (data[p + 1] / 255) * LG + (data[p + 2] / 255) * LB
  }
  ys.sort()
  return percentileSorted(ys, 0.01)
}

/**
 * 8비트 화소에 색감 보정을 건 새 화소를 돌려준다. 알파는 그대로 둔다.
 * @param percent 세기 0~100 (0이면 원본 그대로)
 * @param p1 미리 구한 1% 밝기. 같은 그림에 세기만 바꿔 여러 번 걸 때 넘긴다.
 */
export function colorGrade(
  data: Uint8Array | Uint8ClampedArray,
  channels: 3 | 4,
  percent: number,
  p1?: number
): Uint8Array {
  const t = Math.max(0, Math.min(1, percent / 100))
  const out = new Uint8Array(data.length)
  if (!(t > 0)) {
    out.set(data)
    return out
  }
  const base = p1 ?? lumaP1(data, channels)
  const black = base - t * Math.max(0, base - BLACK_FLOOR)
  const cut = Math.max(0, (base - black) / (1 - black))
  const k = CURVE_MAX * t
  const vibrance = VIBRANCE_MAX * t
  const scale = 1 / (1 - cut)

  // 검정점과 S곡선은 채널 값 하나로 정해진다
  const lut = new Float32Array(256)
  for (let v = 0; v < 256; v++) {
    let c = (v / 255 - cut) * scale
    c = c < 0 ? 0 : c > 1 ? 1 : c
    lut[v] = (1 - k) * c + k * (c * c * (3 - 2 * c))
  }

  for (let p = 0; p + 2 < data.length; p += channels) {
    const r = lut[data[p]]
    const g = lut[data[p + 1]]
    const b = lut[data[p + 2]]
    const y = r * LR + g * LG + b * LB
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b
    const sat = mx > 1e-6 ? (mx - mn) / mx : 0
    let boost = vibrance * Math.pow(1 - sat, 1.5)
    const d = Math.max(mx - mn, 1e-6)
    let hue: number
    if (mx === r) {
      hue = ((g - b) / d) % 6
      if (hue < 0) hue += 6
    } else if (mx === g) hue = (b - r) / d + 2
    else hue = (r - g) / d + 4
    hue *= 60
    if (hue >= 10 && hue <= 50) boost *= 0.5
    let bright = (y - 0.85) / 0.15
    bright = bright < 0 ? 0 : bright > 1 ? 1 : bright
    boost *= 1 - 0.7 * bright
    const m = 1 + boost
    const R = y + (r - y) * m
    const G = y + (g - y) * m
    const B = y + (b - y) * m
    out[p] = Math.floor((R < 0 ? 0 : R > 1 ? 1 : R) * 255 + 0.5)
    out[p + 1] = Math.floor((G < 0 ? 0 : G > 1 ? 1 : G) * 255 + 0.5)
    out[p + 2] = Math.floor((B < 0 ? 0 : B > 1 ? 1 : B) * 255 + 0.5)
    if (channels === 4) out[p + 3] = data[p + 3]
  }
  return out
}
