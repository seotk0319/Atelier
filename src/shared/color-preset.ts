import { colorGrade } from './color-grade'
import { colorMatch, type ColorMatchStats } from './color-match'
interface MatchTune {
  skinLift?: number
  skinHue?: [number, number]
  skinChroma?: [number, number, number]
  skinL?: [number, number]
  blur?: number
  minChromaGain?: number
}
export interface MatchStep {
  type: 'match'
  target: { T: number[]; S: number[] }
  skinWhite: 0 | 1 | 2
  strong: boolean
  tune?: MatchTune
}
export interface ColorPreset {
  schema: 'atelier-color-preset/v1'
  id: string
  name: string
  steps: ({ type: 'grade' } | MatchStep)[]
}
export const basicPreset: ColorPreset = {
  schema: 'atelier-color-preset/v1',
  id: 'basic',
  name: '기본',
  steps: [{ type: 'grade' }]
}
export type PresetList = { presets: ColorPreset[]; errors: string[] }

export function selectedPresetId(presets: PresetList['presets'], id?: string | null): string {
  return id && presets.some((p) => p.id === id) ? id : basicPreset.id
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('색감 프리셋 형식이나 값이 올바르지 않아요')
}
function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value))
  check(Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k)))
}
// 항목별 최솟값, 최댓값, 숫자 개수
const ranges: Record<keyof MatchTune, [number, number, number]> = {
  skinLift: [0, 10, 1],
  skinHue: [-180, 180, 2],
  skinChroma: [0, 150, 3],
  skinL: [0, 100, 2],
  blur: [0.001, 0.03, 1],
  minChromaGain: [0.9, 1.12, 1]
}
function validateTune(value: unknown): void {
  check(value && typeof value === 'object' && !Array.isArray(value))
  for (const [key, raw] of Object.entries(value)) {
    if (!Object.hasOwn(ranges, key)) throw new Error('알 수 없는 색감 tune 항목: ' + key)
    const [min, max, count] = ranges[key as keyof MatchTune]
    const values = count === 1 ? [raw] : raw
    if (
      !Array.isArray(values) ||
      values.length !== count ||
      !values.every(
        (v, i) => Number.isFinite(v) && v >= min && v <= max && (!i || v > values[i - 1])
      )
    ) {
      throw new Error(
        key +
          ' 허용 범위 ' +
          min +
          '~' +
          max +
          (count === 1 ? ' (유한한 숫자)' : ' (유한한 숫자 ' + count + '개, 중복 없이 오름차순)')
      )
    }
  }
}
export function parsePreset(json: string): ColorPreset {
  let p: unknown
  try {
    p = JSON.parse(json.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('색감 프리셋 JSON을 읽을 수 없어요')
  }
  fields(p, ['schema', 'id', 'name', 'steps'])
  check(
    p.schema === basicPreset.schema &&
      typeof p.id === 'string' &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(p.id) &&
      /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(p.id)
  )
  check(typeof p.name === 'string' && p.name.trim() && Array.isArray(p.steps) && p.steps.length)
  for (const step of p.steps) {
    if (step?.type === 'grade') fields(step, ['type'])
    else {
      const keys = ['type', 'target', 'skinWhite', 'strong']
      if (step && Object.hasOwn(step, 'tune')) {
        keys.push('tune')
        validateTune(step.tune)
      }
      fields(step, keys)
      check(
        step.type === 'match' &&
          typeof step.strong === 'boolean' &&
          [0, 1, 2].some((n) => n === step.skinWhite)
      )
      fields(step.target, ['T', 'S'])
      for (const v of [step.target.T, step.target.S])
        check(Array.isArray(v) && v.length === 6 && v.every(Number.isFinite))
    }
  }
  return p as unknown as ColorPreset
}

// 0.4.9 맞추기 기록에는 재현할 프리셋이 없다.
export function storedColor(row: {
  percent: number | null
  match_percent: number | null
  preset_id: string | null
}): { gradePercent: number | null; presetId: string | null } {
  if (row.match_percent) return { gradePercent: row.match_percent, presetId: null }
  return {
    gradePercent: row.percent,
    presetId: row.percent == null ? null : (row.preset_id ?? 'basic')
  }
}

// 단계 순서와 무관하게 맞추기 기준은 원본에서 한 번만 구한다.
export function applyColorSteps(
  data: Uint8Array,
  channels: 3 | 4,
  preset: ColorPreset,
  percent: number,
  stats: ColorMatchStats | null,
  size: { width: number; height: number },
  firstP1?: number
): Uint8Array {
  let pixels = data
  for (const [i, step] of preset.steps.entries()) {
    pixels =
      step.type === 'grade'
        ? colorGrade(pixels, channels, percent, i === 0 ? firstP1 : undefined)
        : colorMatch(pixels, channels, percent, stats, step, size)
  }
  return pixels
}
