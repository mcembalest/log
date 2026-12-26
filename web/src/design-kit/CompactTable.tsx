import { useMemo, useState, type ReactNode } from "react"
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react"
import { cn } from "@/lib/utils"

export type CompactColumn<T> = {
  key: string
  label: string
  align?: "left" | "right"
  sortable?: boolean
  sortValue?: (row: T) => string | number | null | undefined
  render: (row: T) => ReactNode
  widthClass?: string
  /** Hide secondary columns when the table container is narrower than this breakpoint. */
  hideBelow?: "sm" | "md"
}

export type CompactTableProps<T> = {
  rows: T[]
  columns: CompactColumn<T>[]
  rowKey: (row: T, index: number) => string | number
  initialSort?: { key: string; dir: "asc" | "desc" }
  onRowClick?: (row: T) => void
  empty?: ReactNode
  maxHeight?: string
  className?: string
}

export function CompactTable<T>({
  rows,
  columns,
  rowKey,
  initialSort,
  onRowClick,
  empty = "No rows.",
  maxHeight,
  className,
}: CompactTableProps<T>) {
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(initialSort ?? null)

  const sorted = useMemo(() => {
    if (!sort) return rows
    const col = columns.find((c) => c.key === sort.key)
    if (!col || !col.sortValue) return rows
    const get = col.sortValue
    const factor = sort.dir === "asc" ? 1 : -1
    return [...rows].sort((a, b) => {
      const va = get(a)
      const vb = get(b)
      if (va == null && vb == null) return 0
      if (va == null) return 1
      if (vb == null) return -1
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * factor
      return String(va).localeCompare(String(vb), undefined, { numeric: true }) * factor
    })
  }, [rows, columns, sort])

  const toggleSort = (col: CompactColumn<T>) => {
    if (!col.sortable || !col.sortValue) return
    setSort((prev) => {
      if (prev?.key === col.key) return { key: col.key, dir: prev.dir === "asc" ? "desc" : "asc" }
      return { key: col.key, dir: col.align === "right" ? "desc" : "asc" }
    })
  }

  const hideClass = (col: CompactColumn<T>) =>
    col.hideBelow === "sm" ? "hidden @sm:table-cell" : col.hideBelow === "md" ? "hidden @md:table-cell" : undefined

  return (
    <div
      className={cn("@container overflow-x-auto overflow-y-auto rounded-xl border border-border/70 bg-card/40", className)}
      style={maxHeight ? { maxHeight } : undefined}
    >
      <table className="w-full border-collapse text-xs">
        <thead className="sticky top-0 z-[1] bg-background/95 backdrop-blur-sm">
          <tr className="border-b border-border/80">
            {columns.map((col) => {
              const active = sort?.key === col.key
              const canSort = Boolean(col.sortable && col.sortValue)
              return (
                <th
                  key={col.key}
                  scope="col"
                  className={cn(
                    "px-2.5 py-2 text-[10px] font-medium tracking-[0.06em] whitespace-nowrap text-muted-foreground uppercase",
                    col.align === "right" ? "text-right" : "text-left",
                    hideClass(col),
                    col.widthClass,
                  )}
                >
                  {canSort ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(col)}
                      className={cn(
                        "inline-flex items-center gap-1 tracking-[0.06em] uppercase transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        col.align === "right" && "flex-row-reverse",
                        active && "text-foreground",
                      )}
                    >
                      <span>{col.label}</span>
                      {active ? (
                        sort?.dir === "asc" ? (
                          <ArrowUp className="size-3 shrink-0" />
                        ) : (
                          <ArrowDown className="size-3 shrink-0" />
                        )
                      ) : (
                        <ArrowUpDown className="size-3 shrink-0 opacity-45" />
                      )}
                    </button>
                  ) : (
                    col.label
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/55">
          {sorted.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="px-3 py-5 text-center text-xs text-muted-foreground">
                {empty}
              </td>
            </tr>
          ) : (
            sorted.map((row, i) => (
              <tr
                key={rowKey(row, i)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={cn(
                  "transition-colors",
                  onRowClick && "cursor-pointer hover:bg-muted/45",
                )}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={cn(
                      "px-2.5 py-2 align-middle",
                      col.align === "right" && "text-right font-mono whitespace-nowrap tabular-nums",
                      hideClass(col),
                      col.widthClass,
                    )}
                  >
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}
