import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, ListFilter, MessageSquare, MoreHorizontal, Plus, RotateCw, Settings, ShieldCheck, Tag, Trash2, UserPlus, X } from 'lucide-react'
import { Toaster, toast } from 'sonner'
import { FIXED_FIELDS, checkValue, fieldValue, isSlackField, slackCustomFields, type FieldDef } from '@shared/fields'
import {
  isPending,
  slackIdOf,
  type Account,
  type AccountFilter,
  type AccountGroup,
  type AccountTag,
  type AppState,
  type MenuCommand,
  type SaveResult,
  type SlackFieldDef,
  type TemplateColumn,
  type ViewSettings,
  DEFAULT_VIEW,
  EMPTY_FILTER,
  PANEL_HEIGHT_SHARE
} from '@shared/types'
import { contextFor, linkProblem, setTemplateFields, type BulkPlan } from './bulk'
import { allColumns, needsAttention, pendingKey, sortFor, sortValue, splitPendingKey, visibleColumns, type CellContext, type Column } from './columns'
import { useStableCallback } from './hooks'
import { useLatched } from './latch'
import { DialogSlot } from './components/DialogSlot'
import { McpApprovalDialog } from './components/McpApprovalDialog'
import { accountMenu, chipMenu, choiceFor, groupItems, sectionMenu, slackTargets, swapped, tagItems, tagMenu } from './menus'
import { shortcutText } from './shortcuts'
import { useTemplates } from './templates'
import { useBulkJob } from './useBulkJob'
import { usePendingEdits } from './usePendingEdits'
import { bestName } from './util'
import { badgeFor, buildView, type GroupModel, type TemplateValues } from './view'
import { applyChoice, newViewId, snapshot, viewChoices, type ViewChoice } from './views'
import { AccountGrid, type GridEdit, type SectionMove } from './components/AccountGrid'
import { AppSheets, type Sheet } from './components/AppSheets'
import { Avatar } from './components/Avatar'
import { BulkPanel } from './components/BulkPanel'
import { CommandPalette, type PaletteAction } from './components/CommandPalette'
import { DiscardDialog } from './components/DiscardDialog'
import { GroupNameDialog } from './components/GroupNameDialog'
import type { ImportSummary } from './components/ImportDialog'
import { LocalNameCard } from './components/LocalNameCard'
import { PendingPane } from './components/PendingPane'
import { ProfileForm, type ProfileFormHandle } from './components/ProfileForm'
import { QuickSettings } from './components/QuickSettings'
import { ReviewChangesDialog, type ReviewRow } from './components/ReviewChangesDialog'
import { SessionCard } from './components/SessionCard'
import { SlackBulkDialog, SlackLaunchDialog, SlackSignOutAllDialog } from './components/SlackDialogs'
import { SlackProfileCard, type SlackProfileHandle } from './components/SlackProfileCard'
import { setSlackCompletions } from './components/TemplateInput'
import { SignOutDialog } from './components/SignOutDialog'
import { StatusChip } from './components/StatusChip'
import { statusLabel } from './status'
import { TagDot } from './components/Tags'
import { TemplateColumnDialog } from './components/TemplateColumnDialog'
import { Toolbar } from './components/Toolbar'
import { PanelSplitter, clampPanel } from './components/PanelSplitter'

const NO_ACCOUNTS: Account[] = []
const NO_GROUPS: AccountGroup[] = []
const NO_TAGS: AccountTag[] = []
const NO_TV: TemplateValues = { line1: new Map(), line2: new Map(), group: new Map() }

const remembered = {
  get: (key: string) => {
    try {
      return localStorage.getItem(`ham.${key}`)
    } catch {
      return null
    }
  },
  set: (key: string, value: string | null) => {
    try {
      if (value === null) localStorage.removeItem(`ham.${key}`)
      else localStorage.setItem(`ham.${key}`, value)
    } catch {
      // storage unavailable: not worth failing over
    }
  }
}

const isEditable = (el: Element | null) =>
  !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable)

const busyToast = () => void toast.info('Wait for the current update to finish')
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Render the template grouping, by account id. */
function useGroupTemplates(accounts: Account[], view: ViewSettings | undefined, custom: FieldDef[]): TemplateValues {
  const jobs = useMemo(
    () => (view?.groupBy === 'tpl' ? accounts.map((a, i) => ({ tpl: view.groupTpl, ctx: contextFor(a, i + 1, accounts.length, '', custom) })) : []),
    [accounts, view?.groupBy, view?.groupTpl, custom]
  )
  const results = useTemplates(jobs)
  return useMemo(() => {
    if (!jobs.length || !results || results.length !== jobs.length) return NO_TV
    const group = new Map<string, string>()
    accounts.forEach((a, i) => group.set(a.id, results[i].ok ? (results[i] as { value: string }).value : '(template error)'))
    return { line1: new Map(), line2: new Map(), group }
  }, [results, jobs, accounts])
}

/** Render the template columns on show: column id → account id → value. */
function useColumnTemplates(accounts: Account[], columns: Column[], custom: FieldDef[]): Map<string, Map<string, string>> {
  const tplCols = useMemo(() => columns.filter((c) => c.kind === 'template' && c.template), [columns])
  const jobs = useMemo(
    () => tplCols.flatMap((c) => accounts.map((a, i) => ({ tpl: c.template!.tpl, ctx: contextFor(a, i + 1, accounts.length, '', custom) }))),
    [tplCols, accounts, custom]
  )
  const results = useTemplates(jobs)
  return useMemo(() => {
    const out = new Map<string, Map<string, string>>()
    if (!results || results.length !== jobs.length) return out
    tplCols.forEach((c, k) => {
      const m = new Map<string, string>()
      accounts.forEach((a, i) => {
        const r = results[k * accounts.length + i]
        m.set(a.id, r.ok ? r.value : '(template error)')
      })
      out.set(c.id, m)
    })
    return out
  }, [results, jobs, tplCols, accounts])
}

type NameDialog = { kind: 'save-view' } | { kind: 'rename-view'; id: string; name: string }
type TplDialog = { column: TemplateColumn | null }

export function App() {
  const [app, setApp] = useState<AppState | null>(null)
  // The account in the panel; null when the panel is closed.
  const [selectedId, setSelectedId] = useState<string | null>(() => remembered.get('selected'))
  /** An account an agent asked HAM to show, until it can be (see the effect by overlayOpen). */
  const [showId, setShowId] = useState<string | null>(null)
  const [sheet, setSheet] = useState<Sheet>(null)
  const [confirmSignOut, setConfirmSignOut] = useState<Account[] | null>(null)
  const [slackConfirm, setSlackConfirm] = useState<Account | null>(null)
  const [slackBulkConfirm, setSlackBulkConfirm] = useState<Account[] | null>(null)
  const [slackSignOutAll, setSlackSignOutAll] = useState<Account[] | null>(null)
  // What to do once unsaved profile edits are discarded.
  const [discard, setDiscard] = useState<{ run(): void } | null>(null)
  const [nameDialog, setNameDialog] = useState<NameDialog | null>(null)
  const [tplDialog, setTplDialog] = useState<TplDialog | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  // The panel's size while its border is being dragged.
  const [livePanel, setLivePanel] = useState<number | null>(null)
  // Keep the panel inside the window as it's resized.
  const [, setWindowSize] = useState(0)
  useEffect(() => {
    const onResize = () => setWindowSize((n) => n + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // Dialogs keep their content while they animate closed.
  const sheetLatch = useLatched(sheet)
  const signOutLatch = useLatched(confirmSignOut)
  const slackLatch = useLatched(slackConfirm)
  const slackBulkLatch = useLatched(slackBulkConfirm)
  const slackSignOutAllLatch = useLatched(slackSignOutAll)
  const discardLatch = useLatched(discard)
  const nameLatch = useLatched(nameDialog)
  const tplLatch = useLatched(tplDialog)
  const [paletteOpen, setPaletteOpen] = useState(false)
  /** Where a key outside the grid moved the grid's cursor (a new object each time). */
  const [cursorTo, setCursorTo] = useState<{ id: string } | null>(null)
  const [gridArrow, setGridArrow] = useState<{ key: string; shift: boolean } | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  // Accounts a settled cell range covers: with nothing ticked, they're the selection.
  const [rangeRows, setRangeRows] = useState<string[]>([])
  // The column a cell range spans, when it's just one: the bulk editor starts on its field.
  const [rangeCol, setRangeCol] = useState<string | undefined>(undefined)
  const [collapse, setCollapse] = useState(0)
  // Bumped by the toolbar's error chip: the grid moves to the first invalid cell.
  const [showError, setShowError] = useState(0)
  const [anchor, setAnchor] = useState<string | null>(null)
  // The grid's cursor row, for ⌘I and Space.
  const cursorRow = useRef<string | null>(remembered.get('selected'))
  const formRef = useRef<ProfileFormHandle>(null)
  const slackRef = useRef<SlackProfileHandle>(null)
  // Only one background job (applying edits, bulk edit, undo, bulk sign-out or Slack sign-in) at a time; they share the progress pill.
  const bulk = useBulkJob()
  const edits = usePendingEdits()
  const menuRef = useRef<(c: MenuCommand) => void>(() => {})
  const appRef = useRef<AppState | null>(null)
  appRef.current = app

  useEffect(() => {
    void window.ham.getState().then((s) => {
      setApp(s)
      document.documentElement.classList.add(`platform-${s.info.platform}`)
    })
    return window.ham.onEvent((event) => {
      if (event.type === 'state') setApp(event.state)
      else if (event.type === 'menu') menuRef.current(event.command)
      else if (event.type === 'toast') {
        if (event.kind === 'success') toast.success(event.text)
        else if (event.kind === 'error') toast.error(event.text)
        else toast.info(event.text)
      }
    })
  }, [])

  const accounts = app?.accounts ?? NO_ACCOUNTS
  const groups = app?.groups ?? NO_GROUPS
  const tags = app?.tags ?? NO_TAGS
  const inboxOn = app?.inbox.state === 'connected'
  const mac = app?.info.platform === 'darwin'
  const knownTags = useMemo(() => new Set(tags.map((t) => t.id)), [tags])

  // Slack's own profile fields come from Slack, so the field list follows the app state.
  // Every state update brings a fresh copy: key on the content so forms only reset when it changes.
  const slackFieldsKey = JSON.stringify(app?.slackFields ?? [])
  const customFields = useMemo(() => slackCustomFields(JSON.parse(slackFieldsKey) as SlackFieldDef[]), [slackFieldsKey])
  const allFieldDefs = useMemo(() => [...FIXED_FIELDS, ...customFields], [customFields])
  const fieldById = useMemo(() => new Map(allFieldDefs.map((f) => [f.id, f])), [allFieldDefs])
  useEffect(() => {
    setSlackCompletions(customFields)
    setTemplateFields(customFields)
  }, [customFields])

  const tv = useGroupTemplates(accounts, app?.view, customFields)
  const columnsAll = useMemo(() => (app ? allColumns(allFieldDefs, app.view) : []), [app, allFieldDefs])
  const columns = useMemo(() => visibleColumns(app?.view.columns ?? [], columnsAll), [app?.view.columns, columnsAll])
  // Template values for the columns on show, and for a hidden one the rows are sorted by.
  const tplSources = useMemo(() => {
    const sortCol = app?.view.sortBy.startsWith('col:t:') ? columnsAll.find((c) => `col:${c.id}` === app.view.sortBy) : undefined
    return sortCol && !columns.includes(sortCol) ? [...columns, sortCol] : columns
  }, [app?.view.sortBy, columns, columnsAll])
  const templates = useColumnTemplates(accounts, tplSources, customFields)
  // Sorting by a column (col:<id>) sorts by what it shows.
  const sortBy = app?.view.sortBy
  const colKey = useMemo(() => {
    const col = sortBy?.startsWith('col:') ? columnsAll.find((c) => `col:${c.id}` === sortBy) : undefined
    return col ? (a: Account) => sortValue(a, col, { groups, tags, templates }) : undefined
  }, [sortBy, columnsAll, groups, tags, templates])
  // Countdowns tick in their own leaf components (Ticking), so the view is only rebuilt when the data changes.
  const viewModel = useMemo(
    () =>
      app
        ? // The name column is always the best name; its sort is "line1".
          buildView(accounts, { ...app.view, line1: 'best' }, tv, inboxOn, Date.now(), app.groups, knownTags, colKey)
        : { groups: [], order: [], visible: [], total: 0, filtering: false, showSub: true, draggable: false },
    [app, accounts, tv, inboxOn, knownTags, colKey]
  )

  const cellCtx: CellContext = useMemo(() => ({ groups, tags, templates, pending: edits.pending }), [groups, tags, templates, edits.pending])

  const selected = selectedId ? (accounts.find((a) => a.id === selectedId) ?? null) : null
  useEffect(() => {
    remembered.set('selected', selected?.id ?? null)
  }, [selected?.id])

  // Drop picked ids that no longer exist or that the filter hides (bulk actions shouldn't reach unseen accounts).
  useEffect(() => {
    const shown = new Set(viewModel.visible)
    if ([...picked].some((id) => !shown.has(id))) setPicked(new Set([...picked].filter((id) => shown.has(id))))
  }, [viewModel.visible, picked])

  /** Run something that takes the profile form away (another account, the selection), asking first if it has unsaved edits. */
  /** Drop every selected account: ticks and a cell range. */
  const clearSelection = () => {
    setPicked(new Set())
    setAnchor(null)
    setRangeRows([])
    setCollapse((n) => n + 1)
  }

  const leaveProfile = (fn: () => void) => {
    if (formRef.current?.isDirty() || slackRef.current?.isDirty()) setDiscard({ run: fn })
    else fn()
  }

  /** Change the selection; going from none to some replaces the profile form with the bulk pane. */
  const changePicked = (fn: () => void) => (picked.size === 0 ? leaveProfile(fn) : fn())

  /** Open an account in the panel. */
  const select = (id: string) => {
    const run = () => {
      setSelectedId(id)
      cursorRow.current = id
      // Like Finder: opening a row replaces the selection.
      setPicked(new Set())
      setAnchor(id)
    }
    if (id === selected?.id) run()
    else leaveProfile(run)
  }

  /** Close the panel: nothing is open until an account is chosen again. */
  const closePanel = () => leaveProfile(() => setSelectedId(null))

  const togglePanel = (id: string | null = cursorRow.current) => {
    if (selected && (!id || id === selected.id)) closePanel()
    else if (id) select(id)
  }

  /** The grid's cursor moved: an open panel follows it. */
  const onCursorRow = (id: string) => {
    cursorRow.current = id
    if (selected && id !== selected.id && picked.size === 0) leaveProfile(() => setSelectedId(id))
  }

  /** Accounts an action applies to: the selection, or the open account (or the cursor's). */
  /** The selection: ticked accounts, or the rows a settled cell range covers. */
  const currentSelection = () => (picked.size > 0 ? picked : new Set(rangeRows.length > 1 ? rangeRows : []))
  const targets = (): Account[] => {
    const sel = currentSelection()
    if (sel.size > 0) return accounts.filter((a) => sel.has(a.id))
    const a = selected ?? accounts.find((x) => x.id === cursorRow.current)
    return a ? [a] : []
  }

  const setPinned = (list: Account[], pinned: boolean) => {
    if (list.length === 0) return
    const ids = new Set(list.map((a) => a.id))
    setApp((s) => (s ? { ...s, accounts: s.accounts.map((a) => (ids.has(a.id) ? { ...a, pinned } : a)) } : s))
    void window.ham.accounts.setPinned([...ids], pinned)
  }

  /** Save a new manual order (every account, top to bottom) and switch to manual sort. */
  const reorder = (ids: string[], moved: SectionMove | null) => {
    setApp((s) => {
      if (!s) return s
      const byId = new Map(s.accounts.map((a) => [a.id, a]))
      const ordered = ids.map((id) => byId.get(id)).filter((a): a is Account => !!a)
      const rest = s.accounts.filter((a) => !ids.includes(a.id))
      const list = [...ordered, ...rest].map((a) =>
        moved?.id !== a.id ? a : moved.pinned ? { ...a, pinned: true } : { ...a, pinned: false, groupId: moved.groupId === undefined ? a.groupId : moved.groupId }
      )
      const view = s.view.sortBy === 'manual' ? s.view : { ...s.view, sortBy: 'manual' as const, sortDir: 'asc' as const }
      return { ...s, accounts: list, view }
    })
    if (moved?.pinned) void window.ham.accounts.setPinned([moved.id], true)
    else if (moved) {
      const { groupId } = moved
      if (groupId === undefined) void window.ham.accounts.setPinned([moved.id], false)
      else void window.ham.accounts.setGroup([moved.id], groupId)
    }
    void window.ham.accounts.reorder(ids)
    if (app && app.view.sortBy !== 'manual') void window.ham.settings.setView({ ...app.view, sortBy: 'manual', sortDir: 'asc' })
  }

  /** Move an account one place in its section (manual sort). */
  const move = (direction: 'up' | 'down', id = selected?.id ?? cursorRow.current ?? undefined) => {
    if (!id || !viewModel.draggable) return
    const section = viewModel.groups.find((g) => g.rows.some((r) => r.account.id === id))
    if (!section) return
    const ids = section.rows.map((r) => r.account.id)
    const i = ids.indexOf(id)
    const j = direction === 'up' ? i - 1 : i + 1
    if (j < 0 || j >= ids.length) return
    const next = swapped(ids, i, direction)
    reorder(
      viewModel.groups.flatMap((g) => (g === section ? next : g.rows.map((r) => r.account.id))),
      null
    )
  }

  const setView = useCallback((view: ViewSettings) => {
    setApp((s) => (s ? { ...s, view } : s))
    void window.ham.settings.setView(view)
  }, [])

  /** Your groups show when grouping is set to "My groups". */
  const showGroups = () => {
    if (app && app.view.groupBy !== 'none') setView({ ...app.view, groupBy: 'none' })
  }

  /** Move accounts into a group (null: out of their group). Shows the group if it's collapsed or hidden. */
  const moveToGroup = (list: Account[], groupId: string | null) => {
    const ids = new Set(list.map((a) => a.id))
    setApp((s) => (s ? { ...s, accounts: s.accounts.map((a) => (ids.has(a.id) ? { ...a, groupId, pinned: false } : a)) } : s))
    void window.ham.accounts.setGroup([...ids], groupId)
    showGroups()
  }

  const createGroup = async (name: string, ids: string[]) => {
    setSheet(null)
    await window.ham.groups.create(name, ids)
    showGroups()
  }

  const deleteGroup = (group: AccountGroup) => {
    const members = accounts.filter((a) => a.groupId === group.id).map((a) => a.id)
    const at = groups.findIndex((g) => g.id === group.id)
    void window.ham.groups.remove(group.id)
    toast.success(`Deleted “${group.name}”`, {
      action: {
        label: 'Undo',
        onClick: async () => {
          const id = await window.ham.groups.create(group.name, members)
          if (!id) return
          const order = groups.map((g) => g.id).filter((g) => g !== group.id)
          order.splice(at, 0, id)
          void window.ham.groups.reorder(order)
        }
      }
    })
  }

  const handleGroupChoice = (choice: string | null, list: Account[]): boolean => {
    const target = choiceFor(choice, 'group')
    if (target === null) return false
    if (target === 'new') setSheet({ kind: 'new-group', ids: list.map((a) => a.id) })
    else moveToGroup(list, target === 'none' ? null : target)
    return true
  }

  const showGroupPicker = async (list: Account[]) => {
    handleGroupChoice(await window.ham.ui.contextMenu(groupItems(groups, list)), list)
  }

  /** Right-click on a section header. */
  const showGroupMenu = async (section: GroupModel) => {
    const members = section.rows.map((r) => r.account)
    const own = section.groupId ? groups.find((g) => g.id === section.groupId) : undefined
    const at = own ? groups.indexOf(own) : -1
    const choice = await window.ham.ui.contextMenu(sectionMenu(section, groups, own, app?.view.groupBy === 'none' || app?.view.groupBy === 'flat'))
    if (!app) return
    switch (choice) {
      case 'toggle':
        return setView({ ...app.view, collapsed: { ...app.view.collapsed, [section.key || 'accounts']: section.open } })
      case 'select':
        return changePicked(() => setPicked(new Set(members.map((a) => a.id))))
      case 'slack-sign-in':
        return askSignInSlack(members)
      case 'rename':
        return own && setSheet({ kind: 'rename-group', group: own })
      case 'up':
      case 'down':
        if (!own) return
        return void window.ham.groups.reorder(swapped(groups.map((g) => g.id), at, choice))
      case 'delete':
        return own && deleteGroup(own)
      case 'new':
        return setSheet({ kind: 'new-group', ids: [] })
    }
  }

  const tagsOf = (a: Account) => tags.filter((t) => a.tagIds.includes(t.id))

  /** Add a tag to accounts (on) or take it off. */
  const setTag = (list: Account[], tagId: string, on: boolean) => {
    const ids = new Set(list.map((a) => a.id))
    setApp((s) =>
      s
        ? {
            ...s,
            accounts: s.accounts.map((a) =>
              !ids.has(a.id) || a.tagIds.includes(tagId) === on ? a : { ...a, tagIds: on ? [...a.tagIds, tagId] : a.tagIds.filter((t) => t !== tagId) }
            )
          }
        : s
    )
    void window.ham.accounts.setTag([...ids], tagId, on)
  }

  /** A tag ticked on every account comes off them all; otherwise it goes on every one. */
  const handleTagChoice = (choice: string | null, list: Account[]): boolean => {
    const id = choiceFor(choice, 'tag')
    if (id === null) return false
    if (id === 'new') setSheet({ kind: 'tag', tag: null, ids: list.map((a) => a.id) })
    else setTag(list, id, !list.every((a) => a.tagIds.includes(id)))
    return true
  }

  const showTagPicker = async (list: Account[]) => {
    handleTagChoice(await window.ham.ui.contextMenu(tagItems(tags, list)), list)
  }

  /** Show only accounts that pass the filter (hidden ones leave the selection, see above). */
  const setFilter = (filter: AccountFilter) => {
    if (app) setView({ ...app.view, filter })
  }

  const deleteTag = (tag: AccountTag) => {
    const members = accounts.filter((a) => a.tagIds.includes(tag.id)).map((a) => a.id)
    const at = tags.findIndex((t) => t.id === tag.id)
    const wasFiltered = !!app?.view.filter.tags.includes(tag.id)
    void window.ham.tags.remove(tag.id)
    toast.success(`Deleted “${tag.name}”`, {
      action: {
        label: 'Undo',
        onClick: async () => {
          const id = await window.ham.tags.create(tag.name, tag.color, members)
          if (!id) return
          const order = tags.map((t) => t.id).filter((t) => t !== tag.id)
          order.splice(at, 0, id)
          void window.ham.tags.reorder(order)
          // Deleting took it out of the filter: put it back.
          if (wasFiltered) {
            const { view } = await window.ham.getState()
            if (!view.filter.tags.includes(id)) setView({ ...view, filter: { ...view.filter, tags: [...view.filter.tags, id] } })
          }
        }
      }
    })
  }

  /** Edit or delete a tag (from the filter popover). */
  const showTagMenu = async (tag: AccountTag) => {
    const at = tags.indexOf(tag)
    const members = accounts.filter((a) => a.tagIds.includes(tag.id))
    const choice = await window.ham.ui.contextMenu(tagMenu(tag, tags, members.some((a) => viewModel.visible.includes(a.id))))
    switch (choice) {
      case 'edit':
        setFilterOpen(false)
        return setSheet({ kind: 'tag', tag, ids: [], fromFilter: true })
      case 'select': {
        setFilterOpen(false)
        const shown = new Set(viewModel.visible)
        return changePicked(() => setPicked(new Set(members.map((a) => a.id).filter((id) => shown.has(id)))))
      }
      case 'up':
      case 'down':
        return void window.ham.tags.reorder(swapped(tags.map((t) => t.id), at, choice))
      case 'delete':
        return deleteTag(tag)
    }
  }

  /** Click on a tag chip in the panel header. */
  const showChipMenu = async (account: Account, tag: AccountTag) => {
    const choice = await window.ham.ui.contextMenu(chipMenu(tag))
    if (choice === 'remove') setTag([account], tag.id, false)
    else if (choice === 'filter' && app) setFilter({ ...app.view.filter, tags: [tag.id] })
    else if (choice === 'edit') setSheet({ kind: 'tag', tag, ids: [] })
  }

  const saveTag = async (sheetTag: AccountTag | null, ids: string[], name: string, color: AccountTag['color']) => {
    setSheet(null)
    if (sheetTag) void window.ham.tags.update(sheetTag.id, { name, color })
    else await window.ham.tags.create(name, color, ids)
  }

  const openHca = (account: Account) => {
    if (account.status !== 'signed-in') return void toast.info('Sign in to open Hack Club Auth')
    void window.ham.dashboard.popOut(account.id)
  }

  /** Refresh several profiles, one after another, with one toast at the end. */
  const refreshMany = async (list: Account[]) => {
    let failed = 0
    for (const a of list) {
      const r = await window.ham.accounts.refresh(a.id).catch(() => ({ ok: false }))
      if (!r.ok) failed++
    }
    if (failed) toast.error(`Couldn’t refresh ${failed} of ${list.length}`)
    else toast.success(`Refreshed ${list.length} ${list.length === 1 ? 'account' : 'accounts'}`)
  }

  /** Right-click: on the selection (ticked accounts, or the cell range), or just the row clicked. Ticks are left alone. `fromPanel`: the open account's ⋯ button. */
  const showContextMenu = async (account: Account, inRange = false, fromPanel = false) => {
    const sel = picked.size > 0 ? picked : new Set(inRange ? rangeRows : [])
    const many = sel.has(account.id) && sel.size > 1
    const list = many ? accounts.filter((a) => sel.has(a.id)) : [account]
    // Move Up/Down only in your own order: a drag can still switch a sorted list to it, but a menu item shouldn't.
    const draggable = viewModel.draggable && app?.view.sortBy === 'manual'
    const choice = await window.ham.ui.contextMenu(accountMenu({ account, list, many, picked, groups, tags, draggable, open: !fromPanel, shown: !bulkMode && selectedId === account.id }))
    if (handleGroupChoice(choice, list) || handleTagChoice(choice, list)) return
    switch (choice) {
      case 'open':
        return select(account.id)
      case 'local-name':
        return setSheet({ kind: 'local-name', account })
      case 'dashboard':
        return openHca(account)
      case 'slack':
        return launchSlack(account)
      case 'slack-sign-in':
        return askSignInSlack(list)
      case 'slack-sign-out':
        return void signOutSlack(account)
      case 'slack-tokens':
        return setSheet({ kind: 'slack-tokens', account })
      case 'refresh':
        if (many) return void refreshMany(list.filter((a) => a.status === 'signed-in'))
        return void window.ham.accounts.refresh(account.id).then((r) => (r.ok ? toast.success('Profile is up to date') : toast.error('Couldn’t refresh')))
      case 'sign-in':
        return void window.ham.accounts.signInAgain(list.filter((a) => a.status === 'signed-out').map((a) => a.id))
      case 'pin':
        return setPinned(list, !list.every((a) => a.pinned))
      case 'up':
      case 'down':
        return move(choice, account.id)
      case 'select':
        return togglePick(account.id, false)
      case 'deselect':
        return clearSelection()
      case 'export':
        return void exportAccounts(list)
      case 'copy':
        await window.ham.copyText(list.map((a) => a.email).join('\n'))
        return void toast.success(list.length > 1 ? `Copied ${list.length} emails` : 'Copied')
      case 'copy-slack-id': {
        const ids = list.map(slackIdOf).filter((id): id is string => !!id)
        if (!ids.length) return
        await window.ham.copyText(ids.join('\n'))
        return void toast.success(ids.length > 1 ? `Copied ${ids.length} Slack IDs` : 'Copied Slack ID')
      }
      case 'remove':
        if (many) return confirmRemove(list)
        if (isPending(account.status)) return void remove(account)
        return confirmRemove([account])
    }
  }

  /** Right-click on a column header. */
  const showHeaderMenu = async (column: Column) => {
    if (!app) return
    const sort = sortFor(column)
    const items = [
      ...(sort ? [{ id: 'sort-asc', label: 'Sort Ascending' }, { id: 'sort-desc', label: 'Sort Descending' }, { type: 'separator' as const }] : []),
      { id: 'hide', label: 'Hide Column', enabled: column.id !== 'name' },
      { id: 'reset-width', label: 'Reset Width', enabled: app.view.colWidths[column.id] !== undefined },
      ...(column.kind === 'template' ? [{ id: 'edit', label: 'Edit Template…' }] : [])
    ]
    const choice = await window.ham.ui.contextMenu(items)
    if (choice === 'sort-asc' || choice === 'sort-desc') setView({ ...app.view, sortBy: sort, sortDir: choice === 'sort-asc' ? 'asc' : 'desc' })
    else if (choice === 'hide') setView({ ...app.view, columns: app.view.columns.filter((c) => c !== column.id) })
    else if (choice === 'reset-width') setView({ ...app.view, colWidths: Object.fromEntries(Object.entries(app.view.colWidths).filter(([c]) => c !== column.id)) })
    else if (choice === 'edit' && column.template) setTplDialog({ column: column.template })
  }

  const togglePick = (id: string, range: boolean) => {
    const next = new Set(picked)
    const order = viewModel.order
    const ai = anchor ? order.indexOf(anchor) : -1
    const bi = order.indexOf(id)
    if (range && ai !== -1 && bi !== -1) {
      for (let i = Math.min(ai, bi); i <= Math.max(ai, bi); i++) next.add(order[i])
    } else if (next.has(id)) next.delete(id)
    else next.add(id)
    changePicked(() => {
      setPicked(next)
      setAnchor(id)
    })
  }
  /** Every account the filter shows (collapsed sections included). */
  const pickAll = () => {
    if (viewModel.visible.length > 0) changePicked(() => setPicked(new Set(viewModel.visible)))
  }


  const status = selected?.status
  const pending = !!selected && isPending(selected.status)
  const signedIn = status === 'signed-in'
  const bulkMode = picked.size > 0 || rangeRows.length > 1
  /** An agent's request for Slack tokens is waiting: its dialog sits over everything. */
  const approving = (app?.mcp.pending.length ?? 0) > 0
  const overlayOpen =
    sheet !== null ||
    confirmSignOut !== null ||
    paletteOpen ||
    slackConfirm !== null ||
    slackBulkConfirm !== null ||
    slackSignOutAll !== null ||
    filterOpen ||
    discard !== null ||
    nameDialog !== null ||
    tplDialog !== null ||
    reviewOpen ||
    approving

  // An agent asked to show an account: once nothing's in the way and the account has arrived.
  const selectLatest = useRef(select)
  selectLatest.current = select
  useEffect(() => {
    if (!showId || overlayOpen || !accounts.some((a) => a.id === showId)) return
    setShowId(null)
    selectLatest.current(showId)
  }, [showId, overlayOpen, accounts])
  const mod = mac ? '⌘' : 'Ctrl+'

  const refresh = async () => {
    if (!selected || refreshing) return
    setRefreshing(true)
    try {
      const r = await window.ham.accounts.refresh(selected.id)
      if (r.ok) toast.success('Profile is up to date')
      else if (r.reason === 'signed-out') toast.error('This account was signed out')
      else toast.error(r.message ?? "Couldn't reach auth.hackclub.com")
    } finally {
      setRefreshing(false)
    }
  }

  const onSaved = (result: SaveResult) => {
    if (result.ok) toast.success('Saved to auth.hackclub.com')
    else if (result.reason === 'signed-out') toast.error('Signed out. Sign in again to save.')
  }

  /** Save every account (or `list`) to a file. */
  const exportAccounts = async (list: Account[] | null) => {
    const r = await window.ham.accounts.exportFile(list ? list.map((a) => a.id) : null)
    if (r.status === 'saved') toast.success(`Exported ${r.count} ${r.count === 1 ? 'account' : 'accounts'}`)
    else if (r.status === 'error') toast.error(r.message)
  }

  /** Pick an accounts file; a good one opens the import sheet. */
  const importAccounts = async () => {
    const r = await window.ham.accounts.importFile()
    if (r.status === 'ready') setSheet({ kind: 'import', summary: r })
    else if (r.status === 'error') toast.error('Couldn’t import', { description: r.message })
  }

  const confirmImport = async (summary: ImportSummary, applyView: boolean) => {
    const r = await window.ham.accounts.importConfirm(summary.token, applyView)
    setSheet(null)
    if (!r.ok) return void toast.error(r.message)
    if (r.added > 0) toast.info(`Adding ${r.added} ${r.added === 1 ? 'account' : 'accounts'}`)
    else if (applyView) toast.success('View settings applied')
    // Every new account was added some other way in the meantime.
    else toast.info('Already in HAM')
  }

  const addEmails = async (emails: string[]) => {
    setSheet(null)
    const { added, existing } = await window.ham.accounts.add(emails)
    if (added[0]) select(added[0])
    else if (existing[0]) {
      select(existing[0])
      toast.info('That account is already here')
    }
    if (added.length > 1) toast.info(`Adding ${added.length} accounts`)
  }

  /**
   * Sign out of (if signed in) and remove an account. For an existing account that's signing in again,
   * the first call only cancels the sign-in; `fully` makes a second call to remove it too.
   */
  const remove = async (account: Account, fully = false) => {
    let { serverSignedOut, removed } = await window.ham.accounts.remove(account.id)
    // Cancelling a sign-in is the only outcome that's not removed but "signed out".
    if (fully && !removed && serverSignedOut) ({ serverSignedOut, removed } = await window.ham.accounts.remove(account.id))
    setConfirmSignOut(null)
    if (!removed) return
    if (account.status === 'signed-in') {
      if (serverSignedOut) toast.success(`Signed out of ${account.email}`)
      else toast.info(`Removed ${account.email}`, { description: "HAM couldn't reach the server, so the session will expire on its own." })
    }
    if (selectedId === account.id) setSelectedId(null)
  }

  /** Ask before signing out of (and removing) one account or a whole selection. */
  const confirmRemove = (list: Account[]) => {
    if (list.length === 0) return
    if (list.length > 1 && bulk.isRunning()) return busyToast()
    setConfirmSignOut(list)
  }

  /** Sign out of and remove several accounts in the background, a few at a time, with a progress pill. */
  const removeMany = async (list: Account[]) => {
    const signedIn = list.filter((a) => a.status === 'signed-in').length
    const signingOut = signedIn > 0
    const outcome = await bulk.run({
      label: signingOut ? 'Signing out' : 'Removing',
      items: list,
      // Sign-out isn't rate limited, but keep it gentle on the server.
      concurrency: 4,
      fn: async (a) => {
        let r = await window.ham.accounts.remove(a.id)
        // A sign-in in progress is only cancelled by the first call (not removed, but "signed out"); the second removes it.
        if (!r.removed && r.serverSignedOut) r = await window.ham.accounts.remove(a.id)
        return r
      }
    })
    if (!outcome) return busyToast()
    const removed = outcome.results.flatMap((r) => (r.ok && r.value.removed ? [r] : []))
    const removedIds = new Set(removed.map((r) => r.item.id))
    const unreached = removed.filter((r) => !r.value.serverSignedOut).length
    const failed = outcome.results.length - removed.length
    setSelectedId((id) => (id && removedIds.has(id) ? null : id))
    const n = removedIds.size
    const stopped = outcome.stopped ? 'Stopped. ' : ''
    const verb = signedIn === list.length ? 'Signed out of' : signingOut ? 'Signed out and removed' : 'Removed'
    const text = `${stopped}${verb} ${n} ${n === 1 ? 'account' : 'accounts'}${failed ? ` · ${failed} failed` : ''}`
    const description = unreached
      ? `HAM couldn’t reach the server for ${unreached === 1 ? 'one of them' : `${unreached} of them`}, so ${unreached === 1 ? 'that session' : 'those sessions'} will expire on their own.`
      : undefined
    ;(failed ? toast.error : unreached || stopped ? toast : toast.success)(text, { description })
  }

  const launchSlack = (account: Account) => {
    if (account.slack.linked || account.slack.session) void window.ham.accounts.launchSlack(account.id)
    else setSlackConfirm(account)
  }

  const signOutSlack = async (account: Account) => {
    try {
      await window.ham.accounts.signOutSlack(account.id)
      toast.success(`Signed out of Slack: ${account.email}`)
    } catch {
      toast.error('Couldn’t sign out of Slack')
    }
  }

  /** Ask before signing every account signed in to Slack out of it. */
  const askSignOutSlackAll = () => {
    const list = accounts.filter((a) => a.slack.session)
    if (list.length === 0) return void toast.info('No accounts are signed in to Slack')
    if (bulk.isRunning()) return busyToast()
    setSlackSignOutAll(list)
  }

  /** Sign accounts out of Slack, a few at a time, with a progress pill. */
  const signOutSlackMany = async (list: Account[]) => {
    const outcome = await bulk.run({
      label: 'Signing out of Slack',
      items: list,
      concurrency: 4,
      fn: (a) => window.ham.accounts.signOutSlack(a.id)
    })
    if (!outcome) return busyToast()
    const done = outcome.results.filter((r) => r.ok).length
    const failed = outcome.results.length - done
    const stopped = outcome.stopped ? 'Stopped. ' : ''
    const text = `${stopped}Signed out of Slack on ${plural(done, 'account')}${failed ? ` · ${failed} failed` : ''}`
    ;(failed ? toast.error : stopped ? toast.info : toast.success)(text)
  }

  /** Sign in to Slack on several accounts, asking first if that would make Slack accounts. */
  const askSignInSlack = (list: Account[]) => {
    const targets = slackTargets(list)
    if (targets.length === 0) return
    if (targets.some((a) => a.slack.linked !== true)) setSlackBulkConfirm(targets)
    else void signInSlackMany(targets)
  }

  /** Sign accounts in to Slack in hidden windows, a few at a time, with a progress pill. */
  const signInSlackMany = async (list: Account[]) => {
    if (list.length === 0) return
    const outcome = await bulk.run({
      label: 'Signing in to Slack',
      items: list,
      // The main process runs three at a time too.
      concurrency: 3,
      fn: (a) => window.ham.accounts.signInSlack(a.id)
    })
    if (!outcome) return busyToast()
    const count = (pass: (r: string) => boolean) => outcome.results.filter((r) => r.ok && pass(r.value)).length
    const signedIn = count((r) => r === 'signed-in' || r === 'already')
    const signedOut = count((r) => r === 'signed-out')
    const failed = outcome.results.length - signedIn - signedOut
    const stopped = outcome.stopped ? 'Stopped. ' : ''
    const problems = [failed && `${failed} couldn’t`, signedOut && `${signedOut} signed out of Hack Club`].filter(Boolean).join(' · ')
    const text = `${stopped}Signed in to Slack on ${signedIn} ${signedIn === 1 ? 'account' : 'accounts'}${problems ? ` · ${problems}` : ''}`
    const description = failed ? 'Open Slack on those to finish.' : undefined
    ;(failed || signedOut ? toast.error : stopped ? toast.info : toast.success)(text, { description })
  }

  /** Save field values on one account: the local name in HAM, Hack Club fields in one save, Slack fields in another. Returns the field ids that saved. */
  const writeAccount = async (account: Account, values: [FieldDef, string][]): Promise<string[]> => {
    const saved: string[] = []
    for (const [field, value] of values.filter(([f]) => f.local)) {
      await window.ham.accounts.setLocalName(account.id, value)
      saved.push(field.id)
    }
    const hca = values.filter(([f]) => f.hca)
    if (hca.length) {
      const latest = accounts.find((a) => a.id === account.id) ?? account
      const input = { firstName: latest.firstName, lastName: latest.lastName, phone: latest.phone }
      for (const [field, value] of hca) {
        if (field.key === 'first') input.firstName = value
        else if (field.key === 'last') input.lastName = value
        else if (field.key === 'phone') input.phone = value
      }
      if ((await window.ham.accounts.save(account.id, input)).ok) saved.push(...hca.map(([f]) => f.id))
    }
    const slack = values.filter(([f]) => isSlackField(f))
    if (slack.length && (await window.ham.accounts.saveSlack(account.id, Object.fromEntries(slack.map(([f, v]) => [f.id, v])))).ok) {
      saved.push(...slack.map(([f]) => f.id))
    }
    return saved
  }

  /** Save field values across accounts, an account at a time, with the progress pill. Returns what each saved account had before. */
  const runWrites = async (label: string, items: { account: Account; values: [FieldDef, string][] }[]) => {
    const outcome = await bulk.run({ label, items, fn: ({ account, values }) => writeAccount(account, values) })
    if (!outcome) return null
    const done: { account: Account; field: FieldDef; before: string }[] = []
    let failed = 0
    for (const r of outcome.results) {
      const savedIds = r.ok ? r.value : []
      for (const [field] of r.item.values) {
        if (savedIds.includes(field.id)) done.push({ account: r.item.account, field, before: fieldValue(r.item.account, field) })
        else failed++
      }
    }
    return { done, failed, stopped: outcome.stopped }
  }

  /** The grid's unapplied edits, as review rows; edits for accounts or fields that went away are left out. */
  const reviewRows: ReviewRow[] = useMemo(() => {
    const rows: ReviewRow[] = []
    // A Slack link's two halves are checked together, with the other half's own edit if it has one.
    const withEdits = new Map<string, Account>()
    const edited = (a: Account) => {
      let e = withEdits.get(a.id)
      if (!e) {
        const profile = { ...a.slack.profile }
        for (const [k, v] of edits.pending) {
          const { accountId, fieldId } = splitPendingKey(k)
          if (accountId === a.id && isSlackField(fieldById.get(fieldId) ?? FIXED_FIELDS[0])) profile[fieldId] = v
        }
        e = { ...a, slack: { ...a.slack, profile } }
        withEdits.set(a.id, e)
      }
      return e
    }
    for (const [key, value] of edits.pending) {
      const { accountId, fieldId } = splitPendingKey(key)
      const a = accounts.find((x) => x.id === accountId)
      const f = fieldById.get(fieldId)
      if (!a || !f) continue
      rows.push({ key, who: bestName(a), field: f.name, before: fieldValue(a, f), after: value, problem: checkValue(f, value) || linkProblem(edited(a), f, value) })
    }
    return rows
  }, [edits.pending, accounts, fieldById])

  // Edits for an account that was removed (or a Slack field that went away) can't be applied: let them go.
  useEffect(() => {
    if (reviewRows.length === edits.pending.size) return
    const live = new Set(reviewRows.map((r) => r.key))
    // A Slack field may only be unknown because Slack's field list hasn't been read yet: keep those until it has.
    const gone = (k: string) => {
      const { accountId, fieldId } = splitPendingKey(k)
      return !accounts.some((a) => a.id === accountId) || (!fieldById.has(fieldId) && customFields.length > 0)
    }
    edits.forget([...edits.pending.keys()].filter((k) => !live.has(k) && gone(k)))
  }, [reviewRows, edits, customFields, accounts, fieldById])
  const invalidEdits = reviewRows.filter((r) => r.problem).length
  // The grid marks a cell invalid for the same reasons the review does (a Slack link's halves included).
  const gridCtx: CellContext = useMemo(
    () => ({ ...cellCtx, problems: new Map(reviewRows.filter((r) => r.problem).map((r) => [r.key, r.problem])) }),
    [cellCtx, reviewRows]
  )

  /** Apply the grid's edits (all but invalid ones), then offer Undo. */
  const applyEdits = async () => {
    setReviewOpen(false)
    const byAccount = new Map<string, [FieldDef, string][]>()
    for (const r of reviewRows) {
      if (r.problem) continue
      const { accountId, fieldId } = splitPendingKey(r.key)
      const list = byAccount.get(accountId) ?? []
      list.push([fieldById.get(fieldId)!, r.after])
      byAccount.set(accountId, list)
    }
    const items = [...byAccount].flatMap(([id, values]) => {
      const account = accounts.find((a) => a.id === id)
      return account ? [{ account, values }] : []
    })
    if (!items.length) return
    const result = await runWrites('Applying changes', items)
    if (!result) return busyToast()
    const applied = new Map(items.flatMap(({ account, values }) => values.map(([f, v]) => [pendingKey(account.id, f.id), v] as [string, string])))
    edits.forget(
      result.done.map((d) => pendingKey(d.account.id, d.field.id)),
      applied
    )
    const n = result.done.length
    const text = `${result.stopped ? 'Stopped. ' : ''}Applied ${plural(n, 'change')}${result.failed ? ` · ${result.failed} failed` : ''}`
    if (n === 0) return void toast.error(text)
    const undoItems = [...new Set(result.done.map((d) => d.account))].map((account) => ({
      account,
      values: result.done.filter((d) => d.account === account).map((d) => [d.field, d.before] as [FieldDef, string])
    }))
    ;(result.failed ? toast.error : toast.success)(text, {
      duration: 8000,
      action: {
        label: 'Undo',
        onClick: async () => {
          const back = await runWrites('Undoing changes', undoItems)
          if (!back) return busyToast()
          toast.success(`Changes undone on ${plural(back.done.length, 'field')}`)
        }
      }
    })
  }

  /** Edits from the grid (typing, paste, fill, clear) wait for Apply. */
  const onGridEdit = (edit: GridEdit) => {
    const n = edits.change(edit.values, (key) => {
      const { accountId, fieldId } = splitPendingKey(key)
      const a = accounts.find((x) => x.id === accountId)
      const f = fieldById.get(fieldId)
      return a && f ? fieldValue(a, f) : ''
    })
    if (!edit.verb) return
    const skipped = edit.skipped ? ` · ${edit.skipped} read-only` : ''
    if (n === 0 && !edit.skipped) return
    // While edits wait, the toolbar has its own Undo: the toast only offers one when that's gone (the edit put every value back).
    const undo = n > 0 && edits.count() === 0
    toast.success(`${edit.verb} ${plural(edit.values.size, 'cell')}${skipped}`, { action: undo ? { label: 'Undo', onClick: () => edits.undo() } : undefined })
  }

  const undoEdit = () => {
    if (!edits.undo()) toast.info('Nothing to undo')
  }
  const redoEdit = () => {
    if (!edits.redo()) toast.info('Nothing to redo')
  }
  const discardEdits = () => {
    const n = edits.discard()
    if (n) toast.success(`Discarded ${plural(n, 'change')}`, { action: { label: 'Undo', onClick: () => edits.undo() } })
  }

  /** Bulk edit stages its values as the grid's own edits: they show in the grid and wait for Apply. */
  const stageBulk = (field: FieldDef, plan: BulkPlan) => {
    onGridEdit({ values: new Map(plan.changes.map((c) => [pendingKey(c.account.id, field.id), c.next])), skipped: 0, verb: 'Added' })
  }
  const stagedValue = useCallback((accountId: string, fieldId: string) => edits.pending.get(pendingKey(accountId, fieldId)), [edits.pending])

  // ---------- views and template columns ----------
  const chooseView = (choice: ViewChoice) => app && setView(applyChoice(app.view, choice))

  const saveViewAs = (name: string) => {
    if (!app) return
    const id = newViewId()
    setView({ ...app.view, savedViews: [...app.view.savedViews, snapshot(app.view, id, name)], activeView: id })
    toast.success(`Saved “${name}”`)
  }

  const saveViewOver = (choice: ViewChoice) => {
    if (!app || !choice.saved) return
    setView({ ...app.view, savedViews: app.view.savedViews.map((s) => (s.id === choice.id ? snapshot(app.view, s.id, s.name) : s)) })
    toast.success(`Saved “${choice.name}”`)
  }

  const showViewMenu = async (choice: ViewChoice) => {
    if (!app || !choice.saved) return
    const items = [
      { id: 'rename', label: 'Rename…' },
      { id: 'update', label: 'Save Current Layout to This View' },
      { type: 'separator' as const },
      { id: 'delete', label: 'Delete View' }
    ]
    const pick = await window.ham.ui.contextMenu(items)
    if (pick === 'rename') setNameDialog({ kind: 'rename-view', id: choice.id, name: choice.name })
    else if (pick === 'update') saveViewOver(choice)
    else if (pick === 'delete') {
      const before = app.view.savedViews
      setView({ ...app.view, savedViews: before.filter((s) => s.id !== choice.id), activeView: app.view.activeView === choice.id ? 'all' : app.view.activeView })
      toast.success(`Deleted “${choice.name}”`, {
        action: {
          label: 'Undo',
          onClick: async () => {
            const { view } = await window.ham.getState()
            setView({ ...view, savedViews: before })
          }
        }
      })
    }
  }

  const saveTemplateColumn = (column: TemplateColumn | null, value: { name: string; tpl: string }) => {
    if (!app) return
    setTplDialog(null)
    if (column) {
      setView({ ...app.view, tplColumns: app.view.tplColumns.map((c) => (c.id === column.id ? { ...c, ...value } : c)) })
    } else {
      const id = newViewId()
      setView({ ...app.view, tplColumns: [...app.view.tplColumns, { id, ...value }], columns: [...app.view.columns, `t:${id}`] })
    }
  }

  const deleteTemplateColumn = (column: TemplateColumn) => {
    if (!app) return
    setTplDialog(null)
    const id = `t:${column.id}`
    setView({
      ...app.view,
      tplColumns: app.view.tplColumns.filter((c) => c.id !== column.id),
      columns: app.view.columns.filter((c) => c !== id),
      // Saved views drop it too, or the active one would look edited for good.
      savedViews: app.view.savedViews.map((s) => (s.columns.includes(id) ? { ...s, columns: s.columns.filter((c) => c !== id) } : s))
    })
  }

  const openShortcuts = () => setSheet({ kind: 'settings', section: 'shortcuts' })

  const onPalette = (action: PaletteAction) => {
    switch (action) {
      case 'add':
        return setSheet({ kind: 'add', mode: 'one' })
      case 'paste':
        return setSheet({ kind: 'add', mode: 'paste' })
      case 'inbox':
        return setSheet({ kind: 'add', mode: 'inbox' })
      case 'settings':
        return setSheet({ kind: 'settings' })
      case 'link-inbox':
        return setSheet({ kind: 'settings', section: 'inbox' })
      case 'select-all':
        return pickAll()
      case 'new-group':
        return setSheet({ kind: 'new-group', ids: [...currentSelection()] })
      case 'new-tag':
        return setSheet({ kind: 'tag', tag: null, ids: [...currentSelection()] })
      case 'filter':
        return setFilterOpen(true)
      case 'export':
        return void exportAccounts(null)
      case 'import':
        return void importAccounts()
    }
  }

  // Menu commands and shortcuts. Kept in a ref so the listener sees fresh state.
  menuRef.current = (command: MenuCommand) => {
    if (command.type === 'show-account') return setShowId(command.id)
    // Nothing opens or changes behind the Slack tokens dialog.
    if (approving) return
    if (command.type === 'open-palette') {
      if (sheet === null && confirmSignOut === null && discard === null) setPaletteOpen((o) => !o)
      return
    }
    if (command.type === 'add-account') {
      setPaletteOpen(false)
      return setSheet({ kind: 'add', mode: 'one' })
    }
    if (command.type === 'open-settings') {
      setPaletteOpen(false)
      return setSheet({ kind: 'settings' })
    }
    if (command.type === 'show-shortcuts') {
      setPaletteOpen(false)
      return openShortcuts()
    }
    if (command.type === 'select-all') {
      // In a text field ⌘A selects its text; elsewhere it selects every account.
      if (isEditable(document.activeElement) && !document.activeElement?.classList.contains('grid-sink')) return void document.execCommand('selectAll')
      if (!overlayOpen) pickAll()
      return
    }
    if (command.type === 'filter') {
      if (!overlayOpen || filterOpen) setFilterOpen((o) => !o)
      return
    }
    if (command.type === 'undo' || command.type === 'redo') {
      // A key press the grid or a text field handles never reaches the menu, so this is a menu click or a
      // shortcut nothing else took (on macOS, every ⌘Z: the menu gets it first).
      const el = document.activeElement
      if (isEditable(el) && !el?.classList.contains('grid-sink')) return void document.execCommand(command.type)
      if (overlayOpen) return
      if (command.type === 'undo') undoEdit()
      else redoEdit()
      return
    }
    if (overlayOpen) return
    switch (command.type) {
      case 'save':
        if (reviewRows.length > 0 && !(formRef.current?.isDirty() || slackRef.current?.isDirty())) setReviewOpen(true)
        else {
          formRef.current?.save()
          slackRef.current?.save()
        }
        break
      case 'refresh':
        void refresh()
        break
      case 'toggle-tab': {
        const a = selected ?? accounts.find((x) => x.id === cursorRow.current)
        if (a) openHca(a)
        break
      }
      case 'toggle-panel':
        togglePanel()
        break
      case 'select-index': {
        const target = viewModel.order[command.index]
        if (target) select(target)
        break
      }

      case 'deselect-all':
        clearSelection()
        break
      case 'toggle-pin': {
        const list = targets()
        setPinned(list, !list.every((a) => a.pinned))
        break
      }
      case 'move':
        move(command.direction)
        break
      case 'new-group':
        setSheet({ kind: 'new-group', ids: [...currentSelection()] })
        break
      case 'new-tag':
        setSheet({ kind: 'tag', tag: null, ids: [...currentSelection()] })
        break
      case 'sign-out':
        confirmRemove(targets())
        break
      case 'slack-sign-out-all':
        askSignOutSlackAll()
        break
      case 'export-accounts':
        void exportAccounts(null)
        break
      case 'import-accounts':
        void importAccounts()
        break
    }
  }

  /** The account a bare key acts on: the cursor's while accounts are selected (ticks or a cell range), else the open one (or the cursor's). */
  const keyAccount = () => {
    const atCursor = accounts.find((x) => x.id === cursorRow.current)
    return bulkMode ? atCursor : (selected ?? atCursor)
  }

  /** With no panel open the grid holds the keyboard: put focus back there (a toolbar button that just went away would leave it on the page). */
  const refocusGrid = () => {
    if (!bulkMode && !selected) document.querySelector<HTMLElement>('.grid-sink')?.focus({ preventScroll: true })
  }

  /** Go to an account by key: while accounts are selected or no panel is open only the grid cursor moves (so X can tick it), otherwise it opens. */
  const goTo = (id: string) => {
    if (bulkMode || !selected) {
      cursorRow.current = id
      setCursorTo({ id })
    } else if (id !== selected?.id) select(id)
  }

  /**
   * ⌃1–9 on macOS and Alt+1–9 elsewhere switch views, in the Views menu's order (⌘1–9 / Ctrl+1–9 open accounts).
   * Bare keys outside the grid and text fields (in the grid, letters start editing and the arrows move the cursor):
   * ↑/↓ and J/K go to the previous or next account, G / ⇧G (Home/End) to the first or last; with no panel open they move
   * the grid cursor instead, and the arrows hand the keyboard back to the grid. A and S open Hack Club Auth
   * and Slack; C copies emails, E edits the local name, X ticks the account; / searches and ? shows the shortcuts.
   */
  const accountKey = (e: KeyboardEvent, inGrid: boolean | undefined): boolean => {
    if (e.defaultPrevented || overlayOpen) return false
    const digit = /^Digit([1-9])$/.exec(e.code)
    if (digit && !e.shiftKey && !e.metaKey && (mac ? e.ctrlKey && !e.altKey : e.altKey && !e.ctrlKey)) {
      e.preventDefault()
      const choice = app && viewChoices(app.view)[Number(digit[1]) - 1]
      if (choice) chooseView(choice)
      return true
    }
    if (inGrid || e.metaKey || e.ctrlKey || e.altKey) return false
    const el = document.activeElement
    if (isEditable(el) || el?.closest('select, [role="menu"], [role="listbox"], [role="tablist"], [role="radiogroup"], [role="slider"], [role="separator"], [role="dialog"]')) return false
    if (!bulkMode && !selected && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault()
      setGridArrow({ key: e.key, shift: e.shiftKey })
      return true
    }
    // Layouts differ on whether / and ? need Shift, so those two ignore it.
    if (e.key === '/' || e.key === '?') {
      e.preventDefault()
      if (e.key === '/') setPaletteOpen(true)
      else openShortcuts()
      return true
    }
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
    const order = viewModel.order
    const last = order.length - 1
    // ⇧G is the only bare key that takes Shift.
    const jump = key === 'g' ? (e.shiftKey ? last : 0) : e.shiftKey ? null : key === 'Home' ? 0 : key === 'End' ? last : null
    const step = e.shiftKey ? 0 : key === 'ArrowDown' || key === 'j' ? 1 : key === 'ArrowUp' || key === 'k' ? -1 : 0
    if (jump !== null || step) {
      e.preventDefault()
      if (order.length === 0) return true
      const from = (bulkMode ? cursorRow.current : (selected?.id ?? cursorRow.current)) ?? ''
      const i = order.indexOf(from)
      let next = jump ?? (i < 0 ? (step > 0 ? 0 : last) : Math.min(last, Math.max(0, i + step)))
      // An account in a collapsed section isn't in `order`: step to the nearest shown one past it.
      const hidden = jump === null && i < 0 ? viewModel.visible.indexOf(from) : -1
      if (hidden >= 0) {
        const at = (id: string) => viewModel.visible.indexOf(id)
        const found = step > 0 ? order.findIndex((id) => at(id) > hidden) : order.findLastIndex((id) => at(id) < hidden)
        next = found >= 0 ? found : step > 0 ? last : 0
      }
      goTo(order[next])
      return true
    }
    if (e.shiftKey || e.repeat || !['a', 's', 'c', 'e', 'x'].includes(key)) return false
    e.preventDefault()
    if (key === 'c') {
      const list = targets()
      if (list.length > 0) void window.ham.copyText(list.map((a) => a.email).join('\n')).then(() => toast.success(list.length > 1 ? `Copied ${list.length} emails` : 'Copied'))
      return true
    }
    const a = keyAccount()
    if (!a) return true
    if (key === 'a') openHca(a)
    else if (key === 'e') setSheet({ kind: 'local-name', account: a })
    else if (key === 'x') togglePick(a.id, false)
    else if (a.status !== 'signed-in') toast.info('Sign in to open Slack')
    else launchSlack(a)
    return true
  }

  // Esc reverts unsaved profile changes, or closes the panel.
  // ⌘A / ⇧⌘A also live here so they work wherever the menu accelerator doesn't fire.
  const onKey = useStableCallback((e: KeyboardEvent) => {
    const inGrid = document.activeElement?.classList.contains('grid-sink')
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'a') {
      if (overlayOpen || (isEditable(document.activeElement) && !inGrid)) return
      e.preventDefault()
      if (e.shiftKey) setPicked(new Set())
      else pickAll()
      return
    }
    if (accountKey(e, inGrid)) return
    if (e.key !== 'Escape' || e.defaultPrevented || overlayOpen) return
    const reverted = [formRef.current?.revert(), slackRef.current?.revert()].some(Boolean)
    if (reverted) return void toast.success('Changes reverted')
    // Esc keeps a selection of accounts (⇧⌘A clears it), and closes the panel from the grid.
    if (picked.size === 0 && selected && (inGrid || !isEditable(document.activeElement))) closePanel()
  })
  useEffect(() => {
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onKey])

  if (!app) return <div className="app" />

  const view = app.view
  // The selection the bulk panel works on: ticked accounts, or the rows a cell range covers.
  const selectionIds = picked.size > 0 ? picked : new Set(rangeRows)
  // In the grid's order, top to bottom (ticked accounts it doesn't show go last).
  const gridAt = new Map(viewModel.visible.map((id, i) => [id, i]))
  const pickedAccounts = accounts
    .filter((a) => selectionIds.has(a.id))
    .sort((x, y) => (gridAt.get(x.id) ?? gridAt.size) - (gridAt.get(y.id) ?? gridAt.size))
  const attention = accounts.filter(needsAttention).length
  const showPanel = bulkMode || !!selected
  // A drag can't outlive the panel.
  if (!showPanel && livePanel !== null) setLivePanel(null)
  const panelSize =
    livePanel ?? clampPanel(view.panel, view.panel === 'right' ? view.panelWidth : view.panelHeight || Math.round(window.innerHeight * PANEL_HEIGHT_SHARE))

  const filteredEmpty = accounts.length > 0 && viewModel.filtering && viewModel.visible.length === 0
  const empty =
    accounts.length === 0 ? (
      <div className="empty">
        <div className="glyph">
          <UserPlus size={30} strokeWidth={1.8} aria-hidden />
        </div>
        <h1>No accounts yet</h1>
        <button className="btn btn-primary" onClick={() => setSheet({ kind: 'add', mode: 'one' })}>
          Add accounts
        </button>
      </div>
    ) : filteredEmpty ? (
      <div className="empty">
        <div className="glyph">
          <ListFilter size={30} strokeWidth={1.8} aria-hidden />
        </div>
        <h1>No matching accounts</h1>
        <button className="btn btn-primary" onClick={() => setFilter(EMPTY_FILTER)}>
          Clear filter
        </button>
      </div>
    ) : null

  // The open account's tags: under the header on the right, in it along the bottom.
  const bottom = view.panel === 'bottom'
  const tagList =
    selected && !(pending && tagsOf(selected).length === 0) ? (
      <div className="tag-list" aria-label="Tags" role="group">
        {tagsOf(selected).map((t) => (
          <button key={t.id} className="tag-chip" aria-haspopup="menu" onClick={() => void showChipMenu(selected, t)}>
            <TagDot tag={t} />
            {t.name}
          </button>
        ))}
        {!pending && (
          <button
            className={`tag-chip add${tagsOf(selected).length ? ' icon-only' : ''}`}
            aria-haspopup="menu"
            aria-label="Add tag"
            onClick={() => void showTagPicker([selected])}
          >
            {tagsOf(selected).length ? <Plus size={12} aria-hidden /> : <Tag size={11} aria-hidden />}
            {!tagsOf(selected).length && 'Add tag'}
          </button>
        )}
      </div>
    ) : null

  // A pending account's grid status pill, beside its email in the header.
  const statusPill = selected && pending ? <StatusChip label={badgeFor(selected, inboxOn)?.label ?? statusLabel(selected)} /> : null

  const panel = bulkMode ? (
    <div className="panel-body">
      <BulkPanel
        picked={pickedAccounts}
        busy={bulk.progress !== null}
        onClear={clearSelection}
        onPin={(pinned) => setPinned(pickedAccounts, pinned)}
        onGroup={() => void showGroupPicker(pickedAccounts)}
        tags={tags}
        onTags={() => void showTagPicker(pickedAccounts)}
        onSignInAgain={() => {
          const ids = pickedAccounts.filter((a) => a.status === 'signed-out').map((a) => a.id)
          void window.ham.accounts.signInAgain(ids)
          toast.info(`Signing in ${ids.length} ${ids.length === 1 ? 'account' : 'accounts'} again`)
        }}
        onSignOut={() => confirmRemove(pickedAccounts)}
        onStage={stageBulk}
        staged={stagedValue}
        fields={allFieldDefs}
        customFields={customFields}
        rangeField={picked.size === 0 ? columns.find((c) => c.id === rangeCol)?.field : undefined}
      />
    </div>
  ) : selected ? (
    <>
      <header className="panel-header">
        <Avatar account={selected} size={bottom ? 24 : 34} />
        <div className="who">
          {selected.fresh && pending ? (
            <div className="who-line">
              <h1 className="selectable">{selected.email}</h1>
              {statusPill}
            </div>
          ) : (
            <>
              <h1 className="selectable">{bestName(selected)}</h1>
              {pending ? (
                <div className="who-line">
                  <span className="email selectable">{selected.email}</span>
                  {statusPill}
                </div>
              ) : (
                <span className="email selectable">{selected.email}</span>
              )}
            </>
          )}
        </div>
        {/* Along the bottom, one row: the tags sit in the header. */}
        {bottom && tagList}
        <div className="panel-actions">
          {signedIn && (
            <button className="icon-btn" aria-label="Refresh" title={`Refresh (${mod}R)`} onClick={() => void refresh()} disabled={refreshing}>
              <RotateCw size={15} aria-hidden className={refreshing ? 'spin' : undefined} />
            </button>
          )}
          {/* Everything else for the account (Slack tokens among it), as on a right-click. */}
          <button className="icon-btn" aria-label="More actions" title="More actions" aria-haspopup="menu" onClick={() => void showContextMenu(selected, false, true)}>
            <MoreHorizontal size={15} aria-hidden />
          </button>
          <button className="icon-btn" aria-label="Close panel" title="Close (Esc)" onClick={closePanel}>
            <X size={15} aria-hidden />
          </button>
        </div>
      </header>
      {!bottom && tagList && <div className="panel-sub">{tagList}</div>}
      {/* Once the cards scroll under the header, the header gets a divider (a class on the panel, so scrolling doesn't re-render). */}
      <div className="panel-body" onScroll={(e) => e.currentTarget.parentElement?.classList.toggle('scrolled', e.currentTarget.scrollTop > 0)}>
        {pending ? (
          <PendingPane
            account={selected}
            inbox={app.inbox}
            onOpenSettings={() => setSheet({ kind: 'settings', section: 'inbox' })}
          />
        ) : (
          <>
            {/* Along the bottom, the cards flow into columns: short ones stack. */}
            <div className="panel-cards">
              <ProfileForm ref={formRef} account={selected} onSaved={onSaved} />
              <div className="panel-stack">
                <SlackProfileCard
                  // One form per account: a save that finishes after switching can't touch another account's form.
                  key={selected.id}
                  ref={slackRef}
                  account={selected}
                  custom={customFields}
                  accounts={accounts}
                  onSignIn={() => askSignInSlack([selected])}
                  onOpenSlack={() => launchSlack(selected)}
                  onSaved={(text, kind) => (kind === 'success' ? toast.success(text) : toast.error(text))}
                />
                <LocalNameCard account={selected} />
              </div>
              <SessionCard account={selected} onSignInAgain={() => void window.ham.accounts.restart(selected.id)} />
            </div>
          </>
        )}
      </div>
      <footer className="panel-footer" aria-label="Account actions">
        {signedIn && (
          <>
            {/* The two places the account opens in its own window. */}
            <button className="btn btn-small" onClick={() => launchSlack(selected)} title={`Open Slack (${shortcutText('slack', mac)})`}>
              <MessageSquare size={12} aria-hidden />
              Slack
              <ExternalLink size={11} aria-hidden className="muted" />
            </button>
            <button className="btn btn-small" onClick={() => openHca(selected)} title={`Open Hack Club Auth (${shortcutText('hca', mac)})`}>
              <ShieldCheck size={12} aria-hidden />
              Hack Club Auth
              <ExternalLink size={11} aria-hidden className="muted" />
            </button>
          </>
        )}
        <span className="spacer" />
        {/* A new account has no session yet, so it's removed (after the confirm); signing in again is only cancelled. */}
        {pending && !selected.fresh ? (
          <button className="btn btn-small" onClick={() => void remove(selected)}>
            Cancel
          </button>
        ) : (
          <button className="btn btn-small btn-danger" onClick={() => confirmRemove([selected])}>
            <Trash2 size={12} aria-hidden />
            Remove…
          </button>
        )}
      </footer>
    </>
  ) : null

  return (
    <div className={`app panel-${view.panel}`}>
      <Toolbar
        view={view}
        accounts={accounts}
        tags={tags}
        knownTags={knownTags}
        attention={attention}
        shown={viewModel.visible.length}
        filtering={viewModel.filtering}
        filteredEmpty={filteredEmpty}
        filterOpen={filterOpen}
        onFilterOpen={setFilterOpen}
        onFilter={setFilter}
        onTagMenu={(t) => void showTagMenu(t)}
        onView={setView}
        onChooseView={chooseView}
        onSaveNewView={() => setNameDialog({ kind: 'save-view' })}
        onSaveOverView={saveViewOver}
        onViewMenu={(c) => void showViewMenu(c)}
        columns={columnsAll}
        shownColumns={columns}
        onAddTemplate={() => setTplDialog({ column: null })}
        onEditTemplate={(c) => c.template && setTplDialog({ column: c.template })}
        pending={reviewRows.length}
        invalid={invalidEdits}
        onUndo={() => {
          undoEdit()
          // Only once the last edit is undone: until then the button stays, for another press.
          if (edits.count() === 0) refocusGrid()
        }}
        onShowError={() => setShowError((n) => n + 1)}
        onDiscard={() => {
          discardEdits()
          refocusGrid()
        }}
        onApply={() => setReviewOpen(true)}
        progress={bulk.progress}
        onCancelProgress={bulk.cancel}
        mod={mod}
        undoKey={shortcutText('undo', mac)}
        filterKey={shortcutText('filter', mac)}
        onOpenPalette={() => setPaletteOpen(true)}
        onAdd={() => setSheet({ kind: 'add', mode: 'one' })}
        demo={app.info.mock}
        settings={
          <QuickSettings app={app} onView={setView} onShortcuts={openShortcuts} onAllSettings={() => setSheet({ kind: 'settings' })}>
            <button className="icon-btn" aria-label="Settings" title={`Settings (${shortcutText('settings', mac)})`}>
              <Settings size={15} aria-hidden />
            </button>
          </QuickSettings>
        }
      />

      {app.update && (
        <div className="banner info update-banner">
          <span className="text">
            <strong>HAM {app.update.version} is out</strong>
          </span>
          <button className="btn btn-small" onClick={() => void window.ham.dismissUpdate()}>
            Later
          </button>
          <button className="btn btn-primary btn-small" onClick={() => void window.ham.openExternal(app.update!.url)}>
            Download
          </button>
        </div>
      )}

      <div className="workspace">
        <div className="grid-area">
          <AccountGrid
            groups={viewModel.groups}
            order={viewModel.order}
            filtering={viewModel.filtering}
            draggable={viewModel.draggable}
            columns={columns}
            view={view}
            ctx={gridCtx}
            tags={tags}
            inboxOn={inboxOn}
            selectedId={bulkMode ? null : (selected?.id ?? null)}
            picked={picked}
            rangeIsSelection={picked.size === 0 && rangeRows.length > 1}
            initialRow={selected?.id ?? cursorRow.current}
            cursorTo={cursorTo}
            arrowKey={gridArrow}
            onOpen={select}
            onCursorRow={onCursorRow}
            onTogglePanel={(id) => togglePanel(id)}
            onTogglePick={togglePick}
            onEdit={onGridEdit}
            onUndo={undoEdit}
            onRedo={redoEdit}
            onReadOnly={(why) => toast.info(why)}
            onCopied={(n) => toast.success(`Copied ${plural(n, 'cell')}`)}
            onContextMenu={(a, inRange) => void showContextMenu(a, inRange)}
            onGroupMenu={(g) => void showGroupMenu(g)}
            onHeaderMenu={(c) => void showHeaderMenu(c)}
            onView={(v) => {
              // Sorting from a header leaves your own order: say so, with a way back.
              if (view.sortBy === 'manual' && v.sortBy !== 'manual')
                toast.info('Sorted by a column', {
                  // From the view as it is then (columns may have moved since).
                  action: { label: 'Use my order', onClick: () => appRef.current && setView({ ...appRef.current.view, sortBy: 'manual', sortDir: 'asc' }) }
                })
              setView(v)
            }}
            onReorder={reorder}
            onToggleAll={() => (viewModel.order.length > 0 && viewModel.order.every((id) => picked.has(id)) ? clearSelection() : changePicked(() => setPicked(new Set(viewModel.order))))}
            onRangeToPicks={(ids) => {
              // Rows moved (a pin, a re-sort): the range's accounts stay selected, as ticks.
              // A range still waiting on the discard prompt becomes ticks only if the edits are discarded.
              const run = () => {
                setPicked(new Set(ids))
                setRangeRows([])
              }
              if (picked.size > 0 || rangeRows.length > 1) run()
              else changePicked(run)
            }}
            onRangeRows={(ids, col) => {
              const apply = () => {
                setRangeRows(ids)
                setRangeCol(col)
              }
              // Several rows replace the open account's forms with the bulk editor: ask first if they have edits.
              if (ids.length > 1 && picked.size === 0 && rangeRows.length < 2) leaveProfile(apply)
              else apply()
            }}
            collapse={collapse}
            showError={showError}
            onErrorHidden={() => setReviewOpen(true)}
            onClearSelection={clearSelection}
            empty={empty}
          />
        </div>
        {showPanel && (
          <PanelSplitter
            side={view.panel}
            size={panelSize}
            onLive={setLivePanel}
            onSize={(n) => setView(view.panel === 'right' ? { ...view, panelWidth: n } : { ...view, panelHeight: n })}
            onReset={() => setView({ ...view, panelWidth: DEFAULT_VIEW.panelWidth, panelHeight: DEFAULT_VIEW.panelHeight })}
          />
        )}
        {showPanel && (
          <aside
            className={`panel${bulkMode ? ' bulk' : ''}`}
            aria-label={bulkMode ? 'Bulk edit' : 'Account'}
            style={view.panel === 'right' ? { width: panelSize } : { height: panelSize }}
          >
            {panel}
          </aside>
        )}
      </div>

      <Toaster position="bottom-center" theme={app.theme} closeButton={false} duration={3200} />

      <DialogSlot>
        {app.mcp.pending[0] && !app.mcp.approvalWindow && (
          <McpApprovalDialog
            key={app.mcp.pending[0].id}
            request={app.mcp.pending[0]}
            account={app.accounts.find((a) => a.id === app.mcp.pending[0].accountId)}
            lock={app.lock}
            more={app.mcp.pending.length - 1}
          />
        )}
      </DialogSlot>

      <DialogSlot>
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          accounts={accounts}
          tags={tags}
          selectedId={selected?.id ?? null}
          mac={mac}
          inboxOn={inboxOn}
          onSelectAccount={select}
          onAction={onPalette}
        />
      </DialogSlot>

      <DialogSlot>
        <AppSheets
          latch={sheetLatch}
          app={app}
          inboxOn={inboxOn}
          onSheet={setSheet}
          onView={setView}
          onAddEmails={(emails) => void addEmails(emails)}
          onCreateGroup={(name, ids) => void createGroup(name, ids)}
          onSaveTag={(tag, ids, name, color) => void saveTag(tag, ids, name, color)}
          onImport={confirmImport}
        />
      </DialogSlot>
      <DialogSlot>
        <ReviewChangesDialog
          open={reviewOpen}
          rows={reviewRows}
          onApply={() => void applyEdits()}
          onClose={() => setReviewOpen(false)}
          onCloseAutoFocus={(e) => {
            // Not back to Apply, which goes away once the changes are in.
            if (bulkMode || selected) return
            e.preventDefault()
            refocusGrid()
          }}
        />
      </DialogSlot>
      <DialogSlot>
        {nameLatch.value && (
          <GroupNameDialog
            key={nameLatch.n}
            open={nameLatch.open}
            initial={nameLatch.value.kind === 'rename-view' ? nameLatch.value.name : ''}
            count={0}
            title={nameLatch.value.kind === 'rename-view' ? 'Rename view' : 'Save view'}
            submitLabel={nameLatch.value.kind === 'rename-view' ? 'Rename' : 'Save'}
            onClose={() => setNameDialog(null)}
            onSubmit={(name) => {
              const d = nameLatch.value!
              setNameDialog(null)
              if (d.kind === 'save-view') saveViewAs(name)
              else setView({ ...view, savedViews: view.savedViews.map((s) => (s.id === d.id ? { ...s, name } : s)) })
            }}
          />
        )}
      </DialogSlot>
      <DialogSlot>
        {tplLatch.value && (
          <TemplateColumnDialog
            key={tplLatch.n}
            open={tplLatch.open}
            column={tplLatch.value.column}
            accounts={accounts}
            custom={customFields}
            onClose={() => setTplDialog(null)}
            onSave={(v) => saveTemplateColumn(tplLatch.value!.column, v)}
            onDelete={() => tplLatch.value!.column && deleteTemplateColumn(tplLatch.value!.column)}
          />
        )}
      </DialogSlot>
      <DialogSlot>
        {signOutLatch.value && (
          <SignOutDialog
            key={signOutLatch.n}
            open={signOutLatch.open}
            accounts={signOutLatch.value}
            onCancel={() => setConfirmSignOut(null)}
            onConfirm={async () => {
              const list = signOutLatch.value!
              if (list.length === 1) return remove(list[0], true)
              // Many: close now and carry on in the background with a progress pill.
              setConfirmSignOut(null)
              void removeMany(list)
            }}
          />
        )}
      </DialogSlot>
      <DialogSlot>
        {slackLatch.value && (
          <SlackLaunchDialog
            key={slackLatch.n}
            open={slackLatch.open}
            account={slackLatch.value}
            onClose={() => setSlackConfirm(null)}
            onLaunch={(a) => void window.ham.accounts.launchSlack(a.id)}
          />
        )}
      </DialogSlot>
      <DialogSlot>
        {slackBulkLatch.value && (
          <SlackBulkDialog
            key={slackBulkLatch.n}
            open={slackBulkLatch.open}
            accounts={slackBulkLatch.value}
            onClose={() => setSlackBulkConfirm(null)}
            onSignIn={(list) => void signInSlackMany(list)}
          />
        )}
      </DialogSlot>
      <DialogSlot>
        {slackSignOutAllLatch.value && (
          <SlackSignOutAllDialog
            key={slackSignOutAllLatch.n}
            open={slackSignOutAllLatch.open}
            accounts={slackSignOutAllLatch.value}
            onClose={() => setSlackSignOutAll(null)}
            onSignOut={(list) => void signOutSlackMany(list)}
          />
        )}
      </DialogSlot>
      <DialogSlot>
        {discardLatch.value && (
          <DiscardDialog
            key={discardLatch.n}
            open={discardLatch.open}
            onCancel={() => {
              setDiscard(null)
              // A cell range that would have replaced the forms goes back to the cursor.
              setCollapse((n) => n + 1)
            }}
            onDiscard={() => {
              const next = discardLatch.value!
              setDiscard(null)
              next.run()
            }}
          />
        )}
      </DialogSlot>
    </div>
  )
}
