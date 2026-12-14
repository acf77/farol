/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { defaultSettings, type AppSettings } from '@shared/types'
import SettingsPage from './SettingsPage'

;(window as unknown as { farol: unknown }).farol = { prompts: { load: vi.fn(async () => ({ prompts: [] })) } }

afterEach(cleanup)

function open(settings: AppSettings = defaultSettings()) {
  const onSettings = vi.fn()
  render(<SettingsPage settings={settings} onSettings={onSettings} onAdoptSettings={vi.fn()} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /Version control/ }))
  return onSettings
}

describe('Settings › Version control', () => {
  it('holds the Git and babysitting switches, with merging off', () => {
    open()
    expect(screen.getByRole('switch', { name: 'Let agents use Git' })).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Babysit on its own' })).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Merge when every check passes' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByRole('radiogroup', { name: 'Merge method' })).toBeNull()
  })

  it('turns merging on, and then offers the merge method', () => {
    const onSettings = open()
    fireEvent.click(screen.getByRole('switch', { name: 'Merge when every check passes' }))
    expect(onSettings).toHaveBeenCalledWith(expect.objectContaining({ babysitMerge: true }))
    cleanup()
    const next = open({ ...defaultSettings(), babysitMerge: true })
    fireEvent.click(screen.getByRole('radio', { name: 'Rebase' }))
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ babysitMergeStrategy: 'rebase' }))
  })

  it('keeps the fix budget between 1 and 20', () => {
    const onSettings = open()
    const input = screen.getByRole('spinbutton', { name: 'Fixes before it asks you' })
    fireEvent.change(input, { target: { value: '12' } })
    expect(onSettings).toHaveBeenLastCalledWith(expect.objectContaining({ babysitBudget: 12 }))
    onSettings.mockClear()
    fireEvent.change(input, { target: { value: '25' } })
    fireEvent.change(input, { target: { value: '0' } })
    expect(onSettings).not.toHaveBeenCalled()
  })
})
