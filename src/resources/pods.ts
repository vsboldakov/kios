import { ageColumn, column, count, nameColumn, namespaceColumn, read } from "./columns"
import type { Cell, CellPart, Column, ContainerSpec, ContainerStatus, KubernetesObject } from "./types"

export interface PodContainer {
  name: string
  type: "init" | "sidecar" | "container" | "ephemeral"
  image: string
  status: string
  tone: NonNullable<Cell["tone"]>
  restarts: number
  cpu: string
  memory: string
}

export const podColumns: Column[] = [
  namespaceColumn,
  nameColumn,
  column("ready", "READY", 7, (object) => {
    const statuses = object.status?.containerStatuses ?? []
    return `${statuses.filter((item) => item.ready).length}/${object.spec?.containers?.length ?? statuses.length}`
  }),
  { id: "containers", header: "CONTAINERS", width: 11, cell: containerMarks },
  { id: "status", header: "STATUS", width: 12, cell: podPhase },
  column("restarts", "RESTARTS", 8, (object) => String(restartTotal(object))),
  ageColumn,
]

export function podContainers(object: KubernetesObject): PodContainer[] {
  return [
    ...containerRows(object.spec?.containers, object.status?.containerStatuses, "container"),
    ...containerRows(object.spec?.initContainers, object.status?.initContainerStatuses, "init"),
    ...containerRows(object.spec?.ephemeralContainers, object.status?.ephemeralContainerStatuses, "ephemeral"),
  ]
}

export function logContainerNames(kindId: string, object: KubernetesObject): string[] {
  const source = kindId === "pods" ? object : { spec: templateSpec(kindId, object) }
  return podContainers(source).flatMap((row) => (row.name ? [row.name] : []))
}

function listedContainers(spec: { name?: string }[] | undefined, statuses: ContainerStatus[] | undefined): (ContainerStatus | undefined)[] {
  const reported = statuses ?? []
  if (!spec?.length) return reported
  const byName = spec.some((item) => item.name) && reported.some((item) => item.name)
  if (!byName) return spec.map((_, index) => reported[index])
  return spec.map((item) => reported.find((status) => status.name === item.name))
}

function containerTone(status: ContainerStatus | undefined): NonNullable<Cell["tone"]> {
  const terminated = status?.state?.terminated
  if (terminated && (terminated.exitCode === 0 || terminated.reason === "Completed")) return "muted"
  if (status?.ready) return "ready"
  return "progress"
}

function containerMarks(object: KubernetesObject): Cell {
  const items = [
    ...listedContainers(object.spec?.containers, object.status?.containerStatuses),
    ...listedContainers(object.spec?.initContainers, object.status?.initContainerStatuses),
  ]
  if (items.length === 0) return { text: "" }
  const parts: CellPart[] = []
  for (const [index, item] of items.entries()) {
    if (index > 0) parts.push({ text: " " })
    const tone = containerTone(item)
    parts.push({ text: tone === "muted" ? "○" : "●", tone })
  }
  return { text: parts.map((part) => part.text).join(""), parts }
}

function containerState(status: ContainerStatus | undefined): { text: string; tone: NonNullable<Cell["tone"]> } {
  const terminated = status?.state?.terminated
  if (terminated) {
    const done = terminated.exitCode === 0 || terminated.reason === "Completed"
    return containerLabel(terminated.reason || (done ? "Completed" : "Error"), done ? "muted" : "progress")
  }
  if (status?.state?.waiting) return containerLabel(status.state.waiting.reason || "Waiting", "progress")
  if (status?.state?.running || status?.ready) return containerLabel("Running", status?.ready ? "ready" : "progress")
  return containerLabel("Pending", "muted")
}

function containerLabel(text: string, tone: NonNullable<Cell["tone"]>) {
  return { text, tone }
}

// shortcut: request/limit from the pod spec; switch to metrics-server when live usage is required
function resourcePair(resources: ContainerSpec["resources"], key: "cpu" | "memory"): string {
  const request = resources?.requests?.[key] ?? ""
  const limit = resources?.limits?.[key] ?? ""
  if (!request && !limit) return "-"
  return `${request || "-"}/${limit || "-"}`
}

function containerRows(
  spec: ContainerSpec[] | undefined,
  statuses: ContainerStatus[] | undefined,
  type: "init" | "container" | "ephemeral",
): PodContainer[] {
  const aligned = listedContainers(spec, statuses)
  const source = spec?.length ? spec : (statuses ?? [])
  return source.map((item, index) => {
    const status = spec?.length ? aligned[index] : statuses?.[index]
    const declared = spec?.[index]
    const state = containerState(status)
    return {
      name: item.name ?? status?.name ?? "",
      type: type === "init" && declared?.restartPolicy === "Always" ? "sidecar" : type,
      image: declared?.image ?? "",
      status: state.text,
      tone: state.tone,
      restarts: count(status?.restartCount),
      cpu: resourcePair(declared?.resources, "cpu"),
      memory: resourcePair(declared?.resources, "memory"),
    }
  })
}

function restartTotal(object: KubernetesObject): number {
  return [...(object.status?.initContainerStatuses ?? []), ...(object.status?.containerStatuses ?? [])].reduce(
    (sum, item) => sum + count(item.restartCount),
    0,
  )
}

function templateSpec(kindId: string, object: KubernetesObject): KubernetesObject["spec"] {
  const path = kindId === "cronjobs" ? ["jobTemplate", "spec", "template", "spec"] : ["template", "spec"]
  const nested = read(object.spec, ...path)
  if (!nested || typeof nested !== "object" || Array.isArray(nested)) return undefined
  const record = nested as Record<string, unknown>
  return {
    containers: containerSpecs(record.containers),
    initContainers: containerSpecs(record.initContainers),
    ephemeralContainers: containerSpecs(record.ephemeralContainers),
  }
}

function containerSpecs(value: unknown): ContainerSpec[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return []
    const name = "name" in item && typeof item.name === "string" ? item.name : ""
    return [{ name }]
  })
}

function podPhase(object: KubernetesObject): Cell {
  const text = podReason(object)
  if (text === "Running" || text === "Succeeded" || text === "Completed") return { text, tone: "ready" }
  return { text, tone: text ? "progress" : "muted" }
}

// kubectl's STATUS column: init progress, then the container reason, then the phase.
function podReason(object: KubernetesObject): string {
  const phase = object.status?.phase ?? ""
  let reason = object.status?.reason || phase
  if (scheduledReason(object) === "SchedulingGated") reason = "SchedulingGated"
  const initSpecs = object.spec?.initContainers ?? []
  let initializing = false
  for (const [index, container] of (object.status?.initContainerStatuses ?? []).entries()) {
    const spec = initSpec(initSpecs, container, index)
    const terminated = container.state?.terminated
    if (terminated?.exitCode === 0) continue
    if (spec?.restartPolicy === "Always" && container.started === true) continue
    reason = initReason(container, index, initSpecs.length)
    initializing = true
    break
  }
  if (!initializing || conditionStatus(object, "Initialized") === "True") {
    let running = false
    let errorReason = ""
    const statuses = object.status?.containerStatuses ?? []
    for (let index = statuses.length - 1; index >= 0; index--) {
      const container = statuses[index]
      if (!container) continue
      const waiting = container.state?.waiting?.reason
      const terminated = container.state?.terminated
      if (waiting) {
        reason = waiting
        continue
      }
      if (terminated) {
        reason = terminated.reason || exitReason(terminated.exitCode)
        if (terminated.exitCode !== 0) errorReason = reason
        continue
      }
      if (container.ready && container.state?.running) running = true
    }
    if (reason === "Completed" && running && conditionStatus(object, "Ready") === "True") reason = "Running"
    if (reason === "Completed" && errorReason) reason = errorReason
    if (reason === "Completed" && running) reason = "NotReady"
  }
  if (object.metadata?.deletionTimestamp && object.status?.reason === "NodeLost") return "Unknown"
  if (object.metadata?.deletionTimestamp && phase !== "Succeeded" && phase !== "Failed") return "Terminating"
  return reason
}

function scheduledReason(object: KubernetesObject): string {
  return object.status?.conditions?.find((condition) => condition.type === "PodScheduled")?.reason ?? ""
}

function conditionStatus(object: KubernetesObject, type: string): string {
  return object.status?.conditions?.find((condition) => condition.type === type)?.status ?? ""
}

function initSpec(specs: readonly ContainerSpec[], container: ContainerStatus, index: number): ContainerSpec | undefined {
  if (container.name) return specs.find((item) => item.name === container.name)
  return specs[index]
}

function initReason(container: ContainerStatus, index: number, total: number): string {
  const terminated = container.state?.terminated
  if (terminated) return `Init:${terminated.reason || exitReason(terminated.exitCode)}`
  const waiting = container.state?.waiting?.reason
  if (waiting && waiting !== "PodInitializing") return `Init:${waiting}`
  return `Init:${index}/${total}`
}

function exitReason(code: number | undefined): string {
  if (code === undefined) return "Error"
  return `ExitCode:${code}`
}
