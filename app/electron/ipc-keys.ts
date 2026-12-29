import { ipcMain } from 'electron'
import {
  clearOpenRouter,
  refreshOpenRouterCatalog,
  saveOpenRouterKey,
  setOpenRouterPinned
} from './openrouter'
import { checkJev, clearJev, saveJevKey } from './jev'
import { clearProviderKey, saveProviderKey } from './provider-keys'
import { providerUsage } from './usage'
import { clearSpendKey, readSpend, saveSpendKey, spendKeyStatus } from './spend'

/** Provider keys, their catalogs, and the usage and spend they unlock. */
export function registerKeyIpc(): void {
  ipcMain.handle('openrouter:saveKey', (_e, key: string) => saveOpenRouterKey(key))
  ipcMain.handle('openrouter:clearKey', clearOpenRouter)
  ipcMain.handle('openrouter:refresh', refreshOpenRouterCatalog)
  ipcMain.handle('openrouter:setPinned', (_e, ids: string[]) => setOpenRouterPinned(ids))
  ipcMain.handle('providerKey:save', (_e, name: unknown, key: unknown) => saveProviderKey(name, key))
  ipcMain.handle('providerKey:clear', (_e, name: unknown) => clearProviderKey(name))
  ipcMain.handle('jev:saveKey', (_e, key: string) => saveJevKey(key))
  ipcMain.handle('jev:clearKey', clearJev)
  ipcMain.handle('jev:check', checkJev)
  ipcMain.handle('usage:read', providerUsage)
  ipcMain.handle('spend:read', (_e, force: unknown) => readSpend(force))
  ipcMain.handle('spend:keys', spendKeyStatus)
  ipcMain.handle('spend:saveKey', (_e, name: unknown, key: unknown) => saveSpendKey(name, key))
  ipcMain.handle('spend:clearKey', (_e, name: unknown) => clearSpendKey(name))
}
