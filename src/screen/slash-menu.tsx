import { RGBA } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { Show, createMemo } from "solid-js"
import { Keyed } from "./keyed"
import type { SlashItem } from "../workspace/slash"
import { theme } from "./theme"

// shortcut: 8 rows, raise it when the menu should show a longer page
const windowSize = 8

export function SlashMenu(props: {
  shown: () => boolean
  query: () => string
  index: () => number
  matches: () => SlashItem[]
  choose: (item: SlashItem) => void
  close: () => void
}) {
  const dimensions = useTerminalDimensions()
  const page = createMemo(() => {
    const all = props.matches()
    const count = all.length
    if (count === 0) return { cursor: 0, rows: [] as { item: SlashItem; index: number }[] }
    const cursor = Math.min(props.index(), count - 1)
    const start = Math.max(0, Math.min(cursor - windowSize + 1, count - windowSize))
    return {
      cursor,
      rows: all.slice(start, start + windowSize).map((item, offset) => ({ item, index: start + offset })),
    }
  })
  const panelWidth = () => Math.min(64, Math.max(36, dimensions().width - 4))
  const panelHeight = () => Math.min(dimensions().height - 2, Math.max(page().rows.length, 1) + 8)

  return (
    <Show when={props.shown()}>
      <box
        position="absolute"
        left={0}
        top={0}
        width={dimensions().width}
        height={dimensions().height}
        alignItems="center"
        paddingTop={Math.max(0, Math.floor((dimensions().height - panelHeight()) / 2))}
        backgroundColor={RGBA.fromInts(0, 0, 0, 150)}
        zIndex={2}
        onMouseUp={() => props.close()}
      >
        <box
          width={panelWidth()}
          height={panelHeight()}
          flexDirection="column"
          backgroundColor={theme.element}
          onMouseDown={(event) => event.stopPropagation()}
          onMouseUp={(event) => event.stopPropagation()}
        >
          <box height={1} />
          <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between" paddingLeft={2} paddingRight={2}>
            <text fg={theme.fg} selectable={false}>
              Commands
            </text>
            <text fg={theme.muted} selectable={false}>
              esc
            </text>
          </box>
          <box height={1} />
          <box height={1} flexShrink={0} paddingLeft={2} paddingRight={2}>
            <Show
              when={props.query()}
              fallback={
                <text selectable={false}>
                  <span style={{ bg: theme.primary, fg: theme.selected }}>S</span>
                  <span style={{ fg: theme.muted }}>earch</span>
                </text>
              }
            >
              <text selectable={false}>
                <span style={{ fg: theme.fg }}>{props.query()}</span>
                <span style={{ bg: theme.primary, fg: theme.selected }}> </span>
              </text>
            </Show>
          </box>
          <box height={1} />
          <Show
            when={page().rows.length > 0}
            fallback={
              <box height={1} paddingLeft={2}>
                <text fg={theme.muted} selectable={false}>
                  no matches
                </text>
              </box>
            }
          >
            <Keyed each={page().rows} by={(row) => `${row.item.type}:${row.item.value}`}>
              {(row) => (
                <SlashRow
                  item={row().item}
                  width={panelWidth()}
                  selected={row().index === page().cursor}
                  onPick={() => props.choose(row().item)}
                />
              )}
            </Keyed>
          </Show>
          <box height={1} />
          <box height={1} flexShrink={0} paddingLeft={2} paddingRight={2}>
            <text selectable={false}>
              <span style={{ fg: theme.fg }}>enter</span>
              <span style={{ fg: theme.muted }}> open    </span>
              <span style={{ fg: theme.fg }}>↑↓</span>
              <span style={{ fg: theme.muted }}> move</span>
            </text>
          </box>
          <box height={1} />
        </box>
      </box>
    </Show>
  )
}

function SlashRow(props: { item: SlashItem; width: number; selected: boolean; onPick: () => void }) {
  const line = createMemo(() => {
    const room = Math.max(1, props.width - props.item.type.length - 7)
    const mark = props.selected ? "● " : "  "
    const version = props.item.apiVersion ?? ""
    const name = props.item.label.length > room ? props.item.label.slice(0, room) : props.item.label
    if (!version || name.length + 2 >= room) return { mark, name, version: "" }
    const versionRoom = room - name.length - 2
    return { mark, name, version: version.length > versionRoom ? version.slice(0, versionRoom) : version }
  })

  return (
    <box
      height={1}
      width="100%"
      flexShrink={0}
      flexDirection="row"
      justifyContent="space-between"
      paddingLeft={2}
      paddingRight={2}
      backgroundColor={props.selected ? theme.primary : theme.element}
      onMouseDown={(event) => {
        event.stopPropagation()
        props.onPick()
      }}
    >
      <text selectable={false}>
        <span style={{ fg: props.selected ? theme.selected : theme.fg }}>{line().mark}{line().name}</span>
        <Show when={line().version}>
          <span style={{ fg: props.selected ? theme.selected : theme.muted }}>{`  ${line().version}`}</span>
        </Show>
      </text>
      <text fg={props.selected ? theme.selected : theme.muted} selectable={false}>
        {props.item.type}
      </text>
    </box>
  )
}
