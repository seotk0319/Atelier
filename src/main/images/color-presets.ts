import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, watch } from 'node:fs'
import { join } from 'node:path'
import {
  basicPreset,
  parsePreset,
  type ColorPreset,
  type PresetList
} from '../../shared/color-preset'

export function presetHash(preset: ColorPreset): string {
  const json = JSON.stringify(preset.steps, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]])
        )
      : v
  )
  // 맞추기가 없는 프리셋은 기존 해시를 그대로 유지한다.
  const hash = createHash('sha256')
  if (preset.steps.some((step) => step.type === 'match')) hash.update('atelier-match/v5\n')
  return hash.update(json).digest('hex')
}

export class ColorPresets {
  private files = new Map<string, { path: string; preset: ColorPreset }>()
  private errors: string[] = []
  constructor(readonly folder: string) {
    this.reload()
  }

  reload(): void {
    this.files.clear()
    this.errors = []
    if (!existsSync(this.folder)) return
    let names: string[]
    try {
      names = readdirSync(this.folder, { withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => f.name)
        .sort()
    } catch {
      this.errors.push('색감 프리셋 폴더 읽기 실패')
      return
    }
    for (const name of names) {
      if (!/\.json$/i.test(name)) continue
      try {
        const path = join(this.folder, name)
        const preset = parsePreset(readFileSync(path, 'utf8'))
        if (this.get(preset.id)) throw new Error('중복된 색감 프리셋 ID')
        this.files.set(preset.id, { path, preset })
      } catch (e) {
        this.errors.push(name + ' · ' + (e instanceof Error ? e.message : '읽기 실패'))
      }
    }
  }
  get(id: string): ColorPreset | undefined {
    return id === basicPreset.id ? basicPreset : this.files.get(id)?.preset
  }
  list(): PresetList {
    const all = [basicPreset, ...Array.from(this.files.values(), (f) => f.preset)]
    return { presets: all, errors: this.errors }
  }
  import(json: string, replace = false): ColorPreset | null {
    const preset = parsePreset(json)
    if (preset.id === basicPreset.id) throw new Error('기본 프리셋은 교체할 수 없어요')
    this.reload()
    const old = this.files.get(preset.id)
    if (old && !replace) return null
    mkdirSync(this.folder, { recursive: true })
    let path = old?.path ?? join(this.folder, preset.id + '.json')
    for (let n = 1; !old && existsSync(path); n++)
      path = join(this.folder, preset.id + '-' + n + '.json')
    writeFileSync(path, json, { flag: old ? 'w' : 'wx' })
    this.reload()
    return preset
  }
  listen(update: () => void): () => void {
    mkdirSync(this.folder, { recursive: true })
    let timer: ReturnType<typeof setTimeout>
    const watcher = watch(this.folder, { persistent: false }, () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        this.reload()
        update()
      }, 150)
    })
    watcher.on('error', () => {
      this.reload()
      this.errors.push('색감 프리셋 폴더 변경 감지 실패')
      update()
    })
    return () => {
      clearTimeout(timer)
      watcher.close()
    }
  }
}
