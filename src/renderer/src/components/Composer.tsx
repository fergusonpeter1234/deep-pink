import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  MAX_COUNT,
  attachableFilesFrom,
  stageFiles,
  stageText,
  type StagedFile
} from './attachFiles'
import { formatBytes } from '../format'
import type { AttachedRepo, PendingAttachment, ThreadConfig } from '@shared/types'
import { providerForModel } from '@shared/modelProviders'
import { useStore } from '../store'
import {
  ArrowUp,
  FolderCode,
  Globe,
  BarChart3,
  Image as ImageIcon,
  Brain,
  Paperclip,
  SlidersHorizontal,
  Square,
  X
} from 'lucide-react'
import { ICON } from '../icons'
import { ModelIcon } from './ModelIcon'
import { ContextMenu, type ContextMenuItem } from './ContextMenu'
import { formatBinding, matchesBinding } from '../keybinds'
import {
  EFFORTS,
  REASONING_LABELS,
  resolveReasoning,
  shortReasoningLabel,
  type ReasoningMode
} from '@shared/reasoning'

export const COMPOSER_ID = 'composer-input'
const EMPTY_FILES: StagedFile[] = []

/**
 * Where what is typed goes, when it is not the open thread.
 *
 * Side by side there is no open thread, and there are up to three composers:
 * one for the question both sides are asked, and then one per side. Each is
 * this same composer pointed somewhere else — the same box, attachments and
 * settings bar — rather than a second, smaller one that would drift from it.
 */
export interface ComposerTarget {
  /**
   * The thread whose settings the bar shows and changes. Null before one
   * exists, when `pendingConfig` holds them instead.
   */
  threadId: string | null
  /**
   * The settings a conversation will start with, while there is no thread to
   * keep them — web access, thinking, a repository. Without it, the controls
   * for them wait until there is a thread.
   */
  pendingConfig?: {
    config: Partial<ThreadConfig>
    update: (patch: Partial<ThreadConfig>) => void
  }
  /** Where the unsent text is kept among the drafts. */
  draftKey: string
  generating: boolean
  /**
   * Whether it was taken. False leaves what was typed where it is — the
   * question both sides share is often written before the second model has
   * been chosen, and refusing it should not also throw it away.
   */
  send: (content: string, attachments: PendingAttachment[]) => boolean
  abort: () => void
  /** The model button, or none where the model is chosen somewhere else. */
  chooseModel: (() => void) | null
  placeholder: string
  /** Whether it takes focus when it appears, which only one of several can. */
  autoFocus: boolean
}

interface ComposerProps {
  compact?: boolean
  onInteract?: () => void
  /** Somewhere other than the open thread. See `ComposerTarget`. */
  target?: ComposerTarget
}

export function Composer({ compact = false, onInteract, target }: ComposerProps): React.JSX.Element {
  const [dragging, setDragging] = useState(false)
  const [attachMenu, setAttachMenu] = useState<{ x: number; y: number } | null>(null)
  const [extraMenu, setExtraMenu] = useState<{ x: number; y: number } | null>(null)
  const [thinkMenu, setThinkMenu] = useState<{ x: number; y: number } | null>(null)
  const [repos, setRepos] = useState<AttachedRepo[]>([])
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const settings = useStore((s) => s.settings)
  const showToast = useStore((s) => s.showToast)
  const openGenerating = useStore((s) => s.generating)
  const compacting = useStore((s) => s.compacting)
  const send = useStore((s) => s.send)
  const abort = useStore((s) => s.abort)
  const openThreadId = useStore((s) => s.activeThreadId)
  /*
   * The thread this composer writes into, and where its unsent text is kept.
   *
   * Named `activeThreadId` still because everything below was written against
   * the open thread, and for the ordinary composer it still is that.
   */
  const activeThreadId = target ? target.threadId : openThreadId
  const draftKey = target ? target.draftKey : openThreadId
  const images = useStore((s) => (draftKey ? s.draftAttachments[draftKey] : undefined)) ?? EMPTY_FILES
  const updateAttachments = useStore((s) => s.setDraftAttachments)
  const setImages = useCallback((update: StagedFile[] | ((current: StagedFile[]) => StagedFile[])) => {
    if (draftKey) updateAttachments(draftKey, typeof update === 'function' ? update : () => update)
  }, [draftKey, updateAttachments])
  const generating = target ? target.generating : openGenerating || compacting
  const value = useStore((s) => (draftKey ? (s.drafts[draftKey] ?? '') : ''))
  const setDraft = useStore((s) => s.setDraft)
  const updateThread = useStore((s) => s.updateThread)
  const threads = useStore((s) => s.threads)
  const compareHasCodexModel = useStore(
    (s) => s.compare?.some((pane) => providerForModel(pane.model) === 'codex') ?? false
  )
  const compareHasAntigravityModel = useStore(
    (s) => s.compare?.some((pane) => providerForModel(pane.model) === 'antigravity') ?? false
  )
  const setOverlay = useStore((s) => s.setOverlay)
  const openSettings = useStore((s) => s.openSettings)

  const models = useStore((s) => s.models)

  const thread = threads.find((t) => t.id === activeThreadId) ?? null

  /*
   * Where this conversation's settings are read from and written to: the
   * thread, or — before there is one — what the target is holding for it.
   */
  const pending = target && !target.threadId ? (target.pendingConfig ?? null) : null
  const config: Partial<ThreadConfig> | undefined = pending ? pending.config : thread?.config
  const configurable = Boolean(pending || activeThreadId)
  const writeConfig = (patch: Partial<ThreadConfig>): void => {
    if (pending) pending.update(patch)
    else if (activeThreadId) void updateThread(activeThreadId, { config: patch })
  }

  const reasoning = resolveReasoning(config?.reasoning, settings?.reasoning)

  // Web access works by giving the model tools. A model that cannot call tools
  // will simply ignore them, which looks exactly like search being broken.
  // No single model before a comparison has begun — each side has its own, and
  // a warning about the default would be about neither of them.
  const activeModel =
    target && !target.threadId ? null : (thread?.config.model ?? settings?.defaultModel)
  const isCodexModel = providerForModel(activeModel) === 'codex' ||
    Boolean(target && !target.threadId && compareHasCodexModel)
  const isAntigravityModel = providerForModel(activeModel) === 'antigravity' ||
    Boolean(target && !target.threadId && compareHasAntigravityModel)
  const isLocalModel = isCodexModel || isAntigravityModel
  const hideExperimental = settings?.hideExperimental ?? true
  const webOn = config?.webAccessEnabled ?? settings?.web.enabled ?? false
  const chartsOn = !hideExperimental && (config?.chartsEnabled ?? settings?.chartsEnabled ?? false)
  const modelInfo = models.find((m) => m.id === activeModel)
  const toolsUnsupported = webOn && modelInfo != null && !modelInfo.supportsTools
  const imagesUnsupported =
    images.some((i) => i.kind === 'image') &&
    modelInfo != null &&
    !modelInfo.inputModalities.includes('image')

  const publishHeight = (): void => {
    const el = rootRef.current
    if (!el) return
    const height = `${Math.round(el.getBoundingClientRect().height)}px`
    const style = document.documentElement.style
    if (style.getPropertyValue('--composer-height') !== height) {
      style.setProperty('--composer-height', height)
    }
  }

  // Publish the composer's height so overlays — toasts, for one — can stay clear
  // of it. Every render, because that is what attaching a file or showing a
  // warning is; a ResizeObserver alone missed those and left the value stale.
  useLayoutEffect(publishHeight)

  // And once more for changes no render causes, such as the window resizing.
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const observer = new ResizeObserver(publishHeight)
    observer.observe(el)
    return () => {
      observer.disconnect()
      document.documentElement.style.removeProperty('--composer-height')
    }
  }, [])

  // Grow with the content, up to the CSS max-height.
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${compact ? Math.min(el.scrollHeight, 27) : el.scrollHeight}px`
  }, [value, compact])

  // Opening a thread means you are about to type in it. Don't steal focus from
  // someone who is already typing somewhere else, though — a search box, a
  // settings field, or a message they are editing. At layout time, for the same
  // reason as the dialog: animation frames stall in a background window.
  useLayoutEffect(() => {
    if (target ? !target.autoFocus : !activeThreadId) return
    const active = document.activeElement
    const busyElsewhere =
      active instanceof HTMLElement &&
      active !== textareaRef.current &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
    if (busyElsewhere) return

    textareaRef.current?.focus()
    onInteract?.()
  }, [draftKey, onInteract])

  const add = useCallback(async (files: File[]): Promise<void> => {
    if (!files.length) return
    const { staged, rejected } = await stageFiles(files, images.length)
    if (staged.length) setImages((current) => [...current, ...staged])
    if (rejected.length) showToast(rejected[0], 'error')
  }, [images.length, showToast, setImages])

  // Images can be pasted while the transcript or another non-editable part of
  // the window has focus. Treat that like pasting into the composer, then leave
  // ordinary text pastes to the control the user is already typing in.
  //
  // Only for the open thread's composer. Side by side there are two, and a
  // picture pasted onto neither of them belongs to no side in particular.
  const targeted = Boolean(target)
  useEffect(() => {
    if (targeted) return
    const onPaste = (event: ClipboardEvent): void => {
      if (event.defaultPrevented) return
      const files = attachableFilesFrom(event.clipboardData)
      if (!files.length || event.target === textareaRef.current) return

      const store = useStore.getState()
      if (
        !store.activeThreadId ||
        store.overlay !== null ||
        store.dialog !== null ||
        store.pendingApproval !== null ||
        store.imageViewer !== null ||
        store.editingMessageId !== null ||
        store.renaming !== null
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      onInteract?.()
      textareaRef.current?.focus({ preventScroll: true })
      void add(files)
    }

    window.addEventListener('paste', onPaste, true)
    return () => window.removeEventListener('paste', onPaste, true)
  }, [add, onInteract, targeted])

  // Attached directories live on the thread, not the message, so they persist
  // across turns and follow you when you come back to the conversation.
  const repoPaths = config?.repoPaths ?? []

  useEffect(() => {
    if (!repoPaths.length || isAntigravityModel) {
      setRepos([])
      return
    }
    let cancelled = false
    void window.deepPink.repo.status(repoPaths).then((list) => {
      if (!cancelled) setRepos(list)
    })
    return () => {
      cancelled = true
    }
  }, [repoPaths.join('|'), isAntigravityModel])

  const attachRepo = async (): Promise<void> => {
    const path = await window.deepPink.repo.choose()
    if (!path || !configurable) return
    if (repoPaths.includes(path)) {
      showToast('That directory is already attached')
      return
    }
    writeConfig({ repoPaths: [...repoPaths, path] })
  }

  const detachRepo = (path: string): void => {
    writeConfig({ repoPaths: repoPaths.filter((p) => p !== path) })
  }

  /* Repository access and charts stay behind the experimental features switch. */

  const attachOptions = (): ContextMenuItem[] => [
    {
      id: 'files',
      label: 'Images or text files…',
      icon: <ImageIcon {...ICON} />,
      onSelect: () => fileInputRef.current?.click()
    },
    ...(hideExperimental || isAntigravityModel ? [] : [{
      id: 'repo',
      label: 'Code repository…',
      icon: <FolderCode {...ICON} />,
      /*
       * Two words doing different jobs. "read-only" is the promise — this
       * cannot write to your code — and "experimental" is the caveat, that
       * the feature is newer than the app around it and still moving.
       *
       * Said here rather than marked with the dot the sidebar uses, because
       * a dot needs somewhere to explain itself and this has no panel of its
       * own: a repository is attached from this menu and lives on the thread.
       * The moment of choosing is the only moment there is.
       */
      hint: 'read-only · experimental',
      onSelect: () => void attachRepo()
    }])
  ]

  // Reading a codebase means reading text the model treats as instructions. If
  // the same thread can also reach the network, anything hidden in that text has
  // a way out. Worth saying plainly rather than quietly forbidding.
  const repoAndWeb = !isAntigravityModel && repos.length > 0 && webOn

  const pasteThreshold = settings?.ui.pasteAsFileThreshold ?? 2000

  /**
   * A long paste becomes an attachment rather than burying the composer. The
   * model still receives it as text — this only keeps it readable and removable.
   */
  const capturePastedText = (text: string): boolean => {
    if (!pasteThreshold || text.length < pasteThreshold) return false
    if (images.length >= MAX_COUNT) return false

    const index = images.filter((i) => i.kind === 'text').length + 1
    setImages((current) => [...current, stageText(text, `pasted-text-${index}.txt`)])
    // No toast: the chip appears in the composer with the filename, line count
    // and token estimate, which says more and says it where you are looking.
    return true
  }

  const submit = (): void => {
    const content = value.trim()
    // An image on its own is a perfectly good message.
    if ((!content && !images.length) || generating) return
    const attachments = images.map(({ mime, filename, data, width, height }) => ({
      mime,
      filename,
      data,
      width,
      height
    }))
    if (target) {
      if (!target.send(content, attachments)) return
    } else {
      void send(content, attachments)
    }
    if (draftKey) setDraft(draftKey, '')
    setImages([])
  }

  const keybinds = settings?.keybinds ?? {}
  const sendBinding = keybinds['message.send'] ?? 'enter'

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    const native = event.nativeEvent

    if (matchesBinding(native, keybinds['message.newline'] ?? 'shift+enter')) return

    if (matchesBinding(native, sendBinding)) {
      // With send-on-Enter off, a bare Enter should still insert a newline.
      if (sendBinding === 'enter' && !settings?.ui.sendOnEnter) return
      event.preventDefault()
      submit()
      return
    }

    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      submit()
    }
  }

  const toggleWeb = (): void => {
    writeConfig({ webAccessEnabled: !webOn })
  }

  const toggleCharts = (): void => {
    writeConfig({ chartsEnabled: !chartsOn })
  }

  /**
   * What this thread lets a reply be, and what it lets the model go and do.
   *
   * These were buttons in the row, each carrying its own word for on or
   * off, and between them they took more of the composer than the thing you
   * type into. They are also the settings you change least: once a thread is
   * set up the way you want it, you do not touch them again. So they are a
   * menu, and the button that opens it says how many are on — which is the
   * only part you need at a glance.
   */
  const extraOptions = (): ContextMenuItem[] => [
    {
      id: 'web',
      label: 'Web access',
      icon: <Globe {...ICON} />,
      hint: formatBinding(keybinds['web.toggle'] ?? 'mod+shift+w'),
      on: webOn,
      onSelect: toggleWeb
    },
    ...(!hideExperimental ? [{
      id: 'charts',
      label: 'Charts',
      icon: <BarChart3 {...ICON} />,
      hint: formatBinding(keybinds['charts.toggle'] ?? 'mod+shift+b'),
      on: chartsOn,
      onSelect: toggleCharts
    }] : [])
  ]

  const extrasOn = [webOn, chartsOn].filter(Boolean).length

  /*
   * How hard to think, for this conversation.
   *
   * Beside the model rather than inside the extras menu, because it belongs
   * to the model: it is the one setting that changes what a turn costs and
   * how long it takes, and a thread for reading a stack trace wants a
   * different answer from one for rewriting a paragraph. Shown only where it
   * means something — a model that does not reason has nothing to be asked.
   */
  const reasoningOptions = (): ContextMenuItem[] =>
    (['auto', 'off', ...EFFORTS, 'budget'] as ReasoningMode[]).map((mode) => ({
      id: mode,
      label:
        mode === 'budget'
          ? `${REASONING_LABELS[mode]} (${reasoning.budgetTokens.toLocaleString()})`
          : mode === 'off' && isLocalModel ? 'Minimum' : REASONING_LABELS[mode],
      on: reasoning.mode === mode,
      hint: mode === 'auto'
        ? 'the model decides'
        : mode === 'off' && isLocalModel
          ? 'Uses the lowest reasoning effort supported by the local provider'
          : undefined,
      onSelect: () => {
        writeConfig({ reasoning: { ...reasoning, mode } })
      }
    }))

  // Unknown models are offered it: most can reason, and the catalogue is
  // often not in yet on a first launch. See `reasoningFor` in the engine.
  const canReason = modelInfo == null || modelInfo.supportsReasoning

  return (
    <div
      className="composer"
      data-compact={compact}
      ref={rootRef}
      onPointerDown={onInteract}
      onFocusCapture={onInteract}
    >
      <div className="composer__inner">
        {isCodexModel && !settings?.codex.hideChatNotice && (
          <button
            aria-label="Open Codex settings to hide this notice"
            className="composer__notice composer__notice--action"
            onClick={() => openSettings('codex')}
            type="button"
          >
            Codex supports web search, attached repositories, MCP tools, charts, and skills through
            Deep Pink. Shell and computer control are disabled. Image generation and OpenRouter
            routing are unavailable; temperature and output token limits are not supported by Codex.
            “None” uses the model’s lowest reasoning effort. Click to open Codex settings.
          </button>
        )}
        {isAntigravityModel && !settings?.antigravity.hideChatNotice && (
          <button className="composer__notice composer__notice--action" type="button"
            aria-label="Open Antigravity settings to hide this notice" onClick={() => openSettings('antigravity')}>
            Antigravity uses the local CLI with your Google sign-in and an isolated temporary profile.
            Shell, local file tools, computer control, delegation, personal MCP servers and plugins are unavailable.
            {settings?.antigravity.nativeWebSearch
              ? ' Web access uses Antigravity’s native web search.'
              : ' Web access exposes only Deep Pink’s search and page-reading tools.'}
            {' '}Temperature and output-token limits are managed by Antigravity; billing cost is unavailable.
            Click to open Antigravity settings.
          </button>
        )}
        {toolsUnsupported && (
          <div className="composer__notice">
            <strong>{modelInfo?.name ?? activeModel}</strong> cannot call tools, so web search and
            MCP will be ignored on this thread. Pick a tool-capable model with{' '}
            <span className="kbd">{formatBinding(keybinds['model.picker'] ?? 'mod+m')}</span>.
          </div>
        )}
        {repoAndWeb && (
          <div className="composer__notice">
            This thread can read <strong>{repos.map((r) => r.name).join(', ')}</strong> and reach the
            web. A repository can contain text that reads as instructions, and web access is a way
            for anything it says to leave. Consider turning one off.
          </div>
        )}
        {imagesUnsupported && (
          <div className="composer__notice">
            <strong>{modelInfo?.name ?? activeModel}</strong> does not accept images. Attach them to
            a vision-capable model, or they will be dropped with a note.
          </div>
        )}

        <div
          className="composer__box"
          data-dragging={dragging}
          onDragOver={(event) => {
            if (!attachableFilesFrom(event.dataTransfer).length) return
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            const files = attachableFilesFrom(event.dataTransfer)
            setDragging(false)
            if (!files.length) return
            event.preventDefault()
            void add(files)
          }}
        >
          {!isAntigravityModel && repos.length > 0 && (
            <div className="repos">
              {repos.map((repo) => (
                <div
                  className="repochip"
                  key={repo.path}
                  data-missing={!repo.available}
                  title={repo.available ? repo.path : `${repo.path} — no longer there`}
                >
                  <span className="repochip__icon">◗</span>
                  <span className="repochip__name">{repo.name}</span>
                  <span className="repochip__meta">
                    {repo.available ? 'read-only' : 'missing'}
                  </span>
                  <button
                    className="repochip__remove"
                    onClick={() => detachRepo(repo.path)}
                    title="Detach"
                    type="button"
                    aria-label={`Detach ${repo.name}`}
                  >
                    <X size={11} strokeWidth={2.25} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {images.length > 0 && (
            <div className="thumbs">
              {images.map((item) => {
                const remove = (
                  <button
                    className="thumb__remove"
                    onClick={() => setImages((c) => c.filter((i) => i.key !== item.key))}
                    title="Remove"
                    type="button"
                    aria-label={`Remove ${item.filename}`}
                  >
                    <X size={11} strokeWidth={2.25} />
                  </button>
                )

                if (item.kind === 'image') {
                  return (
                    <div className="thumb" key={item.key}>
                      <img src={item.preview ?? ''} alt={item.filename} />
                      {remove}
                      <span className="thumb__meta">{formatBytes(item.bytes)}</span>
                    </div>
                  )
                }

                return (
                  <div className="textchip" key={item.key} title={item.excerpt ?? ''}>
                    {remove}
                    <span className="textchip__name">{item.filename}</span>
                    <span className="textchip__meta">
                      {item.lines?.toLocaleString()} {item.lines === 1 ? 'line' : 'lines'} ·{' '}
                      {formatBytes(item.bytes)} · ~
                      {Math.ceil(item.bytes / 4).toLocaleString()} tokens
                    </span>
                    <pre className="textchip__excerpt">{item.excerpt}</pre>
                  </div>
                )
              })}
            </div>
          )}

          <textarea
            // The id is how the shortcuts find "the" composer, and side by side
            // there is not one.
            id={target ? undefined : COMPOSER_ID}
            ref={textareaRef}
            className="composer__textarea"
            placeholder={
              generating
                ? 'Generating…'
                : (target?.placeholder ?? 'Send a message — paste or drop images to attach')
            }
            value={value}
            rows={1}
            onChange={(event) => {
              onInteract?.()
              if (draftKey) setDraft(draftKey, event.target.value)
            }}
            onKeyDown={(event) => {
              onInteract?.()
              onKeyDown(event)
            }}
            onPaste={(event) => {
              onInteract?.()
              const files = attachableFilesFrom(event.clipboardData)
              if (files.length) {
                // Only swallow the paste when it carries something attachable,
                // so pasting ordinary text keeps working normally.
                event.preventDefault()
                void add(files)
                return
              }
              const text = event.clipboardData.getData('text/plain')
              if (text && capturePastedText(text)) event.preventDefault()
            }}
          />
          <div className="composer__bar">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,text/*,.txt,.md,.json,.yaml,.yml,.toml,.csv,.log,.ts,.tsx,.js,.jsx,.py,.rb,.go,.rs,.java,.kt,.c,.h,.cpp,.hpp,.cs,.sh,.sql,.xml,.html,.css,.diff,.patch"
              multiple
              hidden
              onChange={(event) => {
                void add(Array.from(event.target.files ?? []))
                event.target.value = ''
              }}
            />
            <button
              className="btn"
              onClick={(event) => {
                const r = event.currentTarget.getBoundingClientRect()
                setAttachMenu({ x: Math.round(r.left), y: Math.round(r.top) })
              }}
              title={isAntigravityModel ? 'Attach images or text files' : 'Attach images, text files, or a code repository'}
              type="button"
              disabled={!configurable}
            >
              <Paperclip {...ICON} />
              Attach
            </button>

            <button
              className="btn"
              data-on={extrasOn > 0}
              onClick={(event) => {
                const r = event.currentTarget.getBoundingClientRect()
                setExtraMenu({ x: Math.round(r.left), y: Math.round(r.top) })
              }}
              title={hideExperimental ? 'Web access, for this thread' : 'Web access and charts, for this thread'}
              type="button"
              disabled={!configurable}
            >
              <SlidersHorizontal {...ICON} />
              <span className="btn__label">
                {hideExperimental ? 'Web' : 'Extras'}{extrasOn ? ` · ${extrasOn}` : ''}
              </span>
            </button>

            {canReason && (
              <button
                className="btn"
                data-on={reasoning.mode !== 'auto'}
                onClick={(event) => {
                  const r = event.currentTarget.getBoundingClientRect()
                  setThinkMenu({ x: Math.round(r.left), y: Math.round(r.top) })
                }}
                title="How hard to think, for this conversation"
                type="button"
                disabled={!configurable}
              >
                <Brain {...ICON} />
                <span className="btn__label">
                  {isLocalModel && reasoning.mode === 'off' ? 'Minimum' : shortReasoningLabel(reasoning)}
                </span>
              </button>
            )}

            {/* Side by side, each side's model is at the top of that side,
                where it can be read beside the other's. */}
            {(!target || target.chooseModel) && (
              <button
                className="btn"
                onClick={() => (target?.chooseModel ? target.chooseModel() : setOverlay('models'))}
                title={`Model — ${formatBinding(keybinds['model.picker'] ?? 'mod+m')}`}
                type="button"
              >
                {/* The house's own mark rather than a generic chip. This is the
                    one place the model is named now, so it is worth the pixels
                    that say which one without being read. */}
                <ModelIcon model={thread?.config.model ?? settings?.defaultModel} size={14} />
                <span className="btn__label">
                  {modelInfo?.name ??
                    ((thread?.config.model ?? settings?.defaultModel ?? '').split('/').pop() ||
                      'Choose model')}
                </span>
              </button>
            )}

            {generating ? (
              <button
                className="btn btn--danger"
                onClick={() => (target ? target.abort() : void abort())}
                type="button"
              >
                <Square size={12} strokeWidth={2.5} />
                Stop
              </button>
            ) : (
              <button
                className="btn btn--primary"
                onClick={submit}
                disabled={!value.trim() && !images.length}
                type="button"
              >
                <ArrowUp {...ICON} />
                Send
              </button>
            )}
          </div>
        </div>
      </div>

      {attachMenu && (
        <ContextMenu
          x={attachMenu.x}
          y={attachMenu.y}
          items={attachOptions()}
          above
          onClose={() => setAttachMenu(null)}
        />
      )}

      {thinkMenu && (
        <ContextMenu
          x={thinkMenu.x}
          y={thinkMenu.y}
          items={reasoningOptions()}
          above
          onClose={() => setThinkMenu(null)}
        />
      )}

      {extraMenu && (
        // Opening upwards: the composer sits at the bottom of the window, and
        // a menu that opened downwards would be slid back up over the button
        // that opened it.
        <ContextMenu
          x={extraMenu.x}
          y={extraMenu.y}
          items={extraOptions()}
          above
          onClose={() => setExtraMenu(null)}
        />
      )}
    </div>
  )
}
