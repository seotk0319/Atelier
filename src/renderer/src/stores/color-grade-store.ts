import { create } from 'zustand'

type ColorGradeMode = 'single' | 'bulk' | null

type Entry = 'grade' | 'match'

function clampStep10(raw: string | null | undefined, fallback = 40): number {
  if (raw == null || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  const clamped = Math.max(0, Math.min(100, Math.round(n)))
  return Math.round(clamped / 10) * 10
}

/** 진입한 필터가 꺼져 있을 때만 그 필터의 기본 세기를 채운다. */
export function initialFilterValues(
  entry: Entry,
  stored: { gradePercent: number | null; matchPercent: number | null } | null,
  gradeSetting: string | null | undefined,
  matchSetting: string | null | undefined
): { gradePercent: number; matchPercent: number } {
  return {
    gradePercent: stored?.gradePercent || (entry === 'grade' ? clampStep10(gradeSetting, 40) : 0),
    matchPercent: stored?.matchPercent || (entry === 'match' ? clampStep10(matchSetting, 100) : 0)
  }
}

export function colorLabel({
  gradePercent,
  matchPercent
}: {
  gradePercent: number | null
  matchPercent: number | null
}): string {
  if (!matchPercent) return '색감 ' + (gradePercent ?? 0)
  return '맞추기 ' + matchPercent + (gradePercent ? ' · 보정 ' + gradePercent : '')
}

interface ColorGradeState {
  entry: Entry
  mode: ColorGradeMode
  filePath: string | null
  sceneIds: number[]
  openSeq: number
  openSingle: (filePath: string, entry?: Entry) => void
  openBulk: (sceneIds: number[], entry?: Entry) => void
  close: () => void
}

export const useColorGradeStore = create<ColorGradeState>((set) => ({
  entry: 'grade',
  mode: null,
  filePath: null,
  sceneIds: [],
  openSeq: 0,
  openSingle: (filePath, entry = 'grade') =>
    set((s) => ({ entry, mode: 'single', filePath, sceneIds: [], openSeq: s.openSeq + 1 })),
  openBulk: (sceneIds, entry = 'grade') =>
    set((s) =>
      sceneIds.length > 0
        ? { entry, mode: 'bulk', filePath: null, sceneIds, openSeq: s.openSeq + 1 }
        : { mode: null, filePath: null, sceneIds: [] }
    ),
  close: () => set({ mode: null, filePath: null, sceneIds: [] })
}))

/** 이미지 한 장 색감 보정 창 열기 */
export function openColorGradeSingle(filePath: string, entry?: Entry): void {
  useColorGradeStore.getState().openSingle(filePath, entry)
}

/** 씬 탭 일괄 색감 보정 창 열기 */
export function openColorGradeBulk(sceneIds: number[], entry?: Entry): void {
  useColorGradeStore.getState().openBulk(sceneIds, entry)
}
