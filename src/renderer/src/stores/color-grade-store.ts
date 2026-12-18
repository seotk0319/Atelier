import { selectedPresetId, basicPreset, type PresetList } from '@shared/color-preset'
import { create } from 'zustand'

type ColorGradeMode = 'single' | 'bulk' | null

export function clampStep10(raw: string | null | undefined, fallback = 40): number {
  if (raw == null || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  const clamped = Math.max(0, Math.min(100, Math.round(n)))
  return Math.round(clamped / 10) * 10
}

export const useColorPresets = create<PresetList>(() => ({ presets: [basicPreset], errors: [] }))
export function initialColor(
  stored: { gradePercent: number | null; presetId: string | null } | null,
  presets: PresetList['presets'],
  selection: string | null,
  setting: string | null
): { presetId: string; percent: number } {
  if (
    stored?.gradePercent != null &&
    stored.presetId &&
    presets.some((p) => p.id === stored.presetId)
  )
    return { presetId: stored.presetId, percent: stored.gradePercent }
  return { presetId: selectedPresetId(presets, selection), percent: clampStep10(setting) }
}
export function colorLabel(
  image: { gradePercent: number | null; presetId: string | null },
  presets: PresetList['presets']
): string {
  const name = presets.find((p) => p.id === image.presetId)?.name
  if (!name) return '색감 ?'
  const chars = Array.from(image.presetId === 'basic' ? '색감' : name)
  return (
    (chars.length > 8 ? chars.slice(0, 8).join('') + '…' : chars.join('')) +
    ' ' +
    (image.gradePercent ?? 0)
  )
}
export function ColorLabel({
  image
}: {
  image: { gradePercent: number | null; presetId: string | null }
}): string {
  return colorLabel(
    image,
    useColorPresets((s) => s.presets)
  )
}

interface ColorGradeState {
  mode: ColorGradeMode
  filePath: string | null
  sceneIds: number[]
  openSeq: number
  openSingle: (filePath: string) => void
  openBulk: (sceneIds: number[]) => void
  close: () => void
}

export const useColorGradeStore = create<ColorGradeState>((set) => ({
  mode: null,
  filePath: null,
  sceneIds: [],
  openSeq: 0,
  openSingle: (filePath) =>
    set((s) => ({ mode: 'single', filePath, sceneIds: [], openSeq: s.openSeq + 1 })),
  openBulk: (sceneIds) =>
    set((s) =>
      sceneIds.length > 0
        ? { mode: 'bulk', filePath: null, sceneIds, openSeq: s.openSeq + 1 }
        : { mode: null, filePath: null, sceneIds: [] }
    ),
  close: () => set({ mode: null, filePath: null, sceneIds: [] })
}))

/** 이미지 한 장 색감 보정 창 열기 */
export function openColorGradeSingle(filePath: string): void {
  useColorGradeStore.getState().openSingle(filePath)
}

/** 씬 탭 일괄 색감 보정 창 열기 */
export function openColorGradeBulk(sceneIds: number[]): void {
  useColorGradeStore.getState().openBulk(sceneIds)
}
