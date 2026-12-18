import { fixtureStep } from './color-fixture'
import { describe, it, expect } from 'vitest'
import { colorMatch, measureColorMatch } from '../src/shared/color-match'

// v3_apply.mjs(피부강)에서 한 번 추출한 원본, 100%, 40% RGBA 바이트
const fixtures = [
  {
    name: '알파 경계가 있는 기울기',
    input:
      '00f8140008f21b7f10ec228018e629ff20e030ff28da37ff30d43eff38ce45ff40c84cff48c253ff50bc5aff58b661ff60b068ff68aa6fff70a476ff789e7dff809884ff88928bff908c92ff988699ffa080a0ffa87aa7ffb074aeffb86eb5ffc068bcffc862c3ffd05ccaffd856d1ffe050d8ffe84adffff044e6fff83eedff',
    full: '53fe430052f8457f52f2478051ec4aff51e64dff52df50ff53d853ff54d157ff57ca5bff5ac25fff5dbb63ff61b467ff66ad6cff6ba671ff719f76ff77987bff7d9280ff838c85ff89858bff908090ff967a96ff9d749cffa46fa2ffab6aa8ffb264afffba60b5ffc15bbcffc956c2ffd152c9ffd94fd0ffe14cd7ffe949dfff',
    partial:
      '34fa2c0034f4307f35ef338037e938ff3ae33dff3ddc42ff41d648ff46d04dff4cca53ff52c459ff58bd5fff5eb765ff65b16cff6baa72ff72a478ff799e7eff809784ff87918aff8e8a90ff958496ff9c7e9cffa478a3ffab72a9ffb36cb0ffbb67b7ffc261bdffca5cc4ffd257cbffdb52d3ffe34edaffec49e2fff445e9ff'
  },
  {
    name: '단색 셀 패치',
    input:
      'f0e7defff0e7deffca3028ffca3028ffdaa78effdaa78eff182037ff182037ff5f7da8ff5f7da8ffa6b6ddffa6b6ddff',
    full: 'efece9ffefece9ffcb4235ffcb4235ffe9c0adffe9c0adff192035ff192035ff6b85acff6b85acffb0bfe3ffb0bfe3ff',
    partial:
      'f1eae4fff1eae4ffca382dffca382dffe1b29bffe1b29bff182036ff182036ff6480a9ff6480a9ffabbae0ffabbae0ff'
  },
  { name: '따뜻한 흰색', input: 'f0e7deff', full: 'e3dfdcff', partial: 'ebe4ddff' },
  { name: '고채도 빨강', input: 'ca3028ff', full: 'b93228ff', partial: 'c33128ff' },
  { name: '피부색', input: 'daa78eff', full: 'd8af9bff', partial: 'd9aa93ff' }
]

function transform(data: Uint8Array, percent = 100): Uint8Array {
  return colorMatch(data, 4, percent, measureColorMatch(data, 4), fixtureStep)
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
  it('피부색의 명도는 오르고 채도는 낮아지며 색상각 변화는 2도 미만이다', () => {
    const data = Buffer.from(fixtures[4].input, 'hex')
    const before = patch(data),
      after = patch(transform(data))
    expect(after.l).toBeGreaterThan(before.l)
    expect(after.c).toBeLessThan(before.c)
    expect(Math.abs(after.h - before.h)).toBeLessThan(2)
  })
})
