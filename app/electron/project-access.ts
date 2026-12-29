import fs from 'fs'
import path from 'path'
import type { Project } from '../shared/types'
import type { ProjectRoot } from '../shared/session'
import { unscopedRuntimeId } from '../shared/runtime'
import { confineTo, isInside, realPath, type Confined } from './confine'
import { repositoryOf } from './git-worktree'
import { loadProjectRoots, saveOpenProjects, toProject } from './store'

/** What the main process knows of each project: where its folder must be, for one that is only trusted while it stays there. */
type Known = ReadonlyMap<string, ProjectRoot | undefined>

/**
 * Which folders may be open projects. The window asks to open and save projects, but it does not decide: a folder
 * counts only when a person chose it in the system's dialog, when it was already saved as open, or when it is
 * inside such a project or a linked worktree of one.
 *
 * A linked worktree, or a folder opened because another project holds it, is trusted for the repository it belongs to.
 * That is recorded and checked again on each use, since another repository can later sit at the same path.
 */
export class ProjectAccess {
  /** Projects that were opened and not closed since. */
  private admitted = new Map<string, ProjectRoot | undefined>()
  /** The window's last saved list, and the projects it restored from the one before. */
  private saved: string[] = []
  /** Goes up with each save, so work that awaited can tell that a project may have closed meanwhile. */
  private saves = 0

  constructor(private worktreesOf: (project: string) => Promise<readonly string[]>) {}

  /** A person chose `dir` in the system's own dialog. Never call this with a path the window sent. */
  async choose(dir: string): Promise<Project> {
    const project = toProject(dir)
    this.admitted.set(project.path, await this.rootOf(project.path, false))
    return project
  }

  /** The project at `dir`, a path the window sent, or undefined when it may not be opened. */
  async open(dir: unknown): Promise<Project | undefined> {
    if (typeof dir !== 'string' || !dir.trim()) return undefined
    const wanted = path.resolve(dir)
    const saves = this.saves
    const stored = await loadProjectRoots()
    const known: Known = new Map([...stored, ...this.admitted])
    const at = await this.confineAmong(known, wanted)
    if (!at || !fs.statSync(at.dir, { throwIfNoEntry: false })?.isDirectory()) return undefined
    // A known project keeps the path it was opened by; anything else is opened where the check found it.
    const project = toProject(known.has(wanted) ? wanted : at.dir)
    const root = known.get(project.path) ?? (await this.rootOf(project.path, !known.has(project.path)))
    // The project that allowed this may have closed during the checks, so check again against what is open now.
    if (saves !== this.saves) return this.open(dir)
    if (stored.has(wanted)) this.saved = [...this.saved, wanted]
    this.admitted.set(project.path, root)
    return project
  }

  /**
   * Save the window's list of open projects, less any it was never allowed to open. A project that left the list must
   * pass the check again: by then its folder may be gone, and another repository may sit there.
   */
  save(paths: unknown, activePath: unknown): Promise<{ previous: string[]; current: string[] }> {
    const next: string[] = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string') : []
    for (const p of this.saved) if (!next.includes(p)) this.admitted.delete(p)
    this.saved = next
    this.saves++
    return saveOpenProjects(next, typeof activePath === 'string' ? activePath : null, new Map(this.admitted))
  }

  /** The open projects that are still what they were when they were opened. */
  async openPaths(): Promise<string[]> {
    const open = await loadProjectRoots()
    const kept = await Promise.all([...open].map(([, root]) => this.unchanged(root)))
    return [...open.keys()].filter((_, i) => kept[i])
  }

  /**
   * Where `cwd` really is, when it is in an open project or a linked worktree of one; undefined otherwise. With
   * `project`, only that project counts, and only while it is open.
   */
  async confine(cwd: unknown, project?: string): Promise<Confined | undefined> {
    const open = await loadProjectRoots()
    if (project === undefined) return this.confineAmong(open, cwd)
    return open.has(project) ? this.confineAmong(new Map([[project, open.get(project)]]), cwd) : undefined
  }

  /** The real folder of the open project that a runner slot id belongs to: the window scopes each id to its project. */
  async pipelineHome(slotId: string): Promise<string | undefined> {
    for (const [project, root] of await loadProjectRoots()) {
      if (unscopedRuntimeId(project, slotId) === null) continue
      return (await this.confineAmong(new Map([[project, root]]), project))?.dir
    }
    return undefined
  }

  /** Every project's own folder is tried before any worktree is asked for, so the usual case runs little git. */
  private async confineAmong(projects: Known, cwd: unknown): Promise<Confined | undefined> {
    for (const [project, root] of projects) {
      const own = await confineTo([project], cwd)
      if (own && (await this.unchanged(root))) return own
    }
    for (const [project, root] of projects) {
      const linked = (await this.unchanged(root)) && (await confineTo(await this.worktreesOf(project), cwd))
      if (linked) return linked
    }
    return undefined
  }

  /** What to hold a project to, or undefined for one a person chose that is its own repository, or in none. */
  private async rootOf(project: string, derived: boolean): Promise<ProjectRoot | undefined> {
    const dir = (await realPath(project)) ?? project
    const repository = await repositoryOf(dir)
    const linked = repository !== undefined && !isInside(dir, repository)
    return derived || linked ? { path: project, dir, ...(repository ? { repository } : {}) } : undefined
  }

  private async unchanged(root: ProjectRoot | undefined): Promise<boolean> {
    if (!root) return true
    if ((await realPath(root.path)) !== root.dir) return false
    return root.repository === undefined || (await repositoryOf(root.dir)) === root.repository
  }
}
