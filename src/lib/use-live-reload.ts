import { useEffect, useRef } from 'react'

export type LiveSubscribe = (cb: () => void) => () => void

/**
 * Re-run `reload` whenever `subscribe` reports that the store's data
 * changed elsewhere (another role/user, device or tab).
 * `subscribe` must be stable (a module-level repository method).
 */
export function useLiveReload(subscribe: LiveSubscribe | null, reload: () => void): void {
  const reloadRef = useRef(reload)
  useEffect(() => {
    reloadRef.current = reload
  })
  useEffect(() => {
    if (!subscribe) return
    return subscribe(() => reloadRef.current())
  }, [subscribe])
}
