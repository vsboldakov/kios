import type { KeyEvent } from "@opentui/core"
import { createMemo, createSignal } from "solid-js"
import type { Cluster } from "../cluster/cluster"
import { isWorkload, resourceKinds } from "../resources"
import { currentTarget, listedItems } from "./selection"
import type { Session } from "./session"
import { matchSlash, slashItems, type SlashItem } from "./slash"

const submit = new Set(["return", "enter", "linefeed", "tab"])

export function createSlashMenu(input: {
  session: Session
  cluster: Cluster
  editing: () => boolean
  editActions: () => readonly { id: string; label: string }[]
  onEdit: (id: string) => void
}) {
  const [shown, setShown] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const [index, setIndex] = createSignal(0)

  const actions = createMemo(() => {
    const current = currentTarget(input.session, input.cluster)
    if (!current) return []
    const read = [
      { id: "describe", label: "Describe" },
      { id: "yaml", label: "YAML" },
      { id: "json", label: "JSON" },
    ]
    if (isWorkload(current.kindId)) read.push({ id: "logs", label: "Logs" })
    if (!input.editing()) return read
    return [...read, ...input.editActions()]
  })
  const resources = createMemo(() => {
    const id = input.session.activeId()
    if (!id) return []
    return listedItems(input.session, input.cluster, id).flatMap((object) => {
      const name = object.metadata?.name
      if (!name) return []
      return [{ name, namespace: object.metadata?.namespace ?? "" }]
    })
  })
  const kinds = createMemo(() => [...resourceKinds, ...input.cluster.extraKinds()])
  const items = createMemo(() =>
    slashItems({
      kinds: kinds(),
      actions: actions(),
      namespaces: input.cluster.namespaces(),
      resources: resources(),
      qualifyNames: input.cluster.namespace() === "",
      includeAll: !input.cluster.namespaceLocked(),
    }),
  )
  const matches = createMemo(() => matchSlash(items(), query()))

  const setFilter = (next: string) => {
    setQuery(next)
    setIndex(0)
  }

  const move = (delta: number) => {
    const count = matches().length
    if (count === 0) return
    const cursor = Math.min(index(), count - 1)
    setIndex((cursor + delta + count) % count)
  }

  const choose = (item: SlashItem) => {
    setShown(false)
    if (item.type === "kind") {
      input.session.openKind(item.value)
      return
    }
    if (item.type === "namespace") {
      const options = input.cluster.namespaceLocked() ? input.cluster.namespaces() : ["", ...input.cluster.namespaces()]
      input.session.setNamespaceFilter("")
      input.session.setNamespaceIndex(Math.max(0, options.indexOf(item.value)))
      input.cluster.setNamespace(item.value)
      return
    }
    if (item.type === "resource") {
      const kindId = input.session.activeId()
      if (!kindId) return
      const slashIndex = item.value.indexOf("/")
      const namespace = item.value.slice(0, slashIndex)
      const name = item.value.slice(slashIndex + 1)
      const found = listedItems(input.session, input.cluster, kindId).findIndex(
        (object) => object.metadata?.name === name && (object.metadata?.namespace ?? "") === namespace,
      )
      if (found < 0) return
      input.session.selectRow(kindId, found)
      return
    }
    if (item.value === "logs") {
      const current = currentTarget(input.session, input.cluster)
      if (!current) return
      input.session.openLogs(current.kindId, current.name, current.namespace)
      return
    }
    if (item.value === "describe" || item.value === "yaml" || item.value === "json") {
      const current = currentTarget(input.session, input.cluster)
      if (!current) return
      input.session.openDetail(current.kindId, current.name, current.namespace)
      if (item.value !== "describe") input.session.setDetailTab(item.value)
      return
    }
    input.onEdit(item.value)
  }

  const accept = () => {
    const all = matches()
    const item = all[Math.min(index(), all.length - 1)]
    if (item) choose(item)
  }

  const handleKey = (key: KeyEvent): boolean => {
    if (!shown()) {
      if (key.ctrl || key.meta || key.super || key.repeated || key.name !== "/") return false
      setQuery("")
      setIndex(0)
      setShown(true)
      return true
    }
    if (key.name === "escape") {
      setShown(false)
      return true
    }
    if (key.name === "up") {
      move(-1)
      return true
    }
    if (key.name === "down") {
      move(1)
      return true
    }
    if (key.name === "backspace") {
      if (!query()) {
        setShown(false)
        return true
      }
      setFilter(query().slice(0, -1))
      return true
    }
    if (submit.has(key.name)) {
      accept()
      return true
    }
    const char = key.name === "space" ? " " : key.name
    if (key.ctrl || key.meta || key.super || char.length !== 1 || char < " " || char > "~" || char === "/") return true
    setFilter(query() + char)
    return true
  }

  return { shown, query, index, matches, choose, close: () => setShown(false), handleKey }
}
