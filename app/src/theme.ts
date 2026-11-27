/** Palette sampled from Farol's charcoal desktop references. */

export const C = {
  /** App shell and chat canvas (Paper token --color-ground). */
  app: '#181817',
  /** Hairline between flat panes (--color-hairline). */
  hair: '#F0F0EC14',
  /** Raised surface (--color-raised). */
  sidebar: '#232322',
  panel: '#2D2D2B',

  border: '#3E3E3A',

  text: '#F0F0EC',
  textSoft: '#D8D8D3',
  textMuted: '#A1A19A',
  faint: '#777772',
  fainter: '#595956',

  textRow: '#C4C4BE',

  /** Violet: selection, primary action, running state, and keyboard focus. */
  accent: '#CFB8FF',
  accentInk: '#1E1830',
  green: '#87C9AE',
  red: '#FF625A',
  /** Violet identifies agent and model work. */
  purpleSoft: '#CFB8FF',
  yellow: '#FFBE2E',
  yellowDim: 'oklch(0.48 0.1 85)'
} as const

export const EYEBROW: React.CSSProperties = {
  fontSize: 11, fontWeight: 500, letterSpacing: '0.08em', lineHeight: '16px', textTransform: 'uppercase', color: C.faint
}

export const BARE_BUTTON: React.CSSProperties = { padding: 0, border: 0, background: 'transparent', font: 'inherit' }

/** Colours for Farol's own run-log lines (DESIGN.md § Run Log). */
export const LINE = {
  def: '#F0F0EC',
  dim: '#A1A19A',
  cmd: '#F7F7F2',
  head: '#CFB8FF',
  step: '#F0F0EC',
  ok: '#87C9AE',
  err: '#FF625A',
  ai: '#B894FF',
  warn: '#FFBE2E',
  echo: '#C4C4BE'
} as const

export type LineKind = keyof typeof LINE

/**
 * The flat pane every top-level surface sits in — chat, terminal and code share
 * this shell, separated from each other by a hairline, and only their `flex`
 * and background differ.
 */
export const PANE: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  background: C.app,
  overflow: 'hidden'
}

/** Single-line truncation. */
export const ELLIPSIS: React.CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
}

export const MONO =
  '"Atkinson Hyperlegible Mono", ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace'
export const UI =
  '"Atkinson Hyperlegible Next", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif'

export function seg(kind: LineKind) {
  return {
    color: LINE[kind],
    bold: kind === 'cmd' || kind === 'head' || kind === 'step'
  }
}
