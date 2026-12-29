import { useCallback, useRef, useState } from 'react'
import type { Pipeline, Project } from '@shared/types'
import { clockStamp } from '../run-events'
import { C } from '../theme'
import type { DetailLog, EditorState, RunsByBranch } from '../types'

const api = window.farol

const MAX_DETAIL_LOGS = 40

/** The project's pipelines, the runs of each per branch, the one selected, and the editor's draft. */
export function usePipelineStore(project: Project) {
  const [pipelines, setPipelines] = useState<Pipeline[]>([])
  const [runs, setRuns] = useState<RunsByBranch>({})
  const [detailLogs, setDetailLogs] = useState<DetailLog[]>([])
  const [selId, setSelId] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorState | null>(null)

  const pipelinesRef = useRef<Pipeline[]>([])

  pipelinesRef.current = pipelines

  const pushLog = useCallback((text: string, color: string) => {
    setDetailLogs((prev) => [...prev, { t: clockStamp(), text, color }].slice(-MAX_DETAIL_LOGS))
  }, [])

  const persist = useCallback(
    (next: Pipeline[]) => {
      const before = pipelinesRef.current
      setPipelines(next)
      // Runs use what is saved, so after a failed save show that again.
      void api.pipelines.save(project.path, next).catch(async () => {
        pushLog('Could not save the pipelines, so the last change was undone.', C.red)
        // An empty answer can also mean that the project could not be read.
        const saved = await api.pipelines.load(project.path).catch(() => [])
        setPipelines(saved.length ? saved : before)
      })
    },
    [project, pushLog]
  )

  return {
    pipelines,
    setPipelines,
    pipelinesRef,
    runs,
    setRuns,
    detailLogs,
    setDetailLogs,
    selId,
    setSelId,
    editor,
    setEditor,
    pushLog,
    persist
  }
}
