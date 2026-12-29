import { ipcMain } from 'electron'
import type { Pipeline, Project, ProjectWriteOpts } from '../shared/types'
import { isAiProvider } from '../shared/ai'
import type { Confined } from './confine'
import { listProjectDir, listProjectFiles, readProjectFile, saveChatAttachment, writeProjectFile } from './files'
import { openProjectMedia, releaseMedia } from './media'
import { openRouterAgent } from './openrouter-agent'
import { listAgentSkills } from './skills'
import { loadPipelines, queuePipelineSave, readRecents, savePipelines, type PipelineWatcher } from './store'

/** What the project requests need from the app: its check on which folder a request may touch, and how a project opens. */
export interface ProjectIpcHost {
  openProjectDir: (cwd: unknown) => Promise<Confined | undefined>
  chooseProject: () => Promise<Project | null>
  openProject: (dir: unknown) => Promise<Project | null>
  pipelineFiles: Pick<PipelineWatcher, 'watch'>
  syncProjectGitHooks: (dir: string, socketFor?: string, pipelines?: Pipeline[]) => Promise<void>
}

const OUTSIDE = { ok: false, error: 'Path is outside the project.' } as const

/** Files of a project. The window names the folder, so each request works in the folder `openProjectDir` found, or not at all. */
function registerFileIpc({ openProjectDir }: ProjectIpcHost): void {
  ipcMain.handle('project:listFiles', async (_e, projectPath: unknown, query?: unknown) => {
    const at = await openProjectDir(projectPath)
    return at ? listProjectFiles(at.dir, typeof query === 'string' ? query : '') : []
  })
  ipcMain.handle('project:listDir', async (_e, projectPath: unknown, relDir?: unknown) => {
    const at = await openProjectDir(projectPath)
    return at ? listProjectDir(at.dir, typeof relDir === 'string' ? relDir : '') : OUTSIDE
  })
  ipcMain.handle('project:readFile', async (_e, projectPath: unknown, relPath: unknown) => {
    const at = await openProjectDir(projectPath)
    return at && typeof relPath === 'string' ? readProjectFile(at.dir, relPath) : OUTSIDE
  })
  ipcMain.handle(
    'project:writeFile',
    async (_e, projectPath: unknown, relPath: unknown, content: unknown, opts?: ProjectWriteOpts) => {
      const at = await openProjectDir(projectPath)
      return at && typeof relPath === 'string' && typeof content === 'string'
        ? writeProjectFile(at.dir, relPath, content, opts ?? {})
        : OUTSIDE
    }
  )
  ipcMain.handle('project:listSkills', async (_e, projectPath: unknown, provider: unknown) => {
    const at = await openProjectDir(projectPath)
    return at && isAiProvider(provider) ? listAgentSkills(at.dir, provider, undefined, openRouterAgent()) : []
  })
  ipcMain.handle('project:saveAttachment', async (_e, projectPath: unknown, name: unknown, data: ArrayBuffer) => {
    const at = await openProjectDir(projectPath)
    return at && typeof name === 'string' && data ? saveChatAttachment(at.dir, name, Buffer.from(data)) : null
  })
  ipcMain.handle('project:openMedia', (_e, cwd: unknown, target: unknown) =>
    openProjectMedia(() => openProjectDir(cwd), typeof target === 'string' ? target : '')
  )
  ipcMain.handle('project:releaseMedia', (_e, url: unknown) => {
    if (typeof url === 'string') releaseMedia(url)
  })
}

/**
 * Loading a project's pipelines also installs its git hooks, so both requests stay inside the open projects. They work
 * in the folder the check found; the path the window sent only names the project, for its events and its bridge.
 */
function registerPipelinesIpc({ openProjectDir, pipelineFiles, syncProjectGitHooks }: ProjectIpcHost): void {
  ipcMain.handle('pipelines:load', async (_e, projectPath: string) => {
    const at = await openProjectDir(projectPath)
    if (!at) return []
    void pipelineFiles.watch(at.dir, projectPath)
    const pipelines = await loadPipelines(at.dir)
    void syncProjectGitHooks(at.dir, projectPath, pipelines)
    return pipelines
  })
  ipcMain.handle('pipelines:save', (_e, projectPath: string, pipelines: Pipeline[]) =>
    queuePipelineSave(async () => {
      const at = await openProjectDir(projectPath)
      if (!at) throw new Error('This folder is not in an open project.')
      await savePipelines(at.dir, pipelines)
    })
  )
}

export function registerProjectIpc(host: ProjectIpcHost): void {
  ipcMain.handle('project:open', () => host.chooseProject())
  ipcMain.handle('project:openPath', (_e, dir: unknown) => host.openProject(dir))
  ipcMain.handle('project:recents', () => readRecents())
  registerFileIpc(host)
  registerPipelinesIpc(host)
}
