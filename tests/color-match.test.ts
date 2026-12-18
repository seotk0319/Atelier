import { fixtureStep } from './color-fixture'
import { describe, it, expect } from 'vitest'
import { colorMatch, measureColorMatch } from '../src/shared/color-match'

// v5_apply.mjs(피부강)에서 한 번 추출한 원본, 100%, 40% RGBA 바이트
const fixtures = [
  {
    name: '알파 경계가 있는 기울기',
    input:
      '00f8140008f21b7f10ec228018e629ff20e030ff28da37ff30d43eff38ce45ff40c84cff48c253ff50bc5aff58b661ff60b068ff68aa6fff70a476ff789e7dff809884ff88928bff908c92ff988699ffa080a0ffa87aa7ffb074aeffb86eb5ffc068bcffc862c3ffd05ccaffd856d1ffe050d8ffe84adffff044e6fff83eedff',
    full: '25ff240028fb297f2bf52e802eef34ff31e839ff35e13fff3ada44ff3fd34aff44cc4fff4ac455ff51bd5bff57b560ff5eae66ff65a76cff6ca072ff739978ff7b937fff828c85ff89858bff917f92ff987998ffa0729fffa86ca6ffb066adffb860b4ffbf5abbffc854c2ffd04ec9ffd848d1ffe142d8ffe93ce0fff237e8ff',
    partial:
      '14fb1b0019f5217f1df0278022ea2dff28e334ff2edd3bff35d741ff3cd148ff44cb4fff4bc455ff52be5cff5ab863ff61b169ff69ab70ff70a476ff789e7dff7f9783ff87918aff8e8a90ff968497ff9d7d9dffa577a4ffad71abffb56bb2ffbd65b9ffc55fc0ffcd59c7ffd553ceffde4ed6ffe648ddffef43e5fff83eedff'
  },
  {
    name: '단색 셀 패치',
    input:
      'f0e7defff0e7deffca3028ffca3028ffdaa78effdaa78eff182037ff182037ff5f7da8ff5f7da8ffa6b6ddffa6b6ddff',
    full: 'f3eee9fff4eee9ffd63d33ffd73e33ffe8b59cffe8b59cff1b233aff1a2239ff6886b2ff6785b1ffafbfe6ffafbfe6ff',
    partial:
      'f3ebe4fff3ebe4ffcf352dffcf362cffe0ad94ffe0ad94ff192138ff192138ff6281acff6280acffaabae1ffaabae1ff'
  },
  { name: '따뜻한 흰색', input: 'f0e7deff', full: 'e4e0dcff', partial: 'ece5deff' },
  { name: '고채도 빨강', input: 'ca3028ff', full: 'c02621ff', partial: 'c62c25ff' },
  { name: '피부색', input: 'daa78eff', full: 'deab92ff', partial: 'dca98fff' }
]

function transform(data: Uint8Array, percent = 100): Uint8Array {
  return colorMatch(data, 4, percent, measureColorMatch(data, 4), fixtureStep, {
    width: data.length / 4,
    height: 1
  })
}

// 단색 패치의 색상각과 채도를 별도로 계산한다.
function patch(rgb: Uint8Array): { l: number; h: number; c: number } {
  const [r, g, b] = Array.from(rgb.slice(0, 3), (v) => ((v / 255 + 0.055) / 1.055) ** 2.4)
  const x = Math.cbrt((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047)
  const y = Math.cbrt(0.2126729 * r + 0.7151522 * g + 0.072175 * b)
  const z = Math.cbrt((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883)
  const a = 500 * (x - y),
    yellow = 200 * (y - z)
  return { l: y * 116 - 16, h: (Math.atan2(yellow, a) * 180) / Math.PI, c: Math.hypot(a, yellow) }
}
describe('색감 맞추기', () => {
  it.each(fixtures)('$name 기준 바이트와 일치', ({ input, full, partial }) => {
    const data = Buffer.from(input, 'hex')
    expect(Buffer.from(transform(data)).toString('hex')).toBe(full)
    expect(Buffer.from(transform(data, 40)).toString('hex')).toBe(partial)
    expect(data.toString('hex')).toBe(input)
  })
  it('피부 마스크 경계를 지나는 기울기의 밝기 차이 Sobel 최댓값을 제한한다', () => {
    // 행이 같아 세로 성분은 0이다. 같은 입력의 v4 최댓값은 4.243이다.
    const width = 160,
      height = 8,
      data = Buffer.alloc(width * height * 4)
    for (let i = 0; i < width * height; i++)
      data.set([230, 190, 110 + Math.floor((i % width) / 2), 255], 4 * i)
    const result = colorMatch(data, 4, 100, measureColorMatch(data, 4), fixtureStep, {
      width,
      height
    })
    const diff = Array.from(
      { length: width * height },
      (_, i) => patch(result.subarray(i * 4)).l - patch(data.subarray(i * 4)).l
    )
    let peak = 0
    for (let i = width; i < diff.length - width; i++) {
      if (i % width === 0 || i % width === width - 1) continue
      const dx = (j: number): number => diff[j + 1] - diff[j - 1]
      peak = Math.max(peak, Math.abs(dx(i - width) + 2 * dx(i) + dx(i + width)))
    }
    expect(peak).toBeLessThan(2.5)
  })
  it('0%와 유효 화소가 없는 경우 원본을 유지한다', () => {
    const data = Buffer.from(fixtures[0].input, 'hex')
    expect(Buffer.from(transform(data, 0))).toEqual(data)
    expect(Buffer.from(transform(data.subarray(0, 8)))).toEqual(data.subarray(0, 8))
  })
  it('다른 세기를 거쳐도 같은 입력은 같은 결과이고 알파를 보존한다', () => {
    const data = Buffer.from(fixtures[0].input, 'hex')
    const first = transform(data, 70)
    transform(data, 100)
    expect(transform(data, 70)).toEqual(first)
    expect([...first.filter((_, i) => i % 4 === 3)]).toEqual([
      ...data.filter((_, i) => i % 4 === 3)
    ])
  })
  it('흰색의 a와 b를 모두 0에 가깝게 한다', () => {
    const data = Buffer.from(fixtures[2].input, 'hex')
    const before = measureColorMatch(data, 4)!,
      after = measureColorMatch(transform(data), 4)!
    expect(Math.abs(after.na!)).toBeLessThan(Math.abs(before.na!))
    expect(Math.abs(after.nb!)).toBeLessThan(Math.abs(before.nb!))
  })
  it('빨강의 색상각 변화가 1도 미만이다', () => {
    const data = Buffer.from(fixtures[3].input, 'hex')
    expect(Math.abs(patch(transform(data)).h - patch(data).h)).toBeLessThan(1)
  })
  it('피부색의 명도는 오르고 채도를 유지하며 색상각 변화는 2도 미만이다', () => {
    const data = Buffer.from(fixtures[4].input, 'hex')
    const before = patch(data),
      after = patch(transform(data))
    expect(after.l).toBeGreaterThan(before.l)
    expect(Math.abs(after.c - before.c)).toBeLessThan(1)
    expect(Math.abs(after.h - before.h)).toBeLessThan(2)
  })
})
