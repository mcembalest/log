import type { CodemodeCall } from "@/components/CodemodeBox"
import type { DataflowEdge, DataflowNode } from "@/lib/js-dataflow"

// Computes live iteration, completion, error, and throughput metrics for every `loop` node
// across its transitive body subgraph (covering nested loops, scatter/gather, and Sys1 fan-outs).
export function attachLoopProgress(
  nodes: DataflowNode[],
  edges: DataflowEdge[],
  batchMembers: Map<string, CodemodeCall[]>,
) {
  const outAdj = new Map<string, string[]>()
  for (const e of edges) {
    ;(outAdj.get(e.from) ?? (outAdj.set(e.from, []), outAdj.get(e.from)!)).push(e.to)
  }
  const byId = new Map(nodes.map((n) => [n.id, n]))
  for (const ln of nodes) {
    if (ln.kind !== "loop") continue
    const visited = new Set<string>()
    const queue = [...(outAdj.get(ln.id) ?? [])]
    while (queue.length) {
      const cur = queue.pop()!
      if (visited.has(cur) || cur === ln.id) continue
      visited.add(cur)
      const n = byId.get(cur)
      if (!n || n.opClass === "gather") continue
      for (const nxt of outAdj.get(cur) ?? []) if (!visited.has(nxt)) queue.push(nxt)
    }
    let total = 0
    let done = 0
    let running = 0
    let ok = 0
    let err = 0
    let minS = Infinity
    let maxE = -Infinity
    for (const bid of visited) {
      const bn = byId.get(bid)
      if (!bn?.call) continue
      if (bn.call.sys1Fanout) {
        const f = bn.call.sys1Fanout
        total += f.count
        ok += f.okCount
        err += f.errCount
        running += f.runningCount
        done += f.okCount + f.errCount
        if (bn.call.start !== undefined && bn.call.start < minS) minS = bn.call.start
        if (bn.call.end !== undefined && bn.call.end > maxE) maxE = bn.call.end
      } else {
        const members = batchMembers.get(bn.id) ?? [bn.call]
        for (const m of members) {
          total += 1
          if (m.status === "running" || m.status === "parked") running += 1
          else {
            done += 1
            if (m.status === "error") err += 1
            else ok += 1
          }
          if (m.start !== undefined && m.start < minS) minS = m.start
          if (m.end !== undefined && m.end > maxE) maxE = m.end
        }
      }
    }
    if (total > 0) {
      const wallMs = Number.isFinite(minS) && Number.isFinite(maxE) && maxE > minS ? maxE - minS : undefined
      const ratePerSec = wallMs && wallMs >= 100 && done >= 2 ? Math.round((done / (wallMs / 1000)) * 10) / 10 : undefined
      ln.loopProgress = { done, running, total, ok, err, wallMs, ratePerSec }
    }
  }
}
