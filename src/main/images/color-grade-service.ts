import { join } from 'node:path'
import { basicPreset, type ColorPreset } from '../../shared/color-preset'
import { ColorPresets } from './color-presets'
import { app } from 'electron'
import type {
  ColorGradeBatchResult,
  ColorGradeProgress,
  ColorGradeTarget
} from '../../shared/types'
import { getDb } from '../db'
import { getSetting } from '../db/settings'
import {
  applyPostGenerationGrade,
  collectSceneGradeTargets,
  getGradeOriginalPath,
  getImageGradeInfo,
  gradeImageFile,
  parseColorGradePercent,
  readPreviewSource,
  recordInheritedGrade,
  type ColorGradeEnv,
  type GradeFileOutcome,
  type ImageGradeInfo
} from './color-grade-file'
import { hasCensorBackup, imagesRoot, scenesRoot } from './storage'

let catalog: ColorPresets | undefined
export function colorPresets(): ColorPresets {
  return (catalog ??= new ColorPresets(join(app.getPath('userData'), 'color-presets')))
}
function resolvePreset(id: string, percent: number): ColorPreset {
  if (percent === 0) return basicPreset
  const preset = colorPresets().get(id)
  if (!preset) throw new Error('색감 프리셋을 찾을 수 없어요')
  return preset
}

function createEnv(): ColorGradeEnv {
  return {
    scenesRoot,
    imagesRoot,
    userData: () => app.getPath('userData'),
    hasCensorBackup
  }
}

export function getImageGradeInfoForPath(filePath: string): ImageGradeInfo | null {
  return getImageGradeInfo(getDb(), filePath, hasCensorBackup)
}

export function getGradeOriginalPathForFile(filePath: string): string | null {
  return getGradeOriginalPath(getDb(), filePath)
}

export function recordInheritedGradeForImage(
  imageId: number,
  sourceFilePath: string | null | undefined
): ReturnType<typeof recordInheritedGrade> {
  return recordInheritedGrade(getDb(), imageId, sourceFilePath)
}

export function gradeImagePath(
  filePath: string,
  percent: number,
  presetId = 'basic'
): Promise<GradeFileOutcome> {
  return gradeImageFile(getDb(), createEnv(), filePath, percent, resolvePreset(presetId, percent))
}

let notifiedMissingPreset = false
export function applyPostGenerationGradeForSaved(opts: {
  onPresetMissing: () => void
  imageId: number
  filePath: string
  hasSource: boolean
  sourceFilePath?: string | null
}): ReturnType<typeof applyPostGenerationGrade> {
  const autoEnabled = getSetting('color_grade_auto') === '1'
  const autoPercent = parseColorGradePercent(getSetting('color_grade_percent'))
  const preset = colorPresets().get(getSetting('color_preset') ?? basicPreset.id)
  if (!opts.hasSource && autoEnabled && autoPercent > 0 && !preset && !notifiedMissingPreset) {
    notifiedMissingPreset = true
    opts.onPresetMissing()
  }
  return applyPostGenerationGrade({
    db: getDb(),
    env: createEnv(),
    imageId: opts.imageId,
    filePath: opts.filePath,
    hasSource: opts.hasSource,
    sourceFilePath: opts.sourceFilePath,
    preset,
    autoEnabled: autoEnabled && !!preset,
    autoPercent
  })
}

export function readColorGradePreviewSource(
  filePath: string,
  maxSide = 960
): ReturnType<typeof readPreviewSource> {
  return readPreviewSource(getDb(), createEnv(), filePath, maxSide)
}

export function collectTargetsForScenes(
  sceneIds: number[],
  busySceneIds: ReadonlySet<number>
): { all: ColorGradeTarget[]; favorites: ColorGradeTarget[]; busySceneIds: number[] } {
  return collectSceneGradeTargets(getDb(), createEnv(), sceneIds, busySceneIds)
}

const canceledJobs = new Set<string>()

export function cancelColorGradeJob(jobId: string): void {
  canceledJobs.add(jobId)
}

/**
 * 여러 그림에 색감 보정을 한 장씩 적용하거나 되돌린다.
 * 한 장마다 이벤트 루프에 양보해 화면이 멈추지 않게 하고, 취소·생성 중인 씬 건너뛰기를 지원한다.
 */
export async function applyColorGradeBatch(opts: {
  jobId: string
  filePaths: string[]
  percent: number
  presetId: string
  getBusySceneIds: () => Set<number>
  onImageUpdated: (outcome: Extract<GradeFileOutcome, { status: 'applied' }>) => void
  onProgress: (progress: ColorGradeProgress) => void
}): Promise<ColorGradeBatchResult> {
  const { jobId, filePaths, getBusySceneIds, onImageUpdated, onProgress } = opts
  const preset = resolvePreset(opts.presetId, opts.percent)
  const db = getDb()
  const env = createEnv()
  const result: ColorGradeBatchResult = {
    applied: 0,
    skippedCensored: 0,
    skippedNoOriginal: 0,
    skippedBusy: 0,
    skippedUnchanged: 0,
    failed: 0,
    canceled: false
  }
  const total = filePaths.length
  let done = 0

  const emitProgress = (): void => {
    onProgress({
      jobId,
      done,
      total,
      applied: result.applied,
      skippedCensored: result.skippedCensored,
      skippedNoOriginal: result.skippedNoOriginal,
      skippedBusy: result.skippedBusy,
      skippedUnchanged: result.skippedUnchanged,
      failed: result.failed
    })
  }

  emitProgress()
  try {
    for (const filePath of filePaths) {
      if (canceledJobs.has(jobId)) {
        result.canceled = true
        break
      }

      // 생성 중인 씬의 그림은 건드리지 않는다
      const info = getImageGradeInfo(db, filePath, env.hasCensorBackup)
      if (info?.sceneId != null && getBusySceneIds().has(info.sceneId)) {
        result.skippedBusy++
        done++
        emitProgress()
        await yieldTick()
        continue
      }

      try {
        const outcome = await gradeImageFile(db, env, filePath, opts.percent, preset)
        if (outcome.status === 'applied') {
          result.applied++
          onImageUpdated(outcome)
        } else if (outcome.reason === 'censored') {
          result.skippedCensored++
        } else if (outcome.reason === 'no-original') {
          result.skippedNoOriginal++
        } else if (outcome.reason === 'unchanged') {
          result.skippedUnchanged++
        } else {
          result.failed++
        }
      } catch (err) {
        console.error('색감 보정 실패:', filePath, err)
        result.failed++
      }

      done++
      emitProgress()
      await yieldTick()
    }
  } finally {
    canceledJobs.delete(jobId)
  }

  return result
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}
