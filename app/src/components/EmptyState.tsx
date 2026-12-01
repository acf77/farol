import { C } from '../theme'
import { Button } from './controls'

/** The sidebar's empty panel: nothing is open yet. */
export default function EmptyState({ onOpenProject }: { onOpenProject: () => void }) {
  return (
    <div style={{ boxSizing: 'border-box', width: 232, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 16, padding: 24 }}>
      <div style={{ fontSize: 15, fontWeight: 300, lineHeight: '24px', color: C.text }}>No projects open.</div>
      <div style={{ fontSize: 13, fontWeight: 300, lineHeight: '20px', color: C.textMuted }}>
        Open a repository and each branch gets its own chat, terminal and pipelines.
      </div>
      <Button variant="primary" size="md" onClick={onOpenProject} style={{ alignSelf: 'flex-start' }}>
        Open project
      </Button>
    </div>
  )
}
