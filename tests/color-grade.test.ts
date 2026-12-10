import { describe, expect, it } from 'vitest'
import { colorGrade, lumaP1 } from '../src/shared/color-grade'

// 기대값은 기준 구현(파이썬 numpy, 같은 식)에 같은 무늬 그림을 넣어 뽑았다.
// 부동소수 자릿수 차이로 8비트 값이 1단계 어긋날 수 있어 ±1을 허용한다.
const W = 64
const H = 48

function pattern(channels: 3 | 4): Uint8Array {
  const data = new Uint8Array(W * H * channels)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * channels
      data[p] = 60 + ((x * 7 + y * 3) % 180)
      data[p + 1] = 50 + ((x * 5 + y * 11) % 190)
      data[p + 2] = 70 + ((x * 13 + y * 2) % 170)
      if (channels === 4) data[p + 3] = (x * 3 + y) % 256
    }
  }
  return data
}

const SPOTS: [number, number][] = [
  [0, 0],
  [5, 3],
  [17, 40],
  [31, 22],
  [47, 63],
  [20, 9]
]
const EXPECTED: Record<number, { sum: number; spots: number[][] }> = {
  10: {
    sum: 1356084,
    spots: [
      [53, 42, 64],
      [90, 116, 115],
      [211, 50, 109],
      [123, 117, 70],
      [96, 118, 130],
      [183, 120, 229]
    ]
  },
  40: {
    sum: 1267271,
    spots: [
      [32, 21, 44],
      [69, 102, 101],
      [211, 28, 94],
      [110, 102, 48],
      [77, 104, 119],
      [181, 105, 234]
    ]
  },
  100: {
    sum: 1082036,
    spots: [
      [0, 0, 8],
      [31, 70, 68],
      [207, 0, 60],
      [80, 70, 13],
      [39, 73, 92],
      [173, 73, 241]
    ]
  }
}

describe('colorGrade', () => {
  it('1% 밝기가 기준 구현과 같다', () => {
    expect(lumaP1(pattern(3), 3)).toBeCloseTo(0.269213, 5)
  })

  it.each([10, 40, 100])('세기 %i%%가 기준 구현과 같다', (percent) => {
    const out = colorGrade(pattern(3), 3, percent)
    const want = EXPECTED[percent]
    SPOTS.forEach(([y, x], i) => {
      const p = (y * W + x) * 3
      for (let c = 0; c < 3; c++) {
        expect(Math.abs(out[p + c] - want.spots[i][c])).toBeLessThanOrEqual(1)
      }
    })
    const sum = out.reduce((a, v) => a + v, 0)
    expect(Math.abs(sum - want.sum)).toBeLessThanOrEqual(30)
  })

  it('세기 0은 원본 그대로이고 입력을 바꾸지 않는다', () => {
    const src = pattern(3)
    const copy = src.slice()
    expect(colorGrade(src, 3, 0)).toEqual(copy)
    colorGrade(src, 3, 40)
    expect(src).toEqual(copy)
  })

  it('알파는 그대로 두고 색은 RGB 입력과 같다', () => {
    const rgb = colorGrade(pattern(3), 3, 40)
    const src = pattern(4)
    const rgba = colorGrade(src, 4, 40)
    for (let i = 0; i < W * H; i++) {
      expect(rgba[i * 4 + 3]).toBe(src[i * 4 + 3])
      expect([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]).toEqual([
        rgb[i * 3],
        rgb[i * 3 + 1],
        rgb[i * 3 + 2]
      ])
    }
  })

  it('이미 검정이 진한 그림은 검정점을 건드리지 않는다', () => {
    // 1% 밝기가 0.04 아래: 어두운 값(1)은 S곡선·채도만 거쳐 0~1 사이에 머문다
    const data = new Uint8Array(100 * 3).fill(200)
    data.fill(1, 0, 30)
    expect(lumaP1(data, 3)).toBeLessThan(0.04)
    const out = colorGrade(data, 3, 100)
    expect(out[0]).toBeLessThanOrEqual(1)
    // 회색은 채도가 없어 색이 돌지 않는다
    expect(out[60]).toBe(out[61])
    expect(out[61]).toBe(out[62])
  })

  it('같은 입력·같은 세기는 늘 같은 결과다', () => {
    expect(colorGrade(pattern(3), 3, 40)).toEqual(colorGrade(pattern(3), 3, 40))
  })
})
