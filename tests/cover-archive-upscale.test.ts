import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import sharp from 'sharp'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { CoverProject } from '../src/shared/cover'

const root = mkdtempSync(join(tmpdir(), 'cover-archive-'))
vi.mock('electron', () => ({ app: { getPath: () => root } }))

const archive = await import('../src/main/cover/archive')

afterAll(() => rmSync(root, { recursive: true, force: true }))

const solid = (w: number, h: number, c: [number, number, number]): Promise<Buffer> =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: c[0], g: c[1], b: c[2] } } })
    .png()
    .toBuffer()

describe('addUpscaledCoverArchive', () => {
  it('배경 확장본을 새 기록으로 넣고 검열 마스크도 같은 크기로 늘린다', async () => {
    const bg = await solid(40, 20, [200, 100, 50])
    const mask = await solid(40, 20, [255, 255, 255])
    const blobs: Record<string, Buffer> = { bg1: bg, m1: mask }
    const project = {
      id: 'p1',
      name: '작품',
      updatedAt: 1,
      backgrounds: [
        { id: 'b', name: '배경', blobKey: 'bg1', width: 40, height: 20, maskKey: 'm1' }
      ],
      typos: []
    } as unknown as CoverProject
    await archive.recordCoverProject(project, async (k) => blobs[k] ?? null)
    const before = await archive.listCoverArchive()
    const src = before.find((x) => x.kind === 'background')!
    expect(src.maskPath).toBeTruthy()

    const up = await solid(80, 40, [210, 110, 60])
    const id = await archive.addUpscaledCoverArchive(src.id, up)
    const after = await archive.listCoverArchive()
    const item = after.find((x) => x.id === id)!
    expect(item.name).toBe('배경 2x')
    expect([item.width, item.height]).toEqual([80, 40])
    expect(item.kind).toBe('background')
    expect(item.maskPath).toBeTruthy()
    const m = await sharp(readFileSync(item.maskPath!)).metadata()
    expect([m.width, m.height]).toEqual([80, 40])
    // 원본 기록은 그대로 남는다
    expect(after.some((x) => x.id === src.id)).toBe(true)

    // 같은 확장본을 다시 넣어도 기록이 늘지 않는다
    await archive.addUpscaledCoverArchive(src.id, up)
    expect((await archive.listCoverArchive()).length).toBe(after.length)
    // 확장본을 다시 확장하면 이름에 2x가 겹치지 않는다
    const id2 = await archive.addUpscaledCoverArchive(id, await solid(160, 80, [1, 2, 3]))
    expect((await archive.listCoverArchive()).find((x) => x.id === id2)!.name).toBe('배경 2x')
  })

  it('타이포 기록은 확장하지 않는다', async () => {
    const typo = await solid(10, 10, [0, 0, 0])
    const project = {
      id: 'p2',
      name: '작품2',
      updatedAt: 2,
      backgrounds: [],
      typos: [{ id: 't', name: '타이포', blobKey: 't1', width: 10, height: 10 }]
    } as unknown as CoverProject
    await archive.recordCoverProject(project, async (k) => (k === 't1' ? typo : null))
    const t = (await archive.listCoverArchive()).find((x) => x.kind === 'typo')!
    await expect(archive.addUpscaledCoverArchive(t.id, typo)).rejects.toThrow()
  })
})
