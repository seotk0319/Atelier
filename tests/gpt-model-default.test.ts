import { afterEach, expect, it, vi } from 'vitest'
import { GPT_MODELS } from '../src/shared/gpt'
import { buildBody } from '../src/main/gpt/client'

vi.mock('../src/renderer/src/stores/layout-store', () => ({ useLayoutStore: {} }))
vi.mock('../src/renderer/src/stores/toast-store', () => ({ toast: vi.fn() }))

async function load(raw: string | null = null): Promise<{
  store: typeof import('../src/renderer/src/stores/gpt-store').useGptStore
  setItem: ReturnType<typeof vi.fn>
  invoke: ReturnType<typeof vi.fn>
}> {
  vi.resetModules()
  const setItem = vi.fn()
  const invoke = vi.fn().mockResolvedValue({ ids: ['mock'] })
  vi.stubGlobal('localStorage', { getItem: () => raw, setItem })
  vi.stubGlobal('window', { nais: { invoke } })
  const { useGptStore } = await import('../src/renderer/src/stores/gpt-store')
  return { store: useGptStore, setItem, invoke }
}

afterEach(() => vi.unstubAllGlobals())

it('offers Astra 6.3 once and sends it for new images and edits', async () => {
  const { store, invoke } = await load()
  expect(GPT_MODELS.filter((model) => model === 'gpt-6.3-astra')).toHaveLength(1)
  store.getState().setForm({ prompt: 'sample' })
  await store.getState().generate()
  store.setState({ edit: { b64: 'QQ==', mime: 'image/png', width: 1, height: 1 } })
  await store.getState().generate()
  expect(invoke).toHaveBeenCalledTimes(2)
  for (const [, { request }] of invoke.mock.calls) {
    expect(buildBody(request)).toMatchObject({ model: 'gpt-6.3-astra' })
  }
  expect(invoke.mock.calls[1][1].request.edit).toBeDefined()
})

it('upgrades the previous default without losing the draft or resetting a later choice', async () => {
  const draft = { count: 4, prompt: 'saved', size: '1536x1024', mode: 'auto', quality: 'high' }
  const { store, setItem } = await load(JSON.stringify({ ...draft, model: 'gpt-5.6-luna' }))
  expect(store.getState()).toMatchObject({ ...draft, model: 'gpt-6.3-astra' })
  expect(setItem).not.toHaveBeenCalled()
  store.getState().setForm({ model: 'gpt-5.6-luna' })
  const restored = await load(setItem.mock.calls[0][1])
  expect(restored.store.getState()).toMatchObject({ ...draft, model: 'gpt-5.6-luna' })
})

it('keeps a different saved model and recovers from malformed storage', async () => {
  expect((await load('{"model":"gpt-6-astra"}')).store.getState().model).toBe('gpt-6-astra')
  expect((await load('broken')).store.getState().model).toBe('gpt-6.3-astra')
})
