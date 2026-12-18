import { initialColor, colorLabel } from '../src/renderer/src/stores/color-grade-store'
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { basicPreset, parsePreset, selectedPresetId } from '../src/shared/color-preset'
import { ColorPresets, presetHash } from '../src/main/images/color-presets'
import { fixtureStep } from './color-fixture'

const preset = {
  ...basicPreset,
  id: 'test-1',
  name: '시험',
  steps: [fixtureStep, { type: 'grade' } as const]
}
const json = JSON.stringify(preset)
describe('색감 프리셋', () => {
  it('기본 해시는 0.5.0과 같다', () => {
    expect(presetHash(basicPreset)).toBe(
      '3b579335f6a924a0df328d0173a8fa44aa0072e6a2dfa97e4a5ea2a610430e50'
    )
  })
  const tuned = (tune: unknown): string =>
    JSON.stringify({ ...preset, steps: [{ ...fixtureStep, tune }] })
  it('선택한 미세 조정만 읽는다', () => {
    for (const tune of [
      {},
      { blur: 0.002 },
      {
        skinLift: 3,
        skinHue: [15, 75],
        skinChroma: [5, 20, 35],
        skinL: [40, 90],
        blur: 0.01,
        minChromaGain: 0.95
      }
    ]) {
      expect(parsePreset(tuned(tune)).steps[0]).toEqual({ ...fixtureStep, tune })
    }
  })
  it.each([
    null,
    [],
    { extra: 1 },
    { skinLift: 11 },
    { skinHue: [-181, 0] },
    { skinL: [95, 45] },
    { skinChroma: [1, 2, 2] },
    { skinChroma: [1, 2] },
    { skinL: [0, 101] },
    { blur: 0 },
    { minChromaGain: 1.2 },
    { skinLift: null }
  ])('조정 오류 거부 %#', (bad) => {
    expect(() => parsePreset(tuned(bad))).toThrow()
  })

  it.each(['con', 'prn', 'aux', 'nul', 'COM1', 'com9', 'Lpt1', 'lpt9'])(
    '윈도 예약 이름 거부 %s',
    (id) => {
      expect(() => parsePreset(JSON.stringify({ ...preset, id }))).toThrow(/색감/)
    }
  )
  it.each([null, 'deleted'])('미상 기록 %s은 설정값에서 열고 기본과 구별한다', (presetId) => {
    const presets = [basicPreset, preset]
    const image = { gradePercent: 100, presetId }
    expect(initialColor(image, presets, preset.id, '30')).toEqual({
      presetId: preset.id,
      percent: 30
    })
    expect(colorLabel(image, presets)).toBe('색감 ?')
    const basic = { gradePercent: 60, presetId: 'basic' }
    expect(initialColor(basic, presets, preset.id, '30')).toEqual({
      presetId: 'basic',
      percent: 60
    })
    expect(colorLabel(basic, presets)).toBe('색감 60')
  })

  it('단계만 해시하며 키 순서에 영향받지 않는다', () => {
    expect(parsePreset(json)).toEqual(preset)
    const reordered = JSON.parse(json)
    reordered.steps[0].target = { S: fixtureStep.target.S, T: fixtureStep.target.T }
    reordered.name = '변경'
    expect(presetHash(parsePreset(JSON.stringify(reordered)))).toBe(presetHash(preset))
    expect(presetHash({ ...preset, steps: [...preset.steps].reverse() })).not.toBe(
      presetHash(preset)
    )
  })
  it.each([
    '{',
    json.replace('21.01', 'NaN'),
    json.replace('21.01', '1e999'),
    ...[
      { extra: true },
      { schema: 'v2' },
      { id: '../x' },
      { name: ' ' },
      { steps: [] },
      { steps: [null] },
      ...[
        { type: 'bad' },
        { type: 'grade', extra: 0 },
        { ...fixtureStep, strong: 1 },
        { ...fixtureStep, skinWhite: 3 },
        { ...fixtureStep, target: { T: [1], S: [] } },
        { ...fixtureStep, target: { ...fixtureStep.target, extra: 0 } }
      ].map((step) => ({ steps: [step] }))
    ].map((v) => JSON.stringify({ ...preset, ...v }))
  ])('잘못된 파일 거부 %#', (bad) => expect(() => parsePreset(bad)).toThrow(/색감/))
  it('중복 거부와 교체, 잘못된 파일 제외, 삭제 후 기본 선택', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'color-'))
    try {
      const catalog = new ColorPresets(folder)
      expect(catalog.import(json)?.id).toBe(preset.id)
      const changed = JSON.stringify({ ...preset, name: '변경' })
      expect(catalog.import(changed)).toBeNull()
      expect(catalog.get(preset.id)?.name).toBe(preset.name)
      expect(catalog.import(changed, true)?.name).toBe('변경')
      expect(() => catalog.import(JSON.stringify(basicPreset), true)).toThrow(/기본/)
      writeFileSync(join(folder, 'bad.json'), '{')
      catalog.reload()
      expect(catalog.list().errors).toHaveLength(1)
      expect(selectedPresetId(catalog.list().presets, preset.id)).toBe(preset.id)
      let stop = (): void => {}
      try {
        const updated = new Promise<void>((resolve) => {
          stop = catalog.listen(resolve)
        })
        unlinkSync(join(folder, preset.id + '.json'))
        await updated
        expect(selectedPresetId(catalog.list().presets, preset.id)).toBe('basic')
      } finally {
        stop()
      }
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
