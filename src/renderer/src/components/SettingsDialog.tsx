import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  Search,
  Settings2,
  SlidersHorizontal,
  Info,
  Database,
  Pause,
  Play,
  RefreshCw,
  Globe,
  Highlighter,
  KeyRound,
  Keyboard,
  Layers,
  Laptop,
  MessageSquareText,
  Monitor,
  Palette,
  Plus,
  Sparkles,
  Trash2,
  Cpu,
  Terminal,
  Undo2,
  X
} from 'lucide-react'
import { ICON } from '../icons'
import { useStore, type SettingsTab as Tab } from '../store'
import { Overlay } from './Overlay'
import { Experimental } from './Experimental'
import { UpdateSettings } from './UpdateSettings'
import { SettingsSection } from './settings/SettingsSection'
import { SETTINGS_PAGES, matchesSettingsQuery } from './settings/catalogue'
import { KEYBIND_GROUPS, formatBinding } from '../keybinds'
import { DEFAULT_KEYBINDS, DEFAULT_SETTINGS } from '@shared/defaults'
import { formatRelative, modelShortName } from '../format'
import { DebouncedInput, DebouncedTextarea } from './DebouncedField'
import type {
  AppInfo,
  Settings,
  SettingsPatch,
  ImportPreview,
  ImportResult,
  SyncConfig,
  SyncDirection,
  SyncScopes,
  WebServerStatus
} from '@shared/types'
import { asSkillName, whyUnusable, type CustomSkill } from '@shared/skills'
import { EFFORTS, REASONING_LABELS, type ReasoningMode } from '@shared/reasoning'

interface TabDef {
  id: Tab
  label: string
  icon: ReactNode
  /** Newer than the rest, and saying so. See `Experimental`. */
  experimental?: boolean
}

const pageTab = (id: Tab, icon: ReactNode): TabDef => ({
  id,
  icon,
  ...SETTINGS_PAGES[id]
})

const TAB_GROUPS: { title?: string; tabs: TabDef[] }[] = [
  {
    title: 'Preferences',
    tabs: [
      pageTab('general', <Settings2 {...ICON} />),
      pageTab('models', <Cpu {...ICON} />),
      pageTab('appearance', <Palette {...ICON} />),
      pageTab('keys', <Keyboard {...ICON} />)
    ]
  },
  {
    title: 'Account & app',
    tabs: [
      pageTab('account', <KeyRound {...ICON} />),
      pageTab('data', <Database {...ICON} />),
      pageTab('about', <Info {...ICON} />)
    ]
  },
  {
    title: 'Advanced',
    tabs: [
      pageTab('prompts', <MessageSquareText {...ICON} />),
      pageTab('context', <Layers {...ICON} />),
      pageTab('advanced', <SlidersHorizontal {...ICON} />),
      pageTab('web', <Globe {...ICON} />)
    ]
  },
  {
    title: 'Experimental',
    tabs: [
      pageTab('codex', <Terminal {...ICON} />),
      pageTab('antigravity', <Terminal {...ICON} />),
      pageTab('webServer', <Globe {...ICON} />),
      pageTab('skills', <Sparkles {...ICON} />),
      pageTab('keyPoint', <Highlighter {...ICON} />),
      pageTab('sync', <RefreshCw {...ICON} />)
    ]
  }
]

/*
 * Putting one setting back, and only one.
 *
 * Every panel of this size accumulates settings somebody changed once, for a
 * reason they no longer remember, and then lives with — because the only way
 * back is to know what the value used to be. Nothing in the app knew that
 * either; it knew the current value and a file of defaults nobody reads.
 *
 * So the defaults are brought to where the setting is. The control appears
 * only when there is something to undo, which means a panel with nothing out
 * of place looks exactly as it did before — and a panel with three of these
 * showing is answering "what have I changed here?" without being asked.
 */

type Path = string

/**
 * A dotted path, cut where the shape actually has joints.
 *
 * Neither "split at every dot" nor "split at the first" is right, because two
 * of these paths disagree about what a dot means. `keybinds` holds keys that
 * are themselves dotted — `thread.new`, `message.send` — so splitting further
 * would look for `settings.keybinds.thread` and find nothing. `ui.replyChips.cost`
 * is three real levels, so not splitting further would look for a key called
 * `replyChips.cost` and find nothing either. The first version did the latter
 * and the chip switches never showed a Revert at all.
 *
 * So the defaults are asked. At each level, if what is left is a key here, it
 * is the last segment; otherwise cut at the next dot and go in. The defaults
 * have every key by definition, which is what makes them the right thing to
 * ask.
 */
function segmentsOf(path: Path): string[] {
  const out: string[] = []
  let node: unknown = DEFAULT_SETTINGS
  let rest = path

  for (;;) {
    const here = node as Record<string, unknown> | null | undefined
    if (here && typeof here === 'object' && rest in here) {
      out.push(rest)
      return out
    }
    const dot = rest.indexOf('.')
    if (dot === -1) {
      out.push(rest)
      return out
    }
    const head = rest.slice(0, dot)
    out.push(head)
    node = here?.[head]
    rest = rest.slice(dot + 1)
  }
}

function valueAt(source: Settings, path: Path): unknown {
  let node: unknown = source
  for (const key of segmentsOf(path)) {
    const here = node as Record<string, unknown> | null | undefined
    if (!here || typeof here !== 'object') return undefined
    node = here[key]
  }
  return node
}

/** The patch that writes one back, in the shape `saveSettings` merges. */
function patchFor(path: Path, value: unknown): SettingsPatch {
  // Built from the inside out, so three levels nest as three levels.
  const segments = segmentsOf(path)
  let patch: unknown = value
  for (const key of [...segments].reverse()) patch = { [key]: patch }
  return patch as SettingsPatch
}

/*
 * Values here are numbers, strings, booleans, nulls and the odd array of
 * domains — no cycles and nothing exotic — so the cheap comparison is the
 * correct one. Key order comes from the same literal on both sides, since the
 * current value was written from a patch built out of the defaults.
 */
function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

/**
 * The default, said the way a person would say it.
 *
 * A confirmation that reads "It goes back to false" is a confirmation nobody
 * can act on, and one that quotes six hundred words of prompt at you is worse.
 */
function describe(value: unknown): string {
  if (value === null || value === undefined) return 'the provider default'
  if (typeof value === 'boolean') return value ? 'on' : 'off'
  if (Array.isArray(value)) return value.length ? value.join(', ') : 'empty'
  const text = String(value)
  if (!text.trim()) return 'empty'
  if (text.length > 60) return 'the wording it shipped with'
  return `“${text}”`
}

/**
 * Undo for a single setting, shown only once there is something to undo.
 *
 * `what` is the setting named as a sentence can name it, because it is read
 * back in the confirmation — "Revert the temperature?" — where the label above
 * the field is no longer on screen to supply the context.
 */
function Revert({
  path,
  what,
  format = describe
}: {
  path: Path
  what: string
  /** How to read the default aloud, when `describe` does not know the shape. */
  format?: (value: unknown) => string
}): React.JSX.Element | null {
  const settings = useStore((s) => s.settings)
  const saveSettings = useStore((s) => s.saveSettings)
  const askConfirm = useStore((s) => s.askConfirm)
  const showToast = useStore((s) => s.showToast)

  if (!settings) return null
  const fallback = valueAt(DEFAULT_SETTINGS, path)
  if (same(valueAt(settings, path), fallback)) return null

  const revert = async (event: React.MouseEvent): Promise<void> => {
    /*
     * Several of these sit inside the `<label>` of a switch, where a click on
     * anything at all is forwarded to the checkbox the label is for. Without
     * this, asking to revert a toggle would also flip it.
     */
    event.preventDefault()
    event.stopPropagation()

    const ok = await askConfirm({
      title: `Revert ${what}?`,
      body: `It goes back to ${format(fallback)}. Nothing else in Settings changes.`,
      confirmLabel: 'Revert'
    })
    if (!ok) return
    await saveSettings(patchFor(path, fallback))
    showToast('Reverted to the default')
  }

  return (
    <button
      className="revert"
      onClick={(event) => void revert(event)}
      title={`Changed from the default — put ${what} back`}
      type="button"
    >
      <Undo2 size={12} strokeWidth={2} />
      Revert
    </button>
  )
}

/**
 * A field's label with its undo beside it.
 *
 * The button goes to the far end of the row rather than next to the words: it
 * is the same distance from the left edge in every field that has one, so a
 * column of them is scannable, and it never pushes a label around when it
 * appears.
 */
function FieldLabel({
  path,
  what,
  children
}: {
  path: Path
  what: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <label className="field__label" htmlFor={`setting-${path.replace(/[^\w-]/g, '-')}`}>
      {children}
      <Revert path={path} what={what} />
    </label>
  )
}

/** Nine in the morning, tomorrow — which is what "until tomorrow" means. */
function tomorrowMorning(): number {
  const at = new Date()
  at.setDate(at.getDate() + 1)
  at.setHours(9, 0, 0, 0)
  return at.getTime()
}

/**
 * Which way one scope travels.
 *
 * Sync used to be two-way and say nothing about it, which is fine until two
 * machines disagree: the one edited last silently won, and there was no way to
 * say "this desktop decides" or "this laptop only follows". Last-write-wins is
 * still what happens inside a direction — this chooses whether this machine is
 * writing at all.
 */
function DirectionField({
  what,
  value,
  onChange
}: {
  what: 'conversations' | 'settings'
  value: SyncDirection
  onChange: (direction: SyncDirection) => void
}): React.JSX.Element {
  return (
    <div className="field field--indent">
      <span className="field__label">Which way {what} travel</span>
      <select
        className="select"
        value={value}
        onChange={(event) => onChange(event.target.value as SyncDirection)}
      >
        <option value="two-way">Both ways</option>
        <option value="push">Only send from this machine</option>
        <option value="pull">Only receive onto this machine</option>
      </select>
    </div>
  )
}

/* ------------------------------------------------------------------ *
 * Skills
 * ------------------------------------------------------------------ */

/** A row with the switch, the line the model reads, and whatever else it has. */
function SkillCard({
  title,
  on,
  onToggle,
  revert,
  children
}: {
  title: ReactNode
  on: boolean
  onToggle: (next: boolean) => void
  revert?: ReactNode
  children?: ReactNode
}): React.JSX.Element {
  return (
    <div className="skill" data-on={on || undefined}>
      <label className="switch skill__head">
        <input type="checkbox" checked={on} onChange={(event) => onToggle(event.target.checked)} />
        <span>{title}</span>
        {revert}
      </label>
      {children}
    </div>
  )
}

/**
 * Everything a skill is, in one place.
 *
 * The built-in chart skill and skills written here share the same list. The
 * built-in one has a renderer behind it; written ones carry instructions.
 */
function SkillsTab({
  settings,
  saveSettings
}: {
  settings: Settings
  saveSettings: (patch: SettingsPatch) => Promise<void> | void
}): React.JSX.Element {
  const [editing, setEditing] = useState<string | null>(null)

  /*
   * The list being edited, held here and only then sent to be saved.
   *
   * Saving is a round trip through the main process, and the store's copy
   * does not move until it comes back. Three debounced fields in one card
   * commit within a few hundred milliseconds of each other — faster than that
   * round trip — so each one was built on a list that predated the one
   * before it and the last write won. Typing a name, a line and the
   * instructions in one sitting kept the instructions and silently dropped
   * the other two, and the line is the field that decides whether the skill
   * is offered at all.
   *
   * A ref rather than state because it has to be true immediately, in the
   * same tick as the keystroke that changed it, rather than at the next
   * render. The counter beside it is what asks for that render.
   */
  const live = useRef<CustomSkill[] | null>(null)
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  /** Read at the moment of writing, never from the render that scheduled it. */
  const now = (): CustomSkill[] => live.current ?? settings.customSkills ?? []
  const custom = now()

  const writeCustom = (next: CustomSkill[]): void => {
    live.current = next
    redraw()
    void saveSettings({ customSkills: next })
  }
  const patch = (key: string, fields: Partial<CustomSkill>): void =>
    writeCustom(now().map((skill) => (skill.key === key ? { ...skill, ...fields } : skill)))

  return (
    <>
      <div className="section-title">
        Skills
        <Experimental />
      </div>
      <div className="field">
        <FieldLabel path="skillsOnDemand" what="how skills load">
          Load instructions
        </FieldLabel>
        <select
          id="setting-skillsOnDemand"
          className="select"
          aria-label="Load instructions"
          value={settings.skillsOnDemand ? 'on-demand' : 'every-turn'}
          onChange={(event) =>
            void saveSettings({
              skillsOnDemand: event.target.value === 'on-demand'
            })
          }
        >
          <option value="on-demand">On demand</option>
          <option value="every-turn">Every turn</option>
        </select>
      </div>
      <p className="field__hint">
        On-demand loading works with OpenRouter and Codex. Antigravity includes enabled skill
        instructions with every request.
      </p>

      <div className="section-title">Built in</div>
      <SkillCard
        title="Charts"
        on={settings.chartsEnabled}
        onToggle={(next) => void saveSettings({ chartsEnabled: next })}
        revert={<Revert path="chartsEnabled" what="charts" />}
      />

      <div className="section-title">Custom skills</div>
      {custom.map((skill) => {
        const why = whyUnusable(skill, custom)
        const open = editing === skill.key
        return (
          <SkillCard
            key={skill.key}
            title={
              <>
                {asSkillName(skill.name) || 'Unnamed skill'}
                {why && <span className="chip"> {why}</span>}
              </>
            }
            on={skill.enabled}
            onToggle={(next) => patch(skill.key, { enabled: next })}
          >
            {!open && skill.when && <p className="field__hint">{skill.when}</p>}
            <div className="row">
              <button
                className="btn btn--ghost"
                onClick={() => setEditing(open ? null : skill.key)}
                type="button"
              >
                {open ? 'Done' : 'Edit'}
              </button>
              <button
                className="btn btn--ghost"
                onClick={() => {
                  setEditing(null)
                  writeCustom(now().filter((other) => other.key !== skill.key))
                }}
                type="button"
              >
                <Trash2 {...ICON} />
                Delete
              </button>
            </div>

            {open && (
              <>
                <div className="field">
                  <span className="field__label">Name</span>
                  <DebouncedInput
                    aria-label="Name"
                    className="input mono"
                    value={skill.name}
                    placeholder="commit_message"
                    onCommit={(next: string) => patch(skill.key, { name: next })}
                  />
                </div>
                <div className="field">
                  <span className="field__label">When to use</span>
                  <DebouncedTextarea
                    aria-label="When to use"
                    className="input"
                    rows={3}
                    value={skill.when}
                    placeholder="Use this skill when…"
                    onCommit={(next: string) => patch(skill.key, { when: next })}
                  />
                </div>
                <div className="field">
                  <span className="field__label">Instructions</span>
                  <DebouncedTextarea
                    aria-label="Instructions"
                    className="input"
                    rows={10}
                    value={skill.instructions}
                    placeholder="Instructions for the model."
                    onCommit={(next: string) => patch(skill.key, { instructions: next })}
                  />
                </div>
              </>
            )}
          </SkillCard>
        )
      })}
      <div className="row">
        <button
          className="btn"
          onClick={() => {
            const key = `skill-${Date.now().toString(36)}`
            writeCustom([...now(), { key, name: '', when: '', instructions: '', enabled: true }])
            setEditing(key)
          }}
          type="button"
        >
          <Plus {...ICON} />
          Add skill
        </button>
      </div>
    </>
  )
}

export function SettingsDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const settings = useStore((s) => s.settings)
  const saveSettings = useStore((s) => s.saveSettings)
  const refreshSettings = useStore((s) => s.refreshSettings)
  const setOverlay = useStore((s) => s.setOverlay)
  const showToast = useStore((s) => s.showToast)
  const askConfirm = useStore((s) => s.askConfirm)

  /*
   * Which section is showing, kept in the store rather than here.
   *
   * A caller with somewhere in mind says so — the sync line means Sync, the
   * shortcut sheet means Shortcuts. Otherwise, reopen the last section or
   * start with General on the first visit.
   */
  const chosen = useStore((s) => s.settingsTab)
  const setTab = useStore((s) => s.setSettingsTab)
  const asked: Tab = chosen ?? 'general'
  /*
   * Never a tab that is no longer there.
   *
   * Hiding the experimental features while sitting on one of their tabs left
   * the list without it and the panel beside it empty — a settings dialog
   * showing nothing at all, which reads as broken rather than as a setting
   * having been applied.
   */
  // The Codex composer links here directly so its notice can always be hidden,
  // even when the other Experimental tabs are tucked away.
  const hidden =
    (settings?.hideExperimental ?? true) &&
    asked !== 'codex' &&
    asked !== 'antigravity' &&
    TAB_GROUPS.some((g) => g.tabs.some((t) => t.id === asked && t.experimental))
  const tab: Tab = hidden ? 'general' : asked
  const [query, setQuery] = useState('')
  const searching = Boolean(query.trim())
  const [resultCount, setResultCount] = useState(0)
  const contentRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const revealFeatures = useRef(false)

  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0
    setCapturing(null)
  }, [query, tab])
  const [apiKey, setApiKey] = useState('')
  const [dbLocation, setDbLocation] = useState('')
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [capturing, setCapturing] = useState<string | null>(null)
  const [importPath, setImportPath] = useState<string | null>(null)
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null)
  const [importResult, setImportResult] = useState<ImportResult | null>(null)
  const [importBusy, setImportBusy] = useState(false)

  const sync = useStore((s) => s.sync)
  const syncProgress = useStore((s) => s.syncProgress)
  const refreshSync = useStore((s) => s.refreshSync)
  const pauseSync = useStore((s) => s.pauseSync)
  const resumeSync = useStore((s) => s.resumeSync)
  const runSync = useStore((s) => s.runSync)
  const [syncBusy, setSyncBusy] = useState('')
  const [revealed, setRevealed] = useState<string | null>(null)
  const [keyDraft, setKeyDraft] = useState('')
  const [secretDraft, setSecretDraft] = useState('')
  const [webServerStatus, setWebServerStatus] = useState<WebServerStatus>({
    state: 'stopped',
    port: 3789,
    error: null
  })

  useEffect(() => {
    let active = true
    void window.deepPink.webServer.status().then((status) => {
      if (active) setWebServerStatus(status)
    })
    const unsubscribe = window.deepPink.webServer.onStatus((status) => setWebServerStatus(status))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useLayoutEffect(() => {
    const count = contentRef.current?.querySelectorAll('[data-settings-section]').length ?? 0
    if (count !== resultCount) setResultCount(count)
    if (revealFeatures.current && tab === 'general' && !searching) {
      revealFeatures.current = false
      const features = contentRef.current?.querySelector<HTMLElement>('#settings-general-1')
      features?.querySelector<HTMLInputElement>('input')?.focus()
      features?.scrollIntoView({ block: 'center' })
    }
  })

  // The store keeps this current for the sidebar's line; opening the panel is
  // a reason to be sure it is fresh.
  useEffect(() => {
    void refreshSync()
  }, [refreshSync])

  useEffect(() => {
    void window.deepPink.data.path().then(setDbLocation)
    void window.deepPink.app.info().then(setInfo)
  }, [])

  // While capturing a shortcut, swallow the keystroke and store it.
  useEffect(() => {
    if (!capturing) return
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()

      if (event.key === 'Escape') {
        setCapturing(null)
        return
      }
      if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) return

      const parts: string[] = []
      if (event.metaKey || event.ctrlKey) parts.push('mod')
      if (event.shiftKey) parts.push('shift')
      if (event.altKey) parts.push('alt')

      const key = event.key.toLowerCase()
      parts.push(
        {
          arrowup: 'up',
          arrowdown: 'down',
          arrowleft: 'left',
          arrowright: 'right',
          ' ': 'space'
        }[key] ?? key
      )

      void saveSettings({ keybinds: { [capturing]: parts.join('+') } })
      setCapturing(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [capturing, saveSettings])

  if (!settings)
    return (
      <Overlay title="Settings" onClose={onClose}>
        <div className="panel__body" />
      </Overlay>
    )

  const saveKey = async (): Promise<void> => {
    await window.deepPink.settings.setApiKey(apiKey)
    setApiKey('')
    await refreshSettings()
    await useStore.getState().refreshModels(true)
    showToast('API key saved')
  }

  const openModelPicker = (picker: Parameters<typeof setOverlay>[0], page: Tab): void => {
    setTab(page)
    setOverlay(picker, 'settings')
  }

  /** Patches one part of what travels, leaving the rest of the choices alone. */
  const saveScopes = async (patch: Partial<SyncScopes>): Promise<void> => {
    if (!sync) return
    useStore.setState({
      sync: await window.deepPink.sync.save({
        scopes: { ...sync.config.scopes, ...patch }
      })
    })
  }

  const saveSyncConfig = async (patch: Partial<SyncConfig>): Promise<void> => {
    if (!sync) return
    useStore.setState({ sync: await window.deepPink.sync.save(patch) })
  }

  return (
    <Overlay
      title="Settings"
      onClose={onClose}
      wide
      className="panel--settings"
      header={
        <div className="settings-header">
          <span className="settings-header__title">
            <Settings2 size={19} />
            Settings
          </span>
          <div className="settings-search">
            <Search size={16} aria-hidden="true" />
            <input
              ref={searchRef}
              autoFocus
              type="search"
              aria-label="Search settings"
              placeholder="Search settings…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                className="icon"
                type="button"
                aria-label="Clear settings search"
                onClick={() => {
                  setQuery('')
                  searchRef.current?.focus()
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>
          <button className="icon" onClick={onClose} type="button" aria-label="Close settings">
            <X {...ICON} />
          </button>
        </div>
      }
    >
      <div className="settings-split settings-workspace">
        <nav className="tabs" aria-label="Settings sections">
          {/*
           * Hidden means gone from the list, not greyed out in it. A row you
           * cannot choose is still a row you read, and the point of the
           * switch is an app with fewer rows.
           */}
          {TAB_GROUPS.map((group) => ({
            ...group,
            tabs: group.tabs.filter((t) => !t.experimental || !settings.hideExperimental)
          }))
            .filter((group) => group.tabs.length > 0)
            .map((group, index) => (
              <div className="tabs__group" key={group.title ?? `group-${index}`}>
                {group.title && <div className="tabs__label">{group.title}</div>}
                {group.tabs.map((entry) => (
                  <button
                    key={entry.id}
                    className="tab"
                    data-active={!searching && tab === entry.id}
                    onClick={() => {
                      setQuery('')
                      setTab(entry.id)
                    }}
                    title={entry.experimental ? `${entry.label} — experimental` : entry.label}
                    aria-label={entry.experimental ? `${entry.label}, experimental` : entry.label}
                    aria-current={!searching && tab === entry.id ? 'page' : undefined}
                    type="button"
                  >
                    {entry.icon}
                    <span className="tab__label">{entry.label}</span>
                    {/* A mark rather than the word: the word does not fit beside
                      the longer labels, and a row of tags down a list of
                      eleven would be a column of its own. What it says is on
                      the button's title, and in full inside the section. */}
                    {entry.experimental && (
                      <span className="tab__experimental" aria-hidden="true" />
                    )}
                  </button>
                ))}
              </div>
            ))}
        </nav>

        <div className="panel__body settings-content" ref={contentRef}>
          <div className="settings-page-heading">
            <h2>{searching ? 'Search results' : SETTINGS_PAGES[tab].label}</h2>
            {searching && (
              <p role="status" aria-live="polite">
                {`${resultCount} ${resultCount === 1 ? 'section' : 'sections'} found`}
              </p>
            )}
          </div>
          {searching && resultCount === 0 && (
            <div className="settings-empty" role="status">
              <Search size={24} />
              <strong>No settings found</strong>
              <span>Try a different word or clear your search.</span>
            </div>
          )}
          {searching &&
            settings.hideExperimental &&
            Object.entries(SETTINGS_PAGES)
              .filter(
                ([, page]) =>
                  page.experimental && matchesSettingsQuery(query, `${page.label} ${page.keywords}`)
              )
              .map(([id, page]) => (
                <section
                  className="settings-card settings-card--locked"
                  data-settings-section
                  key={id}
                >
                  <div>
                    <h3>{page.label}</h3>
                    <span>Experimental features are off.</span>
                  </div>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => {
                      revealFeatures.current = true
                      setQuery('')
                      setTab('general')
                    }}
                  >
                    Open General
                  </button>
                </section>
              ))}
          <SettingsSection
            page="general"
            activePage={tab}
            query={query}
            sectionId="settings-general-0"
            keywords="enter send keyboard paste attachment date time timestamp"
          >
            <h3 className="section-title">Messaging</h3>
            <div className="field">
              <FieldLabel path="ui.pasteAsFileThreshold" what="the paste threshold">
                Turn a long paste into an attachment
              </FieldLabel>
              <DebouncedInput
                id="setting-ui-pasteAsFileThreshold"
                className="input"
                type="number"
                min={0}
                step={500}
                value={String(settings.ui.pasteAsFileThreshold)}
                onCommit={(next) =>
                  void saveSettings({
                    ui: {
                      pasteAsFileThreshold: Math.max(Number(next) || 0, 0)
                    }
                  })
                }
              />
            </div>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.ui.sendOnEnter}
                onChange={(event) =>
                  void saveSettings({
                    ui: { sendOnEnter: event.target.checked }
                  })
                }
              />
              <span>Enter to Send</span>
              <Revert path="ui.sendOnEnter" what="Enter sending" />
            </label>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.includeDateTimeInPrompt}
                onChange={(event) =>
                  void saveSettings({
                    includeDateTimeInPrompt: event.target.checked
                  })
                }
              />
              <span>Tell the model date and time</span>
              <Revert path="includeDateTimeInPrompt" what="the date and time line" />
            </label>
          </SettingsSection>

          <SettingsSection
            page="general"
            activePage={tab}
            query={query}
            sectionId="settings-general-1"
            keywords="experimental capabilities tools beta enable lazy load loading speed performance all messages at once pagination setup wizard onboarding first launch"
          >
            <h3 className="section-title">App preferences</h3>
            <label className="switch">
              <input
                type="checkbox"
                checked={!settings.hideExperimental}
                onChange={(event) => void saveSettings({ hideExperimental: !event.target.checked })}
              />
              <span>Experimental Features</span>
              <Revert
                path="hideExperimental"
                what="experimental features"
                format={(value) => (value ? 'off' : 'on')}
              />
            </label>
            <label className="switch">
              <input
                type="checkbox"
                checked={!settings.ui.loadEverythingAtOnce}
                onChange={(event) =>
                  void saveSettings({
                    ui: { loadEverythingAtOnce: !event.target.checked }
                  })
                }
              />
              <span>Lazy Load</span>
              <Revert
                path="ui.loadEverythingAtOnce"
                what="lazy loading"
                format={(value) => (value ? 'off' : 'on')}
              />
            </label>
            <div className="field">
              <div className="row">
                <button className="btn btn--ghost" onClick={() => setOverlay('wizard')} type="button">
                  Run the setup again
                </button>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection
            page="models"
            activePage={tab}
            query={query}
            sectionId="settings-models-0"
            keywords=""
          >
            <div className="field field--model">
              <label className="field__label" htmlFor="setting-defaultModel">
                Default model
              </label>
              <div className="row">
                <button
                  id="setting-defaultModel"
                  className="btn"
                  onClick={() => openModelPicker('defaultModel', 'models')}
                  type="button"
                >
                  {modelShortName(settings.defaultModel)}
                </button>
              </div>
              <Revert path="defaultModel" what="the default model" />
            </div>
          </SettingsSection>

          <SettingsSection
            page="models"
            activePage={tab}
            query={query}
            sectionId="settings-models-1"
            keywords=""
          >
            <h3 className="section-title">Side by side</h3>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.sideBySideNewThreads}
                onChange={(event) =>
                  void saveSettings({
                    sideBySideNewThreads: event.target.checked
                  })
                }
              />
              <span>Open new threads side by side</span>
              <Revert path="sideBySideNewThreads" what="opening new threads side by side" />
            </label>
            <div className="field field--model">
              <label className="field__label" htmlFor="setting-sideBySideLeftModel">
                Left
              </label>
              <div className="row">
                <button
                  id="setting-sideBySideLeftModel"
                  aria-label="Left"
                  className="btn"
                  onClick={() => openModelPicker('compareModelLeft', 'models')}
                  type="button"
                >
                  {settings.sideBySideLeftModel
                    ? modelShortName(settings.sideBySideLeftModel)
                    : 'The model in use'}
                </button>
              </div>
              <Revert
                path="sideBySideLeftModel"
                what="the left side’s model"
                format={() => 'following the model in use'}
              />
            </div>
            <div className="field field--model">
              <label className="field__label" htmlFor="setting-sideBySideRightModel">
                Right
              </label>
              <div className="row">
                <button
                  id="setting-sideBySideRightModel"
                  aria-label="Right"
                  className="btn"
                  onClick={() => openModelPicker('compareModelRight', 'models')}
                  type="button"
                >
                  {settings.sideBySideRightModel
                    ? modelShortName(settings.sideBySideRightModel)
                    : 'Choose a model'}
                </button>
              </div>
              <Revert
                path="sideBySideRightModel"
                what="the right side’s model"
                format={() => 'being chosen each time'}
              />
            </div>
          </SettingsSection>

          <SettingsSection
            page="models"
            activePage={tab}
            query={query}
            sectionId="settings-models-2"
            keywords="title thread names naming automatically pre-generation pregen first name"
          >
            <h3 className="section-title">Thread names</h3>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.titleGenerationEnabled}
                onChange={(event) =>
                  void saveSettings({
                    titleGenerationEnabled: event.target.checked
                  })
                }
              />
              <span>Name threads automatically</span>
              <Revert path="titleGenerationEnabled" what="automatic naming" />
            </label>
            <details className="settings-advanced" open={searching || undefined}>
              <summary>Advanced naming</summary>
              <div className="field">
                <FieldLabel path="titleModel" what="the naming model">
                  Model used to generate thread names
                </FieldLabel>
                <div className="row">
                  <button
                    id="setting-titleModel"
                    className="btn"
                    onClick={() => openModelPicker('titleModel', 'models')}
                    type="button"
                  >
                    {modelShortName(settings.titleModel)}
                  </button>
                </div>
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  disabled={!settings.titleGenerationEnabled}
                  checked={settings.titlePregenEnabled}
                  onChange={(event) =>
                    void saveSettings({
                      titlePregenEnabled: event.target.checked
                    })
                  }
                />
                <span>Name it before the reply arrives</span>
                <Revert path="titlePregenEnabled" what="naming before the reply" />
              </label>
              {settings.titlePregenEnabled && (
                <div className="field">
                  <FieldLabel path="titlePregenModel" what="the model for the first name">
                    Model used for that first name
                  </FieldLabel>
                  <div className="row">
                    <button
                      id="setting-titlePregenModel"
                      className="btn"
                      onClick={() => openModelPicker('pregenTitleModel', 'models')}
                      type="button"
                    >
                      {modelShortName(settings.titlePregenModel || settings.titleModel)}
                    </button>
                  </div>
                </div>
              )}
              <div className="field">
                <FieldLabel path="titlePrompt" what="the naming prompt">
                  Naming prompt
                </FieldLabel>
                <DebouncedTextarea
                  id="setting-titlePrompt"
                  className="textarea"
                  rows={6}
                  value={settings.titlePrompt}
                  onCommit={(next) => void saveSettings({ titlePrompt: next })}
                />
              </div>
            </details>
          </SettingsSection>

          <SettingsSection
            page="appearance"
            activePage={tab}
            query={query}
            sectionId="settings-appearance-0"
            keywords=""
          >
            <h3 className="section-title">Display</h3>
            <div className="field">
              <FieldLabel path="ui.accent" what="the accent colour">
                Accent colour
              </FieldLabel>
              <div className="row">
                <input
                  id="setting-ui-accent"
                  type="color"
                  value={settings.ui.accent}
                  onChange={(event) => void saveSettings({ ui: { accent: event.target.value } })}
                  style={{
                    width: 44,
                    height: 30,
                    background: 'none',
                    border: 'none'
                  }}
                />
              </div>
            </div>
            <div className="field">
              <FieldLabel path="ui.chatWidth" what="the chat width">
                Chat width — {settings.ui.chatWidth}px
                {settings.ui.chatWidth >= 1400 ? ' (as wide as the window)' : ''}
              </FieldLabel>
              <input
                id="setting-ui-chatWidth"
                type="range"
                min={620}
                max={1400}
                step={20}
                value={settings.ui.chatWidth}
                onChange={(event) =>
                  void saveSettings({
                    ui: { chatWidth: Number(event.target.value) }
                  })
                }
              />
            </div>
            <div className="field">
              <FieldLabel path="ui.fontSize" what="the text size">
                Text size — {settings.ui.fontSize}px
              </FieldLabel>
              <input
                id="setting-ui-fontSize"
                type="range"
                min={12}
                max={19}
                step={1}
                value={settings.ui.fontSize}
                onChange={(event) =>
                  void saveSettings({
                    ui: { fontSize: Number(event.target.value) }
                  })
                }
              />
            </div>
            <div className="field">
              <FieldLabel path="ui.messageDensity" what="message spacing">
                Message spacing
              </FieldLabel>
              <select
                id="setting-ui-messageDensity"
                className="select"
                value={settings.ui.messageDensity}
                onChange={(event) =>
                  void saveSettings({
                    ui: {
                      messageDensity: event.target.value as 'comfortable' | 'compact'
                    }
                  })
                }
              >
                <option value="comfortable">Comfortable</option>
                <option value="compact">Compact</option>
              </select>
            </div>
            <div className="field">
              <FieldLabel path="ui.codeTheme" what="the code theme">
                Code theme
              </FieldLabel>
              <select
                id="setting-ui-codeTheme"
                className="select"
                value={settings.ui.codeTheme}
                onChange={(event) => void saveSettings({ ui: { codeTheme: event.target.value } })}
              >
                {[
                  'github-dark-default',
                  'github-dark-dimmed',
                  'one-dark-pro',
                  'nord',
                  'dracula',
                  'vitesse-dark',
                  'catppuccin-mocha',
                  'tokyo-night',
                  'material-theme-darker'
                ].map((theme) => (
                  <option key={theme} value={theme}>
                    {theme}
                  </option>
                ))}
              </select>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.ui.animations}
                onChange={(event) =>
                  void saveSettings({
                    ui: { animations: event.target.checked }
                  })
                }
              />
              <span>Animate</span>
              <Revert path="ui.animations" what="animation" />
            </label>
          </SettingsSection>

          <SettingsSection
            page="appearance"
            activePage={tab}
            query={query}
            sectionId="settings-appearance-1"
            keywords=""
          >
            <h3 className="section-title">
              Reply statistics
              <Revert
                path="ui.replyChips"
                what="reply statistics"
                format={() => 'the default selection'}
              />
            </h3>
            <div className="reply-options" role="group" aria-label="Reply statistics">
              {(
                [
                  ['cost', 'Cost', 'What it cost'],
                  ['took', 'Duration', 'How long it took'],
                  ['speed', 'Speed', 'How fast it wrote'],
                  ['start', 'Latency', 'How long before it started'],
                  ['sent', 'Sent tokens', 'Tokens sent'],
                  ['back', 'Reply tokens', 'Tokens in the reply'],
                  ['thinking', 'Thinking tokens', 'Tokens spent thinking'],
                  ['cached', 'Cached tokens', 'Tokens served from cache']
                ] as const
              ).map(([key, label, description]) => (
                <button
                  className="reply-option"
                  key={key}
                  type="button"
                  aria-label={description}
                  aria-pressed={settings.ui.replyChips[key]}
                  title={description}
                  onClick={() =>
                    void saveSettings({
                      ui: {
                        replyChips: { [key]: !settings.ui.replyChips[key] }
                      }
                    })
                  }
                >
                  <Check size={14} strokeWidth={2} aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
          </SettingsSection>

          {KEYBIND_GROUPS.map((group) => (
            <SettingsSection
              key={group.title}
              page="keys"
              activePage={tab}
              query={query}
              sectionId={`settings-keys-${group.title.replace(/\s+/g, '-').toLowerCase()}`}
              keywords="keyboard shortcuts"
            >
              <h3 className="section-title">{group.title}</h3>
              {group.actions
                .filter(
                  (action) =>
                    !searching ||
                    matchesSettingsQuery(
                      query,
                      `keyboard shortcuts ${group.title} ${action.label} ${formatBinding(settings.keybinds[action.id] ?? '')}`
                    )
                )
                .map((action) => (
                  <div className="keybind" key={action.id}>
                    <span className="muted">{action.label}</span>
                    <Revert
                      path={`keybinds.${action.id}`}
                      what={`the shortcut for “${action.label}”`}
                      format={(value) => formatBinding(String(value ?? ''))}
                    />
                    <button
                      className="btn"
                      aria-label={`Change shortcut for ${action.label}`}
                      data-on={capturing === action.id}
                      onClick={() => setCapturing(action.id)}
                      type="button"
                    >
                      {capturing === action.id
                        ? 'Press keys…'
                        : formatBinding(settings.keybinds[action.id] ?? '')}
                    </button>
                  </div>
                ))}
            </SettingsSection>
          ))}
          <SettingsSection
            page="keys"
            activePage={tab}
            query={query}
            sectionId="settings-keys-reset"
            keywords="keyboard shortcuts restore reset defaults"
          >
            <h3 className="section-title">Reset shortcuts</h3>
            <div className="row" style={{ marginTop: 18 }}>
              <button
                className="btn"
                onClick={async () => {
                  const ok = await askConfirm({
                    title: 'Restore every shortcut?',
                    body: 'All of them go back to what the app shipped with, including the ones you have not changed.',
                    confirmLabel: 'Restore all'
                  })
                  if (!ok) return
                  await saveSettings({ keybinds: DEFAULT_KEYBINDS })
                  showToast('Shortcuts restored')
                }}
                type="button"
              >
                Restore defaults
              </button>
            </div>
          </SettingsSection>

          <SettingsSection
            page="account"
            activePage={tab}
            query={query}
            sectionId="settings-account-0"
            keywords=""
          >
            <h3 className="section-title">OpenRouter API key</h3>
            <div className="field">
              <input
                className="input mono"
                type="password"
                aria-label="OpenRouter API key"
                placeholder={settings.hasApiKey ? '•••••••••••••••• (saved)' : 'sk-or-v1-…'}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void saveKey()
                }}
              />
              <div className="row">
                <button
                  className="btn btn--primary"
                  onClick={() => void saveKey()}
                  disabled={!apiKey.trim()}
                  type="button"
                >
                  Save key
                </button>
                {settings.hasApiKey && (
                  <button
                    className="btn btn--danger"
                    onClick={async () => {
                      await window.deepPink.settings.setApiKey('')
                      await refreshSettings()
                      showToast('API key removed')
                    }}
                    type="button"
                  >
                    Remove key
                  </button>
                )}
                <button
                  className="btn btn--ghost"
                  onClick={() =>
                    void window.deepPink.shell.openExternal('https://openrouter.ai/keys')
                  }
                  type="button"
                >
                  Get a key ↗
                </button>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection
            page="account"
            activePage={tab}
            query={query}
            sectionId="settings-account-1"
            keywords=""
          >
            <h3 className="section-title">Privacy</h3>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.sendAppAttribution}
                onChange={(event) =>
                  void saveSettings({
                    sendAppAttribution: event.target.checked
                  })
                }
              />
              <span>Identify Deep Pink to OpenRouter</span>
              <Revert path="sendAppAttribution" what="the attribution header" />
            </label>
          </SettingsSection>

          <SettingsSection
            page="data"
            activePage={tab}
            query={query}
            sectionId="settings-data-0"
            keywords=""
          >
            <h3 className="section-title">Where your data lives</h3>
            <div className="field">
              <input
                className="input mono"
                aria-label="Database location"
                readOnly
                value={dbLocation}
              />
              <div className="row">
                <button
                  className="btn"
                  onClick={() => void window.deepPink.data.reveal()}
                  type="button"
                >
                  Show in file manager
                </button>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection
            page="data"
            activePage={tab}
            query={query}
            sectionId="settings-data-1"
            keywords=""
          >
            <h3 className="section-title">Import conversations</h3>
            <div className="field">
              <div className="row">
                <button
                  className="btn"
                  disabled={importBusy}
                  onClick={async () => {
                    const path = await window.deepPink.import.choose()
                    if (!path) return
                    setImportPath(path)
                    setImportResult(null)
                    setImportPreview(null)
                    setImportBusy(true)
                    try {
                      setImportPreview(await window.deepPink.import.preview(path))
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : String(err), 'error')
                    } finally {
                      setImportBusy(false)
                    }
                  }}
                  type="button"
                >
                  Choose an export…
                </button>
              </div>
            </div>
            {importPreview && !importResult && (
              <div className="list-card">
                <div className="spread" style={{ marginBottom: 8 }}>
                  <strong className="mono">{importPreview.filename}</strong>
                  <span className="chip">
                    {importPreview.kind === 'deep-pink' ? 'Deep Pink' : 'ChatGPT'} ·{' '}
                    {importPreview.conversations.toLocaleString()}{' '}
                    {importPreview.conversations === 1 ? 'conversation' : 'conversations'}
                  </span>
                </div>
                <div className="dim" style={{ fontSize: 12, lineHeight: 1.6 }}>
                  {importPreview.messages.toLocaleString()} messages
                  {importPreview.oldest && (
                    <>
                      {' '}
                      · {new Date(importPreview.oldest).toLocaleDateString()} to{' '}
                      {new Date(importPreview.newest ?? importPreview.oldest).toLocaleDateString()}
                    </>
                  )}
                  {importPreview.imagesFound > 0 && <> · {importPreview.imagesFound} images</>}
                  {importPreview.alreadyImported > 0 && (
                    <>
                      <br />
                      {importPreview.alreadyImported} already imported — those will be left alone.
                    </>
                  )}
                  {(importPreview.skipped.hiddenOrSystem > 0 ||
                    importPreview.skipped.toolTraffic > 0) && (
                    <>
                      <br />
                      Skipping {importPreview.skipped.hiddenOrSystem} hidden or system messages and{' '}
                      {importPreview.skipped.toolTraffic} tool exchanges, which do not read as
                      conversation.
                    </>
                  )}
                  {importPreview.unavailableModels.length > 0 && (
                    <>
                      <br />
                      OpenRouter is not offering you{' '}
                      <span className="mono">{importPreview.unavailableModels.join(', ')}</span>. A
                      thread set to one of those is imported all the same and follows your default
                      model; what each reply was answered by is left as it was.
                    </>
                  )}
                  <br />
                  {importPreview.kind === 'deep-pink'
                    ? 'Costs recorded in the file are restored with it, so your statistics match the library it came from.'
                    : 'Imported chats carry no cost, so your statistics stay accurate.'}
                </div>
                <div className="row" style={{ marginTop: 10 }}>
                  <button
                    className="btn btn--primary"
                    disabled={
                      importBusy || importPreview.conversations === importPreview.alreadyImported
                    }
                    onClick={async () => {
                      if (!importPath) return
                      setImportBusy(true)
                      try {
                        const result = await window.deepPink.import.run(importPath)
                        setImportResult(result)
                        await useStore.getState().refreshThreads()
                        showToast(
                          `Imported ${result.threadsCreated.toLocaleString()} conversations`
                        )
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : String(err), 'error')
                      } finally {
                        setImportBusy(false)
                      }
                    }}
                    type="button"
                  >
                    {importBusy ? 'Importing…' : 'Import'}
                  </button>
                  <button
                    className="btn"
                    onClick={() => {
                      setImportPreview(null)
                      setImportPath(null)
                    }}
                    type="button"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {importResult && (
              <div className="list-card">
                <strong>
                  Imported {importResult.threadsCreated.toLocaleString()} conversations and{' '}
                  {importResult.messagesCreated.toLocaleString()} messages.
                </strong>
                <div className="dim" style={{ fontSize: 12, marginTop: 4, lineHeight: 1.6 }}>
                  {importResult.imagesAttached > 0 && (
                    <>{importResult.imagesAttached} images attached. </>
                  )}
                  {importResult.imagesMissing > 0 && (
                    <>
                      {importResult.imagesMissing} images were referenced but not present in the
                      archive.{' '}
                    </>
                  )}
                  {importResult.modelsCleared > 0 && (
                    <>
                      {importResult.modelsCleared}{' '}
                      {importResult.modelsCleared === 1 ? 'thread' : 'threads'} named a model you do
                      not have and will use your default until you change it.{' '}
                    </>
                  )}
                  {importResult.alreadyImported > 0 && (
                    <>{importResult.alreadyImported} were already imported and left untouched.</>
                  )}
                </div>
              </div>
            )}
          </SettingsSection>

          <SettingsSection
            page="data"
            activePage={tab}
            query={query}
            sectionId="settings-data-2"
            keywords=""
          >
            <h3 className="section-title">Danger zone</h3>
            <div className="field">
              <span className="field__hint">
                Every thread, message and usage record. Settings and keys are kept. With sync on,
                this travels to your other machines.
              </span>
              <div className="row">
                <button
                  className="btn btn--danger"
                  onClick={async () => {
                    const ok = await useStore.getState().askConfirm({
                      title: 'Delete every conversation?',
                      body: 'All threads, messages and usage statistics are removed. Settings, keys and MCP servers are kept. This cannot be undone.',
                      confirmLabel: 'Delete everything',
                      danger: true
                    })
                    if (!ok) return
                    await window.deepPink.data.wipe()
                    await useStore.getState().refreshThreads()
                    await useStore.getState().selectThread(null)
                    showToast('All conversation data deleted')
                  }}
                  type="button"
                >
                  Delete all conversations
                </button>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection
            page="about"
            activePage={tab}
            query={query}
            sectionId="settings-about-0"
            keywords="updates release upgrade automatic check download install version features whats new what's new release notes changelog"
          >
            <h3 className="section-title">Updates</h3>
            <UpdateSettings />
            <button
              id="show-release-notes"
              className="btn btn--ghost"
              type="button"
              onClick={() => setOverlay('whatsNew', 'settings')}
            >
              What’s new
            </button>
          </SettingsSection>

          <SettingsSection
            page="about"
            activePage={tab}
            query={query}
            sectionId="settings-about-1"
            keywords="Deep Pink version Electron Chromium Node license open source"
          >
            <h3 className="section-title">About</h3>
            <p className="dim" style={{ fontSize: 13, lineHeight: 1.6 }}>
              Deep Pink {info?.version ?? '…'} — MIT licensed.
              {info && (
                <>
                  <br />
                  <span className="mono">
                    Electron {info.electron} · Chromium {info.chromium} · Node {info.node} ·{' '}
                    {info.platform}-{info.arch}
                  </span>
                </>
              )}
            </p>
            <button
              className="btn btn--ghost"
              onClick={() =>
                void window.deepPink.shell.openExternal('https://github.com/gokhanmergen/deep-pink')
              }
              type="button"
            >
              Source code ↗
            </button>
          </SettingsSection>

          <SettingsSection
            page="prompts"
            activePage={tab}
            query={query}
            sectionId="settings-prompts-0"
            keywords=""
          >
            <h3 className="section-title">
              Base system prompt
              <Revert path="baseSystemPrompt" what="the system prompt" />
            </h3>
            <div className="field">
              <DebouncedTextarea
                className="textarea"
                rows={10}
                value={settings.baseSystemPrompt}
                aria-label="Base system prompt"
                onCommit={(next) => void saveSettings({ baseSystemPrompt: next })}
              />
            </div>
          </SettingsSection>

          <SettingsSection
            page="context"
            activePage={tab}
            query={query}
            sectionId="settings-context-0"
            keywords="compaction summarize summary memory context window trigger ratio keep recent messages prompt"
          >
            <h3 className="section-title">Long conversations</h3>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.compaction.enabled}
                onChange={(event) =>
                  void saveSettings({
                    compaction: { enabled: event.target.checked }
                  })
                }
              />
              <span>Compact long threads</span>
              <Revert path="compaction.enabled" what="compaction" />
            </label>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.compaction.requireConfirmation}
                onChange={(event) =>
                  void saveSettings({
                    compaction: { requireConfirmation: event.target.checked }
                  })
                }
              />
              <span>Only compact when I ask</span>
              <Revert path="compaction.requireConfirmation" what="asking first" />
            </label>
            <div className="field">
              <FieldLabel path="compaction.triggerRatio" what="the trigger point">
                Trigger at {Math.round(settings.compaction.triggerRatio * 100)}% of the context
                window
              </FieldLabel>
              <input
                id="setting-compaction-triggerRatio"
                type="range"
                min={0.3}
                max={0.95}
                step={0.05}
                value={settings.compaction.triggerRatio}
                onChange={(event) =>
                  void saveSettings({
                    compaction: { triggerRatio: Number(event.target.value) }
                  })
                }
              />
            </div>
            <div className="field">
              <FieldLabel path="compaction.keepRecentMessages" what="how many are kept">
                Recent messages kept (at least)
              </FieldLabel>
              <DebouncedInput
                id="setting-compaction-keepRecentMessages"
                className="input"
                type="number"
                min={2}
                step={1}
                value={String(settings.compaction.keepRecentMessages)}
                onCommit={(next) =>
                  void saveSettings({
                    compaction: { keepRecentMessages: Number(next) || 2 }
                  })
                }
              />
            </div>
            <details className="settings-advanced" open={searching || undefined}>
              <summary>Custom summary instructions</summary>
              <div className="field">
                <FieldLabel path="compaction.prompt" what="the summarisation prompt">
                  Summarisation prompt
                </FieldLabel>
                <DebouncedTextarea
                  id="setting-compaction-prompt"
                  className="textarea"
                  rows={10}
                  value={settings.compaction.prompt}
                  onCommit={(next) => void saveSettings({ compaction: { prompt: next } })}
                />
              </div>
            </details>
          </SettingsSection>

          <SettingsSection
            page="advanced"
            activePage={tab}
            query={query}
            sectionId="settings-advanced-0"
            keywords="temperature randomness output tokens limit reasoning thinking effort budget stream"
          >
            <h3 className="section-title">Response generation</h3>
            <div className="field">
              <FieldLabel path="temperature" what="the temperature">
                Temperature — {settings.temperature.toFixed(2)}
              </FieldLabel>
              <input
                id="setting-temperature"
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={settings.temperature}
                onChange={(event) => void saveSettings({ temperature: Number(event.target.value) })}
              />
            </div>
            <div className="field">
              <FieldLabel path="maxTokens" what="the output limit">
                Maximum output tokens
              </FieldLabel>
              <DebouncedInput
                id="setting-maxTokens"
                className="input"
                type="number"
                min={0}
                placeholder="Provider default"
                value={settings.maxTokens != null ? String(settings.maxTokens) : ''}
                onCommit={(next) => void saveSettings({ maxTokens: next ? Number(next) : null })}
              />
            </div>
            <div className="field">
              <FieldLabel path="reasoning" what="how hard models think">
                How hard to think
              </FieldLabel>
              <select
                id="setting-reasoning"
                className="input"
                value={settings.reasoning.mode}
                onChange={(event) =>
                  void saveSettings({
                    reasoning: {
                      ...settings.reasoning,
                      mode: event.target.value as ReasoningMode
                    }
                  })
                }
              >
                {(['auto', 'off', ...EFFORTS, 'budget'] as ReasoningMode[]).map((mode) => (
                  <option key={mode} value={mode}>
                    {REASONING_LABELS[mode]}
                  </option>
                ))}
              </select>
              {/*
               * One line, and the only part that is not guessable from the
               * words: that this is the expensive end of a turn. Reasoning
               * tokens are billed as output, and the gap between minimal and
               * maximum on a large model is most of the cost and most of the
               * wait.
               */}
              {settings.reasoning.mode === 'off' && (
                <p className="field__hint">
                  Request no reasoning where supported.
                </p>
              )}
            </div>
            {settings.reasoning.mode === 'budget' && (
              <div className="field">
                <span className="field__label">Tokens to think with</span>
                <DebouncedInput
                  aria-label="Tokens to think with"
                  className="input"
                  type="number"
                  min={0}
                  value={String(settings.reasoning.budgetTokens)}
                  onCommit={(next: string) =>
                    void saveSettings({
                      reasoning: {
                        ...settings.reasoning,
                        budgetTokens: Number(next) || 0
                      }
                    })
                  }
                />
                <p className="field__hint">Reasoning tokens are billed as output.</p>
              </div>
            )}
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.streamReasoning}
                onChange={(event) => void saveSettings({ streamReasoning: event.target.checked })}
              />
              <span>Show me the thinking</span>
              <Revert path="streamReasoning" what="reasoning traces" />
            </label>
          </SettingsSection>

          <SettingsSection
            page="web"
            activePage={tab}
            query={query}
            sectionId="settings-web-0"
            keywords="search engine backend provider brave duckduckgo bing searxng openrouter results fetch blocked domains"
          >
            <h3 className="section-title">
              Web access
            </h3>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.web.enabled}
                onChange={(event) => void saveSettings({ web: { enabled: event.target.checked } })}
              />
              <span>Enable web search and fetch by default</span>
              <Revert path="web.enabled" what="web access" />
            </label>
            <div className="field">
              <FieldLabel path="web.engine" what="the search backend">
                Search backend
              </FieldLabel>
              <select
                id="setting-web-engine"
                className="select"
                value={settings.web.engine}
                onChange={(event) =>
                  void saveSettings({
                    web: {
                      engine: event.target.value as typeof settings.web.engine
                    }
                  })
                }
              >
                <option value="local">Built-in</option>
                <option value="searxng">SearXNG + built-in fallback</option>
                <option value="openrouter">OpenRouter web plugin (billed per search)</option>
              </select>
            </div>
            {settings.web.engine === 'searxng' && (
              <div className="field">
                <FieldLabel path="web.searxngUrl" what="the SearXNG URL">
                  SearXNG URL
                </FieldLabel>
                <DebouncedInput
                  id="setting-web-searxngUrl"
                  className="input mono"
                  value={settings.web.searxngUrl}
                  onCommit={(next) => void saveSettings({ web: { searxngUrl: next } })}
                />
                <p className="field__hint">Enable the JSON search format on your instance.</p>
              </div>
            )}
            <div className="field">
              <FieldLabel path="web.maxResults" what="results per search">
                Results per search
              </FieldLabel>
              <DebouncedInput
                id="setting-web-maxResults"
                className="input"
                type="number"
                min={1}
                max={10}
                value={String(settings.web.maxResults)}
                onCommit={(next) => void saveSettings({ web: { maxResults: Number(next) || 1 } })}
              />
            </div>
            <div className="field">
              <FieldLabel path="web.fetchCharLimit" what="the page limit">
                Characters kept per fetched page
              </FieldLabel>
              <DebouncedInput
                id="setting-web-fetchCharLimit"
                className="input"
                type="number"
                min={1000}
                step={1000}
                value={String(settings.web.fetchCharLimit)}
                onCommit={(next) =>
                  void saveSettings({
                    web: { fetchCharLimit: Number(next) || 1000 }
                  })
                }
              />
            </div>
            <div className="field">
              <FieldLabel path="web.blockedDomains" what="the blocked domains">
                Blocked domains
              </FieldLabel>
              <DebouncedTextarea
                id="setting-web-blockedDomains"
                className="textarea mono"
                rows={3}
                placeholder={'example.com\ninternal.corp'}
                value={settings.web.blockedDomains.join('\n')}
                onCommit={(next) =>
                  void saveSettings({
                    web: {
                      blockedDomains: next
                        .split('\n')
                        .map((d) => d.trim())
                        .filter(Boolean)
                    }
                  })
                }
              />
            </div>
          </SettingsSection>

          <SettingsSection
            page="codex"
            activePage={tab}
            query={query}
            sectionId="settings-codex-0"
            keywords="openai app server local provider command line authentication sign in login experimental warning chat limitations"
          >
            <h3 className="section-title">
              Codex provider
              <Experimental />
            </h3>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.codex.enabled}
                onChange={(event) =>
                  void saveSettings({ codex: { enabled: event.target.checked } })
                }
              />
              <span>Enable the Codex provider</span>
            </label>
            {!settings.codex.enabled && (
              <p className="field__hint">
                Codex models are removed from the model picker while disabled. Existing chats keep
                their selected model but cannot generate until you enable Codex again.
              </p>
            )}
            <label className="switch">
              <input
                type="checkbox"
                checked={!settings.codex.hideChatNotice}
                onChange={(event) =>
                  void saveSettings({ codex: { hideChatNotice: !event.target.checked } })
                }
              />
              <span>Show the notice in Codex chats</span>
            </label>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.codex.nativeWebSearch}
                onChange={(event) =>
                  void saveSettings({ codex: { nativeWebSearch: event.target.checked } })
                }
              />
              <span>Use Codex’s native web search</span>
            </label>
          </SettingsSection>

          <SettingsSection
            page="antigravity"
            activePage={tab}
            query={query}
            sectionId="settings-antigravity-0"
            keywords="antigravity google gemini agy cli login sign in restricted provider native web search"
          >
            <h3 className="section-title">Antigravity provider <Experimental /></h3>
            <p className="field__hint">
              Install Antigravity CLI 1.5.8 or a later 1.5.x release and sign in with <code>agy</code> in a terminal.
              Deep Pink uses an isolated temporary profile and removes file, shell, computer-control and delegation tools.
              Web access uses either Deep Pink’s guarded search and page-reading tools or Antigravity’s native web search.
              Your personal Antigravity MCP servers, plugins and workspace instructions are not loaded.
              Temperature and output-token limits are managed by Antigravity. Token counts are shown; billing cost is unavailable.
            </p>
            <label className="switch">
              <input type="checkbox" checked={settings.antigravity.enabled}
                onChange={(event) => void saveSettings({ antigravity: { enabled: event.target.checked } })} />
              <span>Enable the Antigravity provider</span>
            </label>
            <label className="switch">
              <input type="checkbox" checked={settings.antigravity.nativeWebSearch}
                onChange={(event) => void saveSettings({ antigravity: { nativeWebSearch: event.target.checked } })} />
              <span>
                Use Antigravity’s native web search
                <span
                  className="footnote-tip"
                  tabIndex={0}
                  aria-label="Tradeoffs of Antigravity native web search"
                  onClick={(event) => event.preventDefault()}
                >
                  *
                  <span className="footnote-tip__popover" role="tooltip">
                    <strong>Same local restrictions</strong> — shell, files, URL execution, and MCP stay denied, and search runs on Google’s servers (no LAN/localhost access).
                    <span className="footnote-tip__heading">Tradeoffs vs. Deep Pink’s web bridge:</span>
                    <ul>
                      <li>Ignores Deep Pink’s blocked-domains list and per-reply call cap.</li>
                      <li>Sends queries to Google instead of Brave/DDG/Bing or SearXNG.</li>
                      <li>Cannot directly fetch pasted URLs (<code>read_url</code> stays disabled).</li>
                    </ul>
                  </span>
                </span>
              </span>
            </label>
            <p className="field__hint">
              Uses Antigravity’s built-in Google-grounded search (<code>search_web</code>) instead of Deep Pink’s MCP web bridge.
              Faster because it avoids per-call MCP safety checks and multi-page scraping.
            </p>
            <div className="field">
              <FieldLabel path="antigravity.webToolLimit" what="the Antigravity web research budget">
                Web research budget per reply
              </FieldLabel>
              <select id="setting-antigravity-webToolLimit" className="select" value={settings.antigravity.webToolLimit}
                disabled={settings.antigravity.nativeWebSearch}
                onChange={(event) => void saveSettings({ antigravity: { webToolLimit: Number(event.target.value) } })}>
                {![4, 8, 12].includes(settings.antigravity.webToolLimit) && (
                  <option value={settings.antigravity.webToolLimit}>{settings.antigravity.webToolLimit} searches or page reads</option>
                )}
                <option value={4}>4 searches or page reads — shorter research</option>
                <option value={8}>8 searches or page reads — more research</option>
                <option value={12}>12 searches or page reads — extended research</option>
              </select>
              <p className="field__hint">
                Applies when using Deep Pink’s MCP web bridge. More web calls can substantially increase response time.
                Thinking effort is controlled separately in the chat composer.
              </p>
            </div>
            <label className="switch">
              <input type="checkbox" checked={!settings.antigravity.hideChatNotice}
                onChange={(event) => void saveSettings({ antigravity: { hideChatNotice: !event.target.checked } })} />
              <span>Show the notice in Antigravity chats</span>
            </label>
          </SettingsSection>

          <SettingsSection
            page="webServer"
            activePage={tab}
            query={query}
            sectionId="settings-webServer-0"
            keywords="localhost local api prompt endpoint reply model system prompt background tray experimental integration"
          >
            <h3 className="section-title">
              Web server
              <Experimental />
            </h3>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.webServer.enabled}
                onChange={(event) =>
                  void saveSettings({ webServer: { enabled: event.target.checked } })
                }
              />
              <span>Enable the localhost web server</span>
              <Revert path="webServer.enabled" what="the web server" />
            </label>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.webServer.runInBackground}
                onChange={(event) =>
                  void saveSettings({ webServer: { runInBackground: event.target.checked } })
                }
              />
              <span>Keep running in the tray after closing the window</span>
              <Revert path="webServer.runInBackground" what="running in the tray" />
            </label>
            <div className="field">
              <FieldLabel path="webServer.port" what="the web server port">
                Port
              </FieldLabel>
              <DebouncedInput
                id="setting-webServer-port"
                className="input"
                type="number"
                min={1024}
                max={65535}
                value={String(settings.webServer.port)}
                onCommit={(next) =>
                  void saveSettings({ webServer: { port: Number(next) || 3789 } })
                }
              />
              {webServerStatus.state !== 'stopped' && (
                <p
                  className="field__hint"
                  role="status"
                  aria-live="polite"
                  data-tone={webServerStatus.state === 'error' ? 'error' : undefined}
                >
                  {webServerStatus.state === 'running'
                    ? `Listening at http://127.0.0.1:${webServerStatus.port}`
                    : webServerStatus.state === 'starting'
                      ? 'Starting the localhost listener…'
                      : `Could not listen on port ${webServerStatus.port}: ${webServerStatus.error}`}
                </p>
              )}
            </div>
            <div className="field field--model">
              <FieldLabel path="webServer.model" what="the web server model">
                Model
              </FieldLabel>
              <div className="row">
                <button
                  id="setting-webServer-model"
                  className="btn"
                  onClick={() => openModelPicker('webServerModel', 'webServer')}
                  type="button"
                >
                  {modelShortName(settings.webServer.model)}
                </button>
              </div>
              <Revert path="webServer.model" what="the web server model" />
            </div>
            <div className="field">
              <FieldLabel path="webServer.systemPrompt" what="the web server system prompt">
                System prompt
              </FieldLabel>
              <DebouncedTextarea
                id="setting-webServer-systemPrompt"
                className="textarea"
                rows={7}
                value={settings.webServer.systemPrompt}
                onCommit={(next) => void saveSettings({ webServer: { systemPrompt: next } })}
              />
              <Revert path="webServer.systemPrompt" what="the web server system prompt" />
            </div>
          </SettingsSection>

          <SettingsSection
            page="skills"
            activePage={tab}
            query={query}
            sectionId="settings-skills-0"
            keywords="skill custom instructions charts load on demand every turn"
          >
            <SkillsTab settings={settings} saveSettings={saveSettings} />
          </SettingsSection>

          <SettingsSection
            page="keyPoint"
            activePage={tab}
            query={query}
            sectionId="settings-keyPoint-0"
            keywords=""
          >
            <h3 className="section-title">
              The line worth reading first
              <Experimental />
            </h3>
            <label className="switch">
              <input
                type="checkbox"
                checked={settings.keyPointEnabled}
                onChange={(event) => void saveSettings({ keyPointEnabled: event.target.checked })}
              />
              <span>Mark the most important sentence of a reply</span>
              <Revert path="keyPointEnabled" what="marking the key sentence" />
            </label>
            {settings.keyPointEnabled && (
              <>
                <div className="field">
                  <FieldLabel path="keyPointSource" what="who picks the sentence">
                    Who picks it
                  </FieldLabel>
                  <select
                    id="setting-keyPointSource"
                    className="input"
                    value={settings.keyPointSource}
                    onChange={(event) =>
                      void saveSettings({
                        keyPointSource: event.target.value as Settings['keyPointSource']
                      })
                    }
                  >
                    <option value="jev">Jev, a decision model</option>
                    <option value="model">A model of my choosing</option>
                    <option value="self">The model that wrote the reply</option>
                  </select>
                  {/*
                   * One line, and the only thing said here that is not
                   * guessable from the three names: what each one costs. The
                   * paragraphs this replaced explained the mechanism, which
                   * the names already do — "a decision model", "a model of
                   * my choosing", "the model that wrote the reply" are the
                   * explanation, and saying it twice in prose underneath was
                   * the settings panel talking to itself.
                   */}
                  {settings.keyPointSource !== 'self' && (
                    <p className="field__hint">
                      {settings.keyPointSource === 'jev'
                        ? 'About $0.00006 a reply, to TypeSafe.'
                        : 'A second request a reply, priced by the model you pick.'}
                    </p>
                  )}
                </div>

                <div className="field">
                  <FieldLabel path="keyPointMany" what="how many sentences">
                    How many sentences
                  </FieldLabel>
                  {/*
                   * Two states rather than a number, because the number
                   * never decided anything. How many sentences get marked
                   * comes from the question — the model is asked how many
                   * separate things the reader wanted to know — so a typed
                   * ceiling either sat above that and did nothing, or sat
                   * below it and cut an answer off. Neither is a setting.
                   * What is one is whether a question with parts may have
                   * each part marked.
                   */}
                  <select
                    id="setting-keyPointMany"
                    className="input"
                    value={settings.keyPointMany ? 'many' : 'one'}
                    onChange={(event) =>
                      void saveSettings({
                        keyPointMany: event.target.value === 'many'
                      })
                    }
                  >
                    <option value="one">Only ever one</option>
                    <option value="many">One for each thing I asked</option>
                  </select>
                </div>

                {settings.keyPointSource === 'model' && (
                  <div className="field">
                    <FieldLabel path="keyPointModel" what="the model that picks">
                      Model
                    </FieldLabel>
                    <div className="row">
                      <button
                        id="setting-keyPointModel"
                        className="btn"
                        onClick={() => openModelPicker('keyPointModel', 'keyPoint')}
                        type="button"
                      >
                        {modelShortName(settings.keyPointModel)}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </SettingsSection>

          {sync && (
            <>
              <SettingsSection
                page="sync"
                activePage={tab}
                query={query}
                sectionId="settings-sync-0"
                keywords="device machine icon laptop desktop color sidebar"
              >
                <h3 className="section-title">
                  Sync
                  <Experimental />
                </h3>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={sync.config.enabled}
                    disabled={!sync.hasKey || !sync.hasSecret}
                    onChange={async (event) =>
                      useStore.setState({
                        sync: await window.deepPink.sync.save({
                          enabled: event.target.checked
                        })
                      })
                    }
                  />
                  <span>Keep this machine in step with the others</span>
                </label>
                {sync.config.enabled && sync.ready && (
                  <div className="field">
                    <span className="field__label">
                      {sync.paused ? 'Paused' : 'Automatic syncing'}
                    </span>
                    {/* State, not an explanation: when a pause lifts is a fact
                    about right now and it is said nowhere else in the panel.
                    What syncing does when it is not paused went with the rest
                    of the commentary. */}
                    {sync.paused && (
                      <span className="field__hint">
                        {sync.config.pause?.until
                          ? `Until ${new Date(sync.config.pause.until).toLocaleString([], {
                              weekday: 'short',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}. Sync now still works.`
                          : 'Until you resume. Sync now still works.'}
                      </span>
                    )}
                    <div className="row row--wrap">
                      {sync.paused ? (
                        <button
                          className="btn btn--primary"
                          onClick={() => void resumeSync()}
                          type="button"
                        >
                          <Play {...ICON} />
                          Resume
                        </button>
                      ) : (
                        <>
                          <button
                            className="btn"
                            onClick={() => void pauseSync(Date.now() + 60 * 60 * 1000)}
                            type="button"
                          >
                            <Pause {...ICON} />
                            Pause for an hour
                          </button>
                          <button
                            className="btn"
                            onClick={() => void pauseSync(tomorrowMorning())}
                            type="button"
                          >
                            Until tomorrow
                          </button>
                          <button
                            className="btn"
                            onClick={() => void pauseSync(null)}
                            type="button"
                          >
                            Until I resume
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </SettingsSection>

              <SettingsSection
                page="sync"
                activePage={tab}
                query={query}
                sectionId="settings-sync-1"
                keywords=""
              >
                <h3 className="section-title">Encryption key</h3>
                {sync.hasKey ? (
                  <div className="field">
                    <div className="row">
                      <span className="chip mono">{sync.keyFingerprint}</span>
                    </div>
                    {revealed ? (
                      <>
                        <input
                          className="input mono"
                          readOnly
                          value={revealed}
                          onFocus={(e) => e.target.select()}
                        />
                        <div className="row">
                          <button
                            className="btn"
                            onClick={() => {
                              void navigator.clipboard.writeText(revealed)
                              showToast('Key copied — keep it somewhere safe')
                            }}
                            type="button"
                          >
                            Copy
                          </button>
                          <button className="btn" onClick={() => setRevealed(null)} type="button">
                            Hide
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="row">
                        <button
                          className="btn"
                          onClick={async () => setRevealed(await window.deepPink.sync.revealKey())}
                          type="button"
                        >
                          Show the key
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="field">
                    <div className="row">
                      <button
                        aria-label="Or paste the key from another machine"
                        className="btn btn--primary"
                        onClick={async () => {
                          try {
                            setRevealed(await window.deepPink.sync.createKey())
                            useStore.setState({
                              sync: await window.deepPink.sync.state()
                            })
                            showToast('Key generated — copy it to your other machines')
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : String(err), 'error')
                          }
                        }}
                        type="button"
                      >
                        Generate a key
                      </button>
                    </div>
                    <span className="field__label" style={{ marginTop: 10 }}>
                      Or paste the key from another machine
                    </span>
                    <div className="row">
                      <input
                        className="input mono"
                        placeholder="DPSK1-..."
                        value={keyDraft}
                        onChange={(event) => setKeyDraft(event.target.value)}
                      />
                      <button
                        className="btn"
                        disabled={!keyDraft.trim()}
                        onClick={async () => {
                          try {
                            useStore.setState({
                              sync: await window.deepPink.sync.importKey(keyDraft)
                            })
                            setKeyDraft('')
                            showToast('Key imported')
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : String(err), 'error')
                          }
                        }}
                        type="button"
                      >
                        Import
                      </button>
                    </div>
                  </div>
                )}
              </SettingsSection>

              <SettingsSection
                page="sync"
                activePage={tab}
                query={query}
                sectionId="settings-sync-2"
                keywords=""
              >
                <h3 className="section-title">Cloud storage</h3>
                <div className="field">
                  <span className="field__label">Endpoint</span>
                  <DebouncedInput
                    aria-label="Endpoint"
                    className="input mono"
                    placeholder="https://<account>.r2.cloudflarestorage.com — leave empty for AWS"
                    value={sync.config.endpoint}
                    onCommit={async (next) =>
                      useStore.setState({
                        sync: await window.deepPink.sync.save({
                          endpoint: next
                        })
                      })
                    }
                  />
                </div>
                <div className="row">
                  <div className="field" style={{ flex: 1 }}>
                    <span className="field__label">Bucket</span>
                    <DebouncedInput
                      aria-label="Bucket"
                      className="input mono"
                      value={sync.config.bucket}
                      onCommit={async (next) =>
                        useStore.setState({
                          sync: await window.deepPink.sync.save({
                            bucket: next
                          })
                        })
                      }
                    />
                  </div>
                  <div className="field" style={{ width: 130 }}>
                    <span className="field__label">Region</span>
                    <DebouncedInput
                      aria-label="Region"
                      className="input mono"
                      value={sync.config.region}
                      onCommit={async (next) =>
                        useStore.setState({
                          sync: await window.deepPink.sync.save({
                            region: next
                          })
                        })
                      }
                    />
                  </div>
                </div>
                <div className="field">
                  <span className="field__label">Access key ID</span>
                  <DebouncedInput
                    aria-label="Access key ID"
                    className="input mono"
                    value={sync.config.accessKeyId}
                    onCommit={async (next) =>
                      useStore.setState({
                        sync: await window.deepPink.sync.save({
                          accessKeyId: next
                        })
                      })
                    }
                  />
                </div>
                <div className="field">
                  <span className="field__label">Secret access key</span>
                  <div className="row">
                    <input
                      aria-label="Secret access key"
                      className="input mono"
                      type="password"
                      placeholder={sync.hasSecret ? '•••••••• stored' : 'not set'}
                      value={secretDraft}
                      onChange={(event) => setSecretDraft(event.target.value)}
                    />
                    <button
                      className="btn"
                      disabled={!secretDraft.trim()}
                      onClick={async () => {
                        useStore.setState({
                          sync: await window.deepPink.sync.setSecret(secretDraft)
                        })
                        setSecretDraft('')
                        showToast('Secret stored')
                      }}
                      type="button"
                    >
                      Save
                    </button>
                  </div>
                </div>
                <div className="field">
                  <span className="field__label">Prefix</span>
                  <DebouncedInput
                    aria-label="Prefix"
                    className="input mono"
                    value={sync.config.prefix}
                    onCommit={async (next) =>
                      useStore.setState({
                        sync: await window.deepPink.sync.save({ prefix: next })
                      })
                    }
                  />
                </div>
                <div className="row">
                  <button
                    className="btn"
                    disabled={syncBusy === 'test'}
                    onClick={async () => {
                      setSyncBusy('test')
                      try {
                        await window.deepPink.sync.test()
                        showToast('The bucket answered — settings look right')
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : String(err), 'error')
                      } finally {
                        setSyncBusy('')
                      }
                    }}
                    type="button"
                  >
                    {syncBusy === 'test' ? 'Checking…' : 'Test the connection'}
                  </button>
                </div>
              </SettingsSection>

              <SettingsSection
                page="sync"
                activePage={tab}
                query={query}
                sectionId="settings-sync-3"
                keywords="device machine icon laptop desktop color sidebar"
              >
                <h3 className="section-title">What to sync</h3>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={sync.config.scopes.conversations}
                    onChange={(event) => void saveScopes({ conversations: event.target.checked })}
                  />
                  <span>Conversations</span>
                </label>
                {sync.config.scopes.conversations && (
                  <DirectionField
                    what="conversations"
                    value={sync.config.scopes.conversationsDirection}
                    onChange={(direction) => void saveScopes({ conversationsDirection: direction })}
                  />
                )}
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={sync.config.scopes.settings}
                    onChange={(event) => void saveScopes({ settings: event.target.checked })}
                  />
                  {/*
                   * The one sentence of explanation left in here on purpose.
                   *
                   * All the commentary under these settings went, because it
                   * belonged on a wiki page rather than on the screen. This is
                   * not commentary: it is a promise about where a secret goes,
                   * made at the moment of switching on the thing that would send
                   * it. Somebody weighing whether to sync their settings to a
                   * bucket is owed it here, not in a document.
                   */}
                  <span>Settings and MCP servers — never the OpenRouter key</span>
                </label>
                {sync.config.scopes.settings && (
                  <DirectionField
                    what="settings"
                    value={sync.config.scopes.settingsDirection}
                    onChange={(direction) => void saveScopes({ settingsDirection: direction })}
                  />
                )}
                {sync.config.enabled && (
                  <>
                    <div className="field" style={{ marginTop: 14 }}>
                      <span className="field__label">This machine is called</span>
                      <DebouncedInput
                        aria-label="This machine is called"
                        className="input"
                        value={sync.config.deviceName}
                        onCommit={(next) => void saveSyncConfig({ deviceName: next })}
                      />
                    </div>
                    <div className="field" style={{ marginTop: 12 }}>
                      <span className="field__label">Device icon</span>
                      <div className="segmented" role="group" aria-label="Device icon">
                        <button
                          className="segmented__option"
                          type="button"
                          data-active={sync.config.deviceIcon === 'desktop'}
                          aria-pressed={sync.config.deviceIcon === 'desktop'}
                          onClick={() => void saveSyncConfig({ deviceIcon: 'desktop' })}
                        >
                          <Monitor size={14} aria-hidden="true" /> Desktop
                        </button>
                        <button
                          className="segmented__option"
                          type="button"
                          data-active={sync.config.deviceIcon === 'laptop'}
                          aria-pressed={sync.config.deviceIcon === 'laptop'}
                          onClick={() => void saveSyncConfig({ deviceIcon: 'laptop' })}
                        >
                          <Laptop size={14} aria-hidden="true" /> Laptop
                        </button>
                      </div>
                    </div>
                    <div className="field" style={{ marginTop: 12 }}>
                      <span className="field__label">Icon color</span>
                      <DebouncedInput
                        aria-label="Icon color"
                        type="color"
                        value={sync.config.deviceColor}
                        onCommit={(next) =>
                          void saveSyncConfig({ deviceColor: next as SyncConfig['deviceColor'] })
                        }
                        style={{
                          width: 44,
                          height: 30,
                          background: 'none',
                          border: 'none'
                        }}
                      />
                    </div>
                    <label className="switch" style={{ marginTop: 12 }}>
                      <input
                        type="checkbox"
                        checked={sync.config.showDeviceInSidebar}
                        onChange={(event) =>
                          void saveSyncConfig({ showDeviceInSidebar: event.target.checked })
                        }
                      />
                      <span>Show device in sidebar</span>
                    </label>
                  </>
                )}
              </SettingsSection>

              <SettingsSection
                page="sync"
                activePage={tab}
                query={query}
                sectionId="settings-sync-4"
                keywords=""
              >
                <h3 className="section-title">Status</h3>
                <div className="list-card">
                  <div className="spread">
                    <strong>
                      {sync.running
                        ? 'Syncing…'
                        : sync.paused
                          ? sync.lastSyncedAt
                            ? `Paused — last synced ${formatRelative(sync.lastSyncedAt)}`
                            : 'Paused'
                          : sync.lastSyncedAt
                            ? `Last synced ${formatRelative(sync.lastSyncedAt)}`
                            : 'Not synced yet'}
                    </strong>
                    <button
                      className="btn"
                      disabled={
                        !sync.ready || !sync.config.enabled || sync.running || syncBusy === 'run'
                      }
                      title={sync.paused ? 'Paused, but this runs one sync now' : 'Sync now'}
                      onClick={async () => {
                        setSyncBusy('run')
                        try {
                          // Through the store, so this panel and the sidebar's
                          // line are reporting the same run.
                          await runSync()
                          await refreshSettings()
                        } finally {
                          setSyncBusy('')
                        }
                      }}
                      type="button"
                    >
                      {syncBusy === 'run' ? 'Syncing…' : 'Sync now'}
                    </button>
                  </div>
                  {sync.running && (
                    <>
                      <div className="syncphase">
                        <span>{syncProgress?.detail ?? 'starting…'}</span>
                        {syncProgress && syncProgress.total > 1 && (
                          <span className="syncphase__count">
                            {syncProgress.done} of {syncProgress.total}
                          </span>
                        )}
                      </div>
                      <div className="syncbar">
                        <span
                          className="syncbar__fill"
                          data-indeterminate={!syncProgress || syncProgress.total < 1}
                          style={
                            syncProgress && syncProgress.total > 0
                              ? {
                                  width: `${Math.min((syncProgress.done / syncProgress.total) * 100, 100)}%`
                                }
                              : undefined
                          }
                        />
                      </div>
                    </>
                  )}

                  <div className="dim" style={{ fontSize: 12, marginTop: 6, lineHeight: 1.6 }}>
                    {!sync.hasKey && (
                      <>
                        No key yet — generate or import one above.
                        <br />
                      </>
                    )}
                    {sync.hasKey && !sync.hasSecret && (
                      <>
                        No bucket credentials yet.
                        <br />
                      </>
                    )}
                    {sync.lastResult && (
                      <>
                        {sync.lastResult.devices} machine
                        {sync.lastResult.devices === 1 ? '' : 's'} on this bucket · sent{' '}
                        {sync.lastResult.pushed}, received {sync.lastResult.pulled}
                        {sync.lastResult.deleted > 0 && <>, removed {sync.lastResult.deleted}</>}
                        <br />
                      </>
                    )}
                    {sync.lastError && (
                      <span style={{ color: 'var(--red)' }}>{sync.lastError}</span>
                    )}
                  </div>
                </div>
              </SettingsSection>

              <SettingsSection
                page="sync"
                activePage={tab}
                query={query}
                sectionId="settings-sync-5"
                keywords=""
              >
                <h3 className="section-title">Disconnect</h3>
                <div className="field">
                  <div className="row">
                    <button
                      className="btn btn--danger"
                      onClick={async () => {
                        const ok = await useStore.getState().askConfirm({
                          title: 'Disconnect this machine from sync?',
                          body: 'The key and the bucket credentials are erased from this machine. Make sure the key is written down somewhere first, or what is in the bucket becomes unreadable.',
                          confirmLabel: 'Disconnect',
                          danger: true
                        })
                        if (!ok) return
                        useStore.setState({
                          sync: await window.deepPink.sync.disconnect()
                        })
                        setRevealed(null)
                        showToast('Disconnected')
                      }}
                      type="button"
                    >
                      Disconnect
                    </button>
                  </div>
                </div>
              </SettingsSection>
            </>
          )}
        </div>
      </div>
    </Overlay>
  )
}
