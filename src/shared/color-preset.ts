import { colorGrade } from './color-grade'
import { colorMatch, type ColorMatchStats } from './color-match'
export interface MatchStep {
  type: 'match'
  target: { T: number[]; S: number[] }
  skinWhite: 0 | 1 | 2
  strong: boolean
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
      fields(step, ['type', 'target', 'skinWhite', 'strong'])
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
  firstP1?: number
): Uint8Array {
  let pixels = data
  for (const [i, step] of preset.steps.entries()) {
    pixels =
      step.type === 'grade'
        ? colorGrade(pixels, channels, percent, i === 0 ? firstP1 : undefined)
        : colorMatch(pixels, channels, percent, stats, step)
  }
  return pixels
}
