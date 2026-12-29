/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { MarkdownBody } from '../markdown'
import { OpenMediaContext } from '../media-link'
import MediaPane from './MediaPane'

afterEach(cleanup)

function mount(path: string | null, reply: unknown = { ok: false, error: 'File not found in this project.' }) {
  const openMedia = vi.fn().mockResolvedValue(reply)
  const releaseMedia = vi.fn().mockResolvedValue(undefined)
  window.farol = { project: { openMedia, releaseMedia } } as unknown as typeof window.farol
  const onClose = vi.fn()
  const pane = (nonce: number, active = true) => (
    <MediaPane target={path ? { path, cwd: '/repo', nonce } : null} active={active} onClose={onClose} />
  )
  return { openMedia, releaseMedia, onClose, pane, ...render(pane(1)) }
}

it('shows an image, and reads it again when it is opened again', async () => {
  const { openMedia, rerender, pane } = mount('out/shot.png', { ok: true, kind: 'image', url: 'farol-media://file/1' })
  expect((await screen.findByAltText('shot.png')).getAttribute('src')).toBe('farol-media://file/1')
  expect(openMedia).toHaveBeenCalledWith('/repo', 'out/shot.png')
  rerender(pane(2))
  expect(openMedia).toHaveBeenCalledTimes(2)
  await screen.findByAltText('shot.png')
})

it('releases a file once nothing shows it, also when it finishes opening too late', async () => {
  const reply = { ok: true, kind: 'image', url: 'farol-media://file/1' }
  const shown = mount('a.png', reply)
  await screen.findByAltText('a.png')
  expect(shown.releaseMedia).not.toHaveBeenCalled()
  shown.unmount()
  expect(shown.releaseMedia.mock.calls).toEqual([[reply.url]])

  const late = mount('b.png', reply)
  late.unmount()
  expect(late.releaseMedia).not.toHaveBeenCalled()
  await vi.waitFor(() => expect(late.releaseMedia.mock.calls).toEqual([[reply.url]]))
})

it('plays a video and pauses it when the project goes off screen', async () => {
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)
  const { container, rerender, pane } = mount('demo.mp4', { ok: true, kind: 'video', url: 'farol-media://file/2' })
  await vi.waitFor(() => expect(container.querySelector('video')?.controls).toBe(true))
  expect(pause).not.toHaveBeenCalled()
  rerender(pane(1, false))
  expect(pause).toHaveBeenCalled()
})

it('says why a file does not open, and closes', async () => {
  const { onClose } = mount('gone.png')
  expect((await screen.findByRole('alert')).textContent).toBe('File not found in this project.')
  fireEvent.click(screen.getByRole('button', { name: 'Close media' }))
  expect(onClose).toHaveBeenCalled()
})

it('explains itself with nothing open', () => {
  mount(null)
  expect(screen.getByText(/Click an image or video link/)).toBeTruthy()
})

it('opens from a link, an image or a path in inline code in a chat reply', () => {
  const open = vi.fn()
  render(
    <OpenMediaContext.Provider value={open}>
      <MarkdownBody text={'See [the demo](out/demo.mp4), ![](shot.png) and `a/b.gif`, not `open b.gif`.'} />
    </OpenMediaContext.Provider>
  )
  const links = screen.getAllByRole('button')
  expect(links.map((link) => link.textContent)).toEqual(['the demo', 'shot.png', 'a/b.gif'])
  links.forEach((link) => fireEvent.click(link))
  expect(open.mock.calls).toEqual([['out/demo.mp4'], ['shot.png'], ['a/b.gif']])
})
