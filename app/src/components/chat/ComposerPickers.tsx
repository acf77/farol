import { useEffect, useRef, useState } from 'react'
import type { AgentSkill, AiProvider } from '@shared/types'
import {
  convertSkillDraft,
  filterSkills,
  insertSkillText,
  retainSkillWarning,
  skillMenuQuery,
  skillWarningLine
} from '@shared/skills'
import { C, MONO, ELLIPSIS } from '../../theme'

interface ComposerPickerMenuProps {
  label: string
  menuPos: { left: number; bottom: number; width: number }
  empty: string
  items: { key: string; label: string }[]
  index: number
  onHover: (i: number) => void
  onPick: (i: number) => void
}

export function ComposerPickerMenu({
  label,
  menuPos,
  empty,
  items,
  index,
  onHover,
  onPick
}: ComposerPickerMenuProps) {
  return (
    <div
      role="listbox"
      aria-label={label}
      style={{
        position: 'fixed',
        left: menuPos.left,
        bottom: menuPos.bottom,
        width: Math.min(menuPos.width, label === 'Files' ? 360 : 280),
        zIndex: 70,
        maxHeight: 220,
        overflow: 'auto',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        background: C.panel,
        borderRadius: 8,
        boxShadow: '0 8px 24px #00000059',
        padding: 6
      }}
    >
      {!items.length ? (
        <div style={{ padding: '6px 10px', fontSize: 13, lineHeight: '20px', color: C.textMuted }}>{empty}</div>
      ) : (
        items.map((item, i) => (
          <button
            key={item.key}
            type="button"
            role="option"
            aria-selected={i === index}
            className="bf-focus"
            onMouseEnter={() => onHover(i)}
            onClick={() => onPick(i)}
            style={{
              display: 'flex',
              alignItems: 'center',
              flex: 'none',
              height: 32,
              width: '100%',
              padding: '0 10px',
              textAlign: 'left',
              border: 'none',
              borderRadius: 6,
              background: i === index ? C.hair : 'transparent',
              color: i === index ? C.text : C.textMuted,
              fontFamily: label === 'Files' ? MONO : 'inherit',
              fontSize: label === 'Files' ? 12 : 13,
              cursor: 'pointer',
              ...ELLIPSIS
            }}
          >
            {item.label}
          </button>
        ))
      )}
    </div>
  )
}

export type ComposerPicker = {
  count: number
  index: number
  setIndex: React.Dispatch<React.SetStateAction<number>>
  close: () => void
  pick: () => void
}

function pickerHandle<T>(
  items: readonly T[],
  index: number,
  setIndex: React.Dispatch<React.SetStateAction<number>>,
  close: () => void,
  pick: (item: T) => void
): ComposerPicker {
  return {
    count: items.length,
    index,
    setIndex,
    close,
    pick: () => {
      const item = items[index] ?? items[0]
      if (item) pick(item)
    }
  }
}

function mentionFromCaret(value: string, caret: number): { query: string; start: number } | null {
  const prefix = value.slice(0, caret)
  const at = prefix.lastIndexOf('@')
  if (at === -1) return null
  const body = prefix.slice(at + 1)
  if (/\s/.test(body)) return null
  return { query: body, start: at }
}

function composerPickerState(
  value: string,
  caret: number
): { skillQuery: string | null; mention: { query: string; start: number } | null } {
  const skillQuery = skillMenuQuery(value, caret)
  if (skillQuery !== null) return { skillQuery, mention: null }
  return { skillQuery: null, mention: mentionFromCaret(value, caret) }
}

function applyMentionInsert(
  text: string,
  mention: { start: number } | null,
  selectionStart: number | undefined,
  file: string
): { text: string; caret: number | null } {
  if (!mention || selectionStart === undefined) {
    const next = `${text ? `${text} ` : ''}@${file} `
    return { text: next, caret: null }
  }
  const before = text.slice(0, mention.start)
  const after = text.slice(selectionStart)
  return { text: `${before}@${file} ${after}`, caret: before.length + file.length + 2 }
}

function focusCaret(node: HTMLTextAreaElement | null, caret: number): void {
  window.setTimeout(() => {
    node?.focus()
    node?.setSelectionRange(caret, caret)
  }, 0)
}

export function handlePickerKeys(e: React.KeyboardEvent, picker: ComposerPicker | null): boolean {
  if (!picker) return false
  if (e.key === 'Escape') {
    e.preventDefault()
    picker.close()
    return true
  }
  if (!picker.count) return false
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    picker.setIndex((i) => Math.min(i + 1, picker.count - 1))
    return true
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault()
    picker.setIndex((i) => Math.max(i - 1, 0))
    return true
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    picker.pick()
    return true
  }
  return false
}

/** The composer's `@file` and skill pickers: what the caret opened, their choices, and what picking inserts. */
export function useComposerPickers({
  projectPath,
  provider,
  text,
  setText,
  textareaRef,
  boxRef
}: {
  projectPath: string
  provider: AiProvider
  text: string
  setText: (text: string) => void
  textareaRef: React.RefObject<HTMLTextAreaElement>
  /** The composer's box, which the menu sits above. */
  boxRef: React.RefObject<HTMLDivElement>
}) {
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null)
  const [mentionFiles, setMentionFiles] = useState<string[]>([])
  const [mentionIndex, setMentionIndex] = useState(0)
  const [skills, setSkills] = useState<AgentSkill[]>([])
  const [skillQuery, setSkillQuery] = useState<string | null>(null)
  const [skillIndex, setSkillIndex] = useState(0)
  const [skillWarning, setSkillWarning] = useState<string[]>([])
  const [menuPos, setMenuPos] = useState<{ left: number; bottom: number; width: number } | null>(null)
  const skillsRef = useRef<AgentSkill[]>([])
  const providerRef = useRef(provider)
  const skillHits = skillQuery !== null ? filterSkills(skills, skillQuery) : []

  useEffect(() => {
    if (!mention) {
      setMentionFiles([])
      return
    }
    let cancelled = false
    void window.farol.project.listFiles(projectPath, mention.query).then((files) => {
      if (!cancelled) {
        setMentionFiles(files.slice(0, 40))
        setMentionIndex(0)
      }
    })
    return () => {
      cancelled = true
    }
  }, [mention, projectPath])

  useEffect(() => {
    let cancelled = false
    void window.farol.project.listSkills(projectPath, provider).then((next) => {
      if (cancelled) return
      const from = providerRef.current
      if (from !== provider) {
        const prevNames = new Set(skillsRef.current.map((skill) => skill.name))
        const nextNames = new Set(next.map((skill) => skill.name))
        const result = convertSkillDraft(
          textareaRef.current?.value ?? '',
          provider,
          nextNames,
          prevNames
        )
        setText(result.text)
        setSkillWarning(result.unavailable)
        setSkillQuery(null)
        providerRef.current = provider
      }
      skillsRef.current = next
      setSkills(next)
    })
    return () => {
      cancelled = true
    }
  }, [projectPath, provider])

  useEffect(() => {
    setSkillIndex(0)
  }, [skillQuery, skills])

  const pickerOpen = mention !== null || skillQuery !== null
  useEffect(() => {
    if (!pickerOpen) {
      setMenuPos(null)
      return
    }
    const place = (): void => {
      const box = boxRef.current
      if (!box) return
      const r = box.getBoundingClientRect()
      setMenuPos({ left: r.left, bottom: window.innerHeight - r.top + 8, width: r.width })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [pickerOpen])

  const insertSkill = (skill: AgentSkill): void => {
    const next = insertSkillText(text, skill.token)
    setText(next.text)
    setSkillQuery(null)
    setSkillWarning((names) => retainSkillWarning(next.text, names))
    focusCaret(textareaRef.current, next.caret)
  }

  const insertMention = (file: string): void => {
    const node = textareaRef.current
    const next = applyMentionInsert(text, mention, node?.selectionStart, file)
    setText(next.text)
    setMention(null)
    if (next.caret !== null) focusCaret(node, next.caret)
  }

  /** Open or close the pickers for where the caret is. */
  const sync = (value: string, caret: number): void => {
    const next = composerPickerState(value, caret)
    setSkillQuery(next.skillQuery)
    setMention(next.mention)
  }

  const typed = (value: string, caret: number): void => {
    setSkillWarning((names) => retainSkillWarning(value, names))
    sync(value, caret)
  }

  const reset = (): void => {
    setMention(null)
    setSkillQuery(null)
    setSkillWarning([])
  }

  /** What the open picker takes from the keyboard, and what its menu shows once it has a place. */
  const open = (): { handle: ComposerPicker; menu: Omit<ComposerPickerMenuProps, 'menuPos'> } | null => {
    if (skillQuery !== null) {
      return {
        handle: pickerHandle(skillHits, skillIndex, setSkillIndex, () => setSkillQuery(null), insertSkill),
        menu: {
          label: 'Skills',
          empty: skillQuery ? 'No matching skills' : 'No skills found',
          items: skillHits.map((item) => ({ key: item.name, label: item.name })),
          index: skillIndex,
          onHover: setSkillIndex,
          onPick: (i) => {
            const item = skillHits[i]
            if (item) insertSkill(item)
          }
        }
      }
    }
    if (!mention) return null
    return {
      handle: pickerHandle(mentionFiles, mentionIndex, setMentionIndex, () => setMention(null), insertMention),
      menu: {
        label: 'Files',
        empty: mention.query ? 'No matching files' : 'Type to filter project files…',
        items: mentionFiles.map((file) => ({ key: file, label: `@${file}` })),
        index: mentionIndex,
        onHover: setMentionIndex,
        onPick: (i) => {
          const file = mentionFiles[i]
          if (file) insertMention(file)
        }
      }
    }
  }
  const picker = open()

  return {
    skillWarning: skillWarningLine(skillWarning, provider),
    handle: picker?.handle ?? null,
    menu: picker && menuPos ? { ...picker.menu, menuPos } : null,
    sync,
    typed,
    reset
  }
}
