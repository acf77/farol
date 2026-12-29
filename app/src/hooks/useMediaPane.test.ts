/**
 * @vitest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { Surface } from '../workspace-layout'
import { useMediaPane } from './useMediaPane'

function mount(surfaces: Surface[] = ['chat', 'media']) {
  const workspace = { reveal: vi.fn(), close: vi.fn(), show: vi.fn(), surfaces }
  return { workspace, ...renderHook(({ cwd }) => useMediaPane(workspace, cwd), { initialProps: { cwd: '/repo-feature' } }) }
}

it('keeps the folder of the chat a file was opened from when another chat comes on screen', () => {
  const { workspace, result, rerender } = mount()
  act(() => result.current.open('out/shot.png'))
  expect(workspace.reveal).toHaveBeenCalledWith('media')
  rerender({ cwd: '/repo' })
  expect(result.current.target).toEqual({ path: 'out/shot.png', cwd: '/repo-feature', nonce: 1 })
  act(() => result.current.open('out/shot.png'))
  expect(result.current.target).toEqual({ path: 'out/shot.png', cwd: '/repo', nonce: 2 })
})

it('closes its pane, or gives way to the chat when it is the only one', () => {
  const beside = mount()
  act(() => beside.result.current.close())
  expect(beside.workspace.close).toHaveBeenCalledWith('media')
  const alone = mount(['media'])
  act(() => alone.result.current.close())
  expect(alone.workspace.show).toHaveBeenCalledWith('chat')
})
