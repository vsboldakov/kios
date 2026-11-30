import { createHostClipboard, type ScrollBoxRenderable } from "@opentui/core"
import { onBlur, useKeyboard, useRenderer, useSelectionHandler } from "@opentui/solid"
import { Show, createEffect, createMemo, createSignal, on } from "solid-js"
import { ActionBar } from "./screen/action-bar"
import { ConfirmDialog } from "./screen/confirm-dialog"
import { CopiedToast } from "./screen/copied-toast"
import { LogView } from "./screen/log-view"
import { NamespaceList, filteredNamespaces, namespaceLabel, namespaceOptions } from "./screen/namespace-list"
import { ContainerList } from "./screen/container-list"
import { ResourceList } from "./screen/resource-list"
import { ResourceView } from "./screen/resource-view"
import { Sidebar } from "./screen/sidebar"
import { ListFilter } from "./screen/list-filter"
import { SlashMenu } from "./screen/slash-menu"
import { StatusBar } from "./screen/status-bar"
import { WorkspaceTabs } from "./screen/workspace-tabs"
import type { ResourceSnapshot } from "./cluster/cluster"
import { useCluster, useSession } from "./context"
import { createEditMode } from "./workspace/edit"
import { rowAfterFilter } from "./workspace/filter"
import { runKey } from "./workspace/input"
import { createSlashMenu } from "./workspace/slash-menu"
import { controlledKind, controllerOf, findKind, formatAge, kindIdFor, kubernetesKind, logContainerNames } from "./resources"
import { containerColumns } from "./workspace/containers"
import { currentTarget, listedItems, nextVisibleIndex, rowAt, visibleRows } from "./workspace/selection"
import { columnLetters } from "./workspace/sort"
import { splitBorder, theme } from "./screen/theme"

export function Shell(props: { edit?: boolean }) {
  const session = useSession()
  const cluster = useCluster()
  const renderer = useRenderer()
  const [filtering, setFiltering] = createSignal(false)
  const shifts = new Set<string>()
  const [shiftHeld, setShiftHeld] = createSignal(false)
  useKeyboard((key) => {
    if (key.name !== "leftshift" && key.name !== "rightshift") return
    if (key.eventType === "release") shifts.delete(key.name)
    else shifts.add(key.name)
    setShiftHeld(shifts.size > 0)
  }, { release: true })
  onBlur(() => {
    shifts.clear()
    setShiftHeld(false)
  })
  createEffect(
    on(
      () => [session.focus(), session.listToken()] as const,
      (next, prev) => {
        if (!prev) return
        const [focus, token] = next
        const [previousFocus, previousToken] = prev
        if (focus !== previousFocus || (focus === "list" && token !== previousToken)) setFiltering(false)
      },
      { defer: true },
    ),
  )
  const [copied, setCopied] = createSignal(0)
  let clipboard: ReturnType<typeof createHostClipboard> | undefined
  const copyText = (text: string) => {
    if (renderer.capabilities?.osc52_support === "supported") {
      try {
        renderer.copyToClipboardOSC52(text)
      } catch {
        // A refused write must not take down the session.
      }
    }
    try {
      clipboard ??= createHostClipboard()
      void clipboard.writeText(text).catch(() => {})
    } catch {
      // Host clipboard is unavailable in this process.
    }
  }
  useSelectionHandler((selection) => {
    // A plain click starts a zero-width selection. Word and line clicks still copy.
    if (selection.isStart && selection.behavior === "cell") return
    const text = selection.getSelectedText()
    if (!text) return
    copyText(text)
  })
  const edit = createEditMode({
    session,
    cluster,
    fixed: props.edit,
    suspend: () => renderer.suspend(),
    resume: () => renderer.resume(),
  })
  const activeKind = createMemo(() => {
    const id = session.activeId()
    return id ? findKind(id, cluster.extraKinds()) : undefined
  })
  const viewing = () => (session.focus() === "detail" ? session.detail() : null)
  const containerScope = () => (session.activeId() === "pods" ? session.containerScope() : null)
  const [detailText, setDetailText] = createSignal<string | null>(null)
  const [detailScrollBox, setDetailScrollBox] = createSignal<ScrollBoxRenderable | undefined>(undefined)
  const slash = createSlashMenu({ session, cluster, editing: edit.editing, editActions: edit.actions, onEdit: edit.run })
  createEffect(() => {
    if (viewing()) return
    setDetailText(null)
    setDetailScrollBox(undefined)
  })
  const mark = createMemo(() => {
    if (viewing()) return null
    const kind = activeKind()
    if (!kind) return null
    return listFreshness(cluster.snapshot(kind.id), cluster.now())
  })
  const summary = createMemo(() => {
    if (viewing()) return ""
    const visible = visibleRows(session, cluster)
    if (!visible) return ""
    if (visible.type === "containers") {
      const count = visible.shown.length
      return `${visible.query ? `${count}/${visible.rows.length}` : count} containers in ${visible.scope.name}`
    }
    const kind = activeKind()
    if (!kind) return ""
    const current = cluster.snapshot(kind.id)
    if (current.items.length === 0 && current.status !== "ready") return current.status
    const owner = session.activeTab()?.owner
    const shown = visible.query ? `${visible.shown.length}/${visible.rows.length}` : String(visible.shown.length)
    return owner ? `${shown} owned by ${owner.name}` : shown
  })
  const target = createMemo(() => currentTarget(session, cluster))

  const showOwner = () => {
    if (session.focus() !== "detail" && containerScope()) {
      session.closeContainers()
      return
    }
    const current = target()
    if (!current) return
    const owner = controllerOf(current.object)
    if (!owner) return
    const kindId = kindIdFor(owner.kind)
    if (!kindId) return
    const namespace = findKind(kindId, cluster.extraKinds())?.namespaced ? current.namespace : ""
    session.showController(kindId, owner.name, namespace)
    const index = listedItems(session, cluster, kindId).findIndex((item) => item.metadata?.name === owner.name && (item.metadata?.namespace ?? "") === namespace)
    if (index >= 0) session.selectRow(kindId, index)
  }

  const showControlled = () => {
    const current = target()
    if (!current) return
    if (current.kindId === "pods" && (session.focus() === "detail" || !session.containerScope())) {
      session.showContainers(current.name, current.namespace)
      return
    }
    if (session.containerScope()) return
    const kindId = controlledKind(current.kindId)
    const kind = kubernetesKind(current.kindId)
    if (!kindId || !kind) return
    session.showControlled(kindId, {
      uid: current.object.metadata?.uid ?? "",
      kind,
      name: current.name,
      namespace: current.namespace,
    })
  }

  createEffect(() => {
    const wanted = session.pick()
    if (!wanted || session.activeTab()?.id !== wanted.tabId || session.activeId() !== wanted.kindId) return
    const current = cluster.snapshot(wanted.kindId)
    if (current.status === "loading" && current.items.length === 0) return
    const index = listedItems(session, cluster, wanted.kindId).findIndex((item) => item.metadata?.name === wanted.name && (item.metadata?.namespace ?? "") === wanted.namespace)
    if (index < 0) return
    session.clearPick()
    session.selectRow(wanted.kindId, index)
  })

  const namespaceNames = () => filteredNamespaces(cluster.namespaceLocked(), cluster.namespaces(), session.namespaceFilter())

  const applyFilter = (next: string) => {
    const visible = visibleRows(session, cluster)
    const index = nextVisibleIndex(session, cluster, next)
    if (!visible || index == null) return
    if (visible.type === "containers") {
      session.setContainerFilter(next)
      session.setActiveRow(index)
      return
    }
    session.setFilter(next)
    session.setActiveRow(index)
  }

  const applyNamespaceFilter = (next: string) => {
    const names = namespaceOptions(cluster.namespaceLocked(), cluster.namespaces())
    const index = rowAfterFilter(names, session.namespaceIndex(), session.namespaceFilter(), next, namespaceLabel)
    session.setNamespaceFilter(next)
    session.setNamespaceIndex(index)
  }

  const columnForLetter = (letter: string): string | null => {
    const columns = containerScope() ? containerColumns : activeKind()?.columns
    if (!columns) return null
    const index = columnLetters(columns.map((column) => column.header)).indexOf(letter)
    return columns[index]?.id ?? null
  }

  const sortByColumn = (column: string) => {
    const visible = visibleRows(session, cluster)
    if (!visible) return
    if (visible.type === "containers") {
      const selected = rowAt(visible.shown, session.containerIndex())
      session.sortBy(column)
      const next = visibleRows(session, cluster)
      const found = selected && next?.type === "containers" ? next.shown.indexOf(selected) : -1
      if (found >= 0) session.setActiveRow(found)
      return
    }
    const id = session.activeId()
    if (!id) return
    const selected = rowAt(visible.shown, session.rowIndex(id))
    session.sortBy(column)
    const next = visibleRows(session, cluster)
    const found = selected && next?.type === "resources" ? next.shown.indexOf(selected) : -1
    if (found >= 0) session.setActiveRow(found)
  }

  useKeyboard((key) => {
    if (renderer.getSelection()?.getSelectedText()) renderer.clearSelection()
    // ConfirmDialog mounts later and owns this key. Stopping here would swallow it.
    if (edit.pending() || edit.prompt()) {
      edit.handleKey(key)
      return
    }
    // The focused input reads the key after this handler. stopPropagation would swallow it.
    if (filtering() && (session.focus() === "list" || session.focus() === "namespaces")) {
      if (!key.ctrl && !key.meta && !key.super && key.name === "escape") {
        if (session.focus() === "namespaces") applyNamespaceFilter("")
        if (session.focus() === "list") applyFilter("")
        setFiltering(false)
      }
      return
    }
    if (slash.handleKey(key)) {
      key.stopPropagation()
      return
    }
    if (key.name === "leftshift" || key.name === "rightshift") return
    if (session.focus() === "list" && shiftHeld() && !key.ctrl && !key.meta && !key.super && !key.repeated && key.name.length === 1) {
      const column = columnForLetter(key.name)
      if (column) sortByColumn(column)
      return
    }
    if (edit.handleKey(key)) return
    if (key.name === "f" && !key.ctrl && !key.meta && !key.super && (session.focus() === "list" || session.focus() === "namespaces")) key.preventDefault()
    if (key.name === "escape" && session.focus() === "namespaces" && session.namespaceFilter()) {
      applyNamespaceFilter("")
      return
    }
    if (key.name === "escape" && session.focus() === "list" && (containerScope() ? session.containerFilter() : session.filter())) {
      applyFilter("")
      return
    }
    runKey(key, {
      focus: session.focus,
      toggleFocus: () => {
        const main = session.detail() ? "detail" : "list"
        session.setFocus(session.focus() === main ? "sidebar" : main)
      },
      toggleNamespaces: () => {
        if (session.focus() === "namespaces") {
          session.setFocus("list")
          return
        }
        session.setNamespaceIndex(Math.max(0, namespaceNames().indexOf(cluster.namespace())))
        session.setFocus("namespaces")
      },
      closeNamespaces: () => session.setFocus("list"),
      moveNamespace: (delta) => {
        session.moveNamespace(delta, namespaceNames().length)
      },
      openNamespace: () => {
        const names = namespaceNames()
        if (names.length === 0) return
        cluster.setNamespace(names[Math.min(session.namespaceIndex(), names.length - 1)] ?? "")
        session.setFocus("list")
      },
      moveSidebar: session.moveSidebar,
      openSidebar: session.openSidebar,
      moveRow: (delta) => {
        session.moveRow(delta, visibleRows(session, cluster)?.shown.length ?? 0)
      },
      cycleTab: session.cycleTab,
      showOwner,
      showControlled,
      closeTab: () => session.closeTab(),
      openDetail: () => {
        if (session.focus() === "detail") {
          const current = session.detail()
          if (current) {
            session.openDetail(current.kindId, current.name, current.namespace)
            return
          }
        }
        const scope = containerScope()
        if (scope) {
          session.openDetail("pods", scope.name, scope.namespace)
          return
        }
        const id = session.activeId()
        if (!id) return
        const items = listedItems(session, cluster, id)
        const item = rowAt(items, session.rowIndex(id))
        const name = item?.metadata?.name
        if (!name) return
        session.openDetail(id, name, item.metadata?.namespace ?? "")
      },
      closeDetail: session.closeDetail,
      formatView: () => {
        const current = session.detail()
        return Boolean(current && !current.logs)
      },
      cycleDetail: session.cycleDetail,
      cycleLogContainer: (delta) => {
        const target = currentTarget(session, cluster)
        if (!target) return
        session.cycleLogContainer(delta, logContainerNames(target.kindId, target.object))
      },
      scrollDetail: (delta) => detailScrollBox()?.scrollBy(delta * 3),
      openNewTab: session.newTab,
      copyDetail: () => {
        const text = detailText()
        if (text == null) return
        copyText(text)
        setCopied((count) => count + 1)
      },
      openLogs: () => {
        const visible = visibleRows(session, cluster)
        if (visible?.type === "containers" && session.focus() === "list") {
          const selected = rowAt(visible.shown, session.containerIndex())
          session.openLogs("pods", visible.scope.name, visible.scope.namespace, selected?.name)
          return
        }
        const rows = visible?.type === "resources" ? visible.shown : []
        const target = session.logTarget(rows)
        if (target) session.openLogs(target.kindId, target.name, target.namespace)
      },
      toggleFollow: session.toggleFollow,
      togglePrevious: session.togglePrevious,
      startFilter: () => setFiltering(true),
    })
  })

  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.bg}>
      <box
        height={1}
        flexShrink={0}
        flexDirection="row"
        justifyContent="space-between"
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={theme.bg}
      >
        <box flexDirection="row" flexShrink={1}>
          <text fg={theme.primary} selectable={false}>
            kios
          </text>
          <text fg={theme.muted} selectable={false}>
            {`  ${cluster.contextName()}`}
          </text>
        </box>
        <Show when={props.edit === undefined}>
          <EditToggle on={edit.editing()} onToggle={edit.toggle} />
        </Show>
      </box>
      <box flexGrow={1} flexDirection="row" minHeight={0} backgroundColor={theme.bg}>
        <Sidebar />
        <box
          flexGrow={1}
          flexDirection="column"
          minWidth={0}
          minHeight={0}
          border={["left"]}
          borderColor={session.focus() === "list" || session.focus() === "detail" ? theme.primary : theme.border}
          customBorderChars={splitBorder}
          backgroundColor={theme.panel}
        >
          <box flexShrink={0} flexDirection="row" justifyContent="space-between" paddingRight={1}>
            <WorkspaceTabs />
            <text selectable={false}>
              <span style={{ fg: theme.muted }}>{summary()}</span>
              <span style={{ fg: mark()?.fg ?? theme.muted }}>{mark()?.text ?? ""}</span>
            </text>
          </box>
          <Show when={!viewing() && activeKind()}>
            <ListFilter
              query={containerScope() ? session.containerFilter() : session.filter()}
              editing={filtering() && session.focus() === "list"}
              onInput={applyFilter}
              onSubmit={() => setFiltering(false)}
              onEdit={() => {
                session.setFocus("list")
                setFiltering(true)
              }}
            />
          </Show>
          <Show
            when={viewing()}
            fallback={
              <Show when={activeKind()} keyed fallback={<EmptyMain />}>
                {(kind) => (
                  <Show when={containerScope()} fallback={<ResourceList kind={kind} letters={shiftHeld() && session.focus() === "list" && !filtering()} />}>
                    {(scope) => <ContainerList name={scope().name} namespace={scope().namespace} letters={shiftHeld() && session.focus() === "list" && !filtering()} />}
                  </Show>
                )}
              </Show>
            }
          >
            {(detail) => (
              <Show
                when={detail().logs}
                fallback={
                  <ResourceView
                    kindId={detail().kindId}
                    name={detail().name}
                    namespace={detail().namespace}
                    tab={detail().tab}
                    onContent={setDetailText}
                    onScrollBox={setDetailScrollBox}
                  />
                }
              >
                <LogView
                  kindId={detail().kindId}
                  name={detail().name}
                  namespace={detail().namespace}
                  onContent={setDetailText}
                  onScrollBox={setDetailScrollBox}
                />
              </Show>
            )}
          </Show>
        </box>
        <NamespaceList
          filtering={filtering() && session.focus() === "namespaces"}
          onFilter={applyNamespaceFilter}
          onSubmit={() => setFiltering(false)}
          onEdit={() => {
            session.setFocus("namespaces")
            setFiltering(true)
          }}
        />
      </box>
      <Show when={edit.editing() && edit.actions().length > 0}>
        <ActionBar
          actions={edit.actions()}
          notice={edit.notice()}
          busy={edit.busy()}
          prompt={edit.prompt()}
          onPrompt={edit.submitPrompt}
        />
      </Show>
      <StatusBar filtering={filtering()} toggleEdit={props.edit === undefined} />
      <SlashMenu
        shown={slash.shown}
        query={slash.query}
        index={slash.index}
        matches={slash.matches}
        choose={slash.choose}
        close={slash.close}
      />
      <Show when={edit.pending()}>
        {(item) => (
          <ConfirmDialog title={item().title} message={item().line} onConfirm={edit.accept} onCancel={edit.cancel} onCopy={copyText} />
        )}
      </Show>
      <Show when={copied()}>
        <CopiedToast pulse={copied()} onDismiss={() => setCopied(0)} />
      </Show>
    </box>
  )
}

function EditToggle(props: { on: boolean; onToggle: () => void }) {
  return (
    <box
      height={1}
      flexShrink={0}
      onMouseDown={(event) => {
        event.stopPropagation()
        props.onToggle()
      }}
    >
      <text selectable={false}>
        <span style={{ fg: theme.muted }}>e </span>
        <span style={{ fg: props.on ? theme.error : theme.fg }}>
          edit mode <b>{props.on ? "on" : "off"}</b>
        </span>
      </text>
    </box>
  )
}

export function listFreshness(snapshot: ResourceSnapshot, now: number): { text: string; fg: string } | null {
  if (snapshot.items.length === 0 && snapshot.status !== "ready") return null
  const updatedAt = snapshot.updatedAt
  const age = updatedAt == null ? "" : formatAge(new Date(updatedAt).toISOString(), now)
  if (snapshot.cached && age) return freshness(`cached ${age}`, theme.progress)
  if (snapshot.status === "error") return freshness("stale", theme.error)
  if (snapshot.live) return freshness("live", theme.dot)
  if (updatedAt == null) return null
  return freshness(age, now - updatedAt <= 30_000 ? theme.muted : theme.progress)
}

function freshness(text: string, fg: string) {
  return { text: `  ${text}`, fg }
}

function EmptyMain() {
  return (
    <box flexGrow={1} padding={1}>
      <text fg={theme.muted} selectable={false}>
        Select a kind from the sidebar
      </text>
    </box>
  )
}
