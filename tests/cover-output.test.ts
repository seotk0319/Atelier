import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeCoverOutput } from '../src/main/cover/repo'
import { coverPngName, coverWebpName } from '../src/shared/cover'

vi.mock('electron', () => ({}))
vi.mock('../src/main/db/settings', () => ({ getSetting: () => root }))

let root: string
const folder = '800x1200_세로'
const png = coverPngName('작품', 0, 'ko')
const webp = coverWebpName('작품', 'ko')
const save = (file: string, value: number): Promise<{ path: string }> =>
  writeCoverOutput({ folder, file, bytes: Uint8Array.of(value) })

describe('표지 내보내기 이력', () => {
  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'atelier-cover-'))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 2, 0, 5))
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await fs.rm(root, { recursive: true, force: true })
  })

  it.each([png, webp])(
    '%s: 구버전과 당일 이전 파일을 보존하고 날짜가 바뀌면 다시 001',
    async (file) => {
      const dir = join(root, folder)
      await fs.mkdir(dir)
      await fs.writeFile(join(dir, file), 'old')
      const first = await save(file, 1)
      const second = await save(file, 2)
      vi.setSystemTime(new Date(2026, 0, 3, 0, 1))
      const next = await save(file, 3)
      const expected = (suffix: string): string => file.replace(/(\.[^.]+)$/, `_${suffix}$1`)
      expect([first, second, next].map((r) => basename(r.path))).toEqual([
        expected('20260102_r001'),
        expected('20260102_r002'),
        expected('20260103_r001')
      ])
      expect(await fs.readFile(join(dir, file), 'utf8')).toBe('old')
      expect(await fs.readFile(first.path)).toEqual(Buffer.from([1]))
      expect(await fs.readFile(second.path)).toEqual(Buffer.from([2]))
      expect(await fs.readdir(dir)).toHaveLength(4)
    }
  )

  it('같은 기본 이름으로 동시에 저장해도 각 파일의 내용과 순번이 유지된다', async () => {
    const files = await Promise.all(Array.from({ length: 8 }, (_, i) => save(png, i)))
    expect(files.map((r) => basename(r.path)).sort()).toEqual(
      files.map((_, i) => `작품_01_ko_20260102_r00${i + 1}.png`)
    )
    for (const [i, result] of files.entries()) {
      expect(await fs.readFile(result.path)).toEqual(Buffer.from([i]))
    }
    expect(await fs.readdir(join(root, folder))).toHaveLength(8)
  })

  it('중간 번호가 없어도 마지막 다음 번호를 쓰고 다른 이름과 확장자는 따로 센다', async () => {
    const dir = join(root, folder)
    await fs.mkdir(dir)
    await fs.writeFile(join(dir, '작품_01_ko_20260102_r999.png'), 'kept')
    expect(basename((await save(png, 1)).path)).toBe('작품_01_ko_20260102_r1000.png')
    expect(basename((await save('작품_01_ko.webp', 2)).path)).toBe('작품_01_ko_20260102_r001.webp')
    expect(basename((await save('다른.png', 3)).path)).toBe('다른_20260102_r001.png')
  })

  it('하드 링크가 없는 드라이브에서도 동시에 생긴 파일을 교체하지 않는다', async () => {
    vi.spyOn(fs, 'link').mockImplementation(async (_, target) => {
      if (String(target).endsWith('r001.png')) await fs.writeFile(target, 'other')
      throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' })
    })
    const result = await save(png, 7)
    expect(basename(result.path)).toBe('작품_01_ko_20260102_r002.png')
    expect(await fs.readFile(result.path.replace('r002', 'r001'), 'utf8')).toBe('other')
    expect(await fs.readFile(result.path)).toEqual(Buffer.from([7]))
  })

  it('저장 실패 때 임시 파일을 치우고 경로와 형식 검사를 유지한다', async () => {
    vi.spyOn(fs, 'link').mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }))
    await expect(save(png, 1)).rejects.toThrow('full')
    await expect(save('../outside.png', 2)).rejects.toThrow('잘못된 파일 이름')
    await expect(save('표지.jpg', 3)).rejects.toThrow('png·webp')
    expect(await fs.readdir(join(root, folder))).toEqual([])
  })
})
