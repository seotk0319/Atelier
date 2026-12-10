import { create } from 'zustand'

type ColorGradeMode = 'single' | 'bulk' | null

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
