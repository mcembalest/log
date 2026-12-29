// Room scope from the page address: `?room=<id>` limits Timeweave to one room, as the explorer endpoints do.
import { useCallback, useState } from "react"

export function parseRoomParam(search: string): number | null {
  const raw = new URLSearchParams(search).get("room")
  if (!raw || !/^\d+$/.test(raw)) return null
  const id = Number(raw)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

export function useRoomParam(): [number | null, () => void] {
  const [roomId, setRoomId] = useState<number | null>(() => parseRoomParam(location.search))
  const clear = useCallback(() => {
    const url = new URL(location.href)
    url.searchParams.delete("room")
    history.replaceState(history.state, "", url)
    setRoomId(null)
  }, [])
  return [roomId, clear]
}
