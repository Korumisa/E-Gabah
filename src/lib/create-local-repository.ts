/**
 * Adapter persistensi lokal — pola siap diganti Supabase/Firebase.
 * Ganti body `load` / `save` / `clear` tanpa mengubah store/UI.
 */
export type LocalRepository<T> = {
  load: () => T
  save: (data: T) => void
  clear: () => void
  /** Called when another tab wrote this key. Returns unsubscribe. */
  subscribe: (cb: () => void) => () => void
}

/** Snapshot content without the volatile `updatedAt` stamp. */
function contentOf(raw: string | null): string | null {
  if (raw == null) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rest = { ...(parsed as Record<string, unknown>) }
      delete rest.updatedAt
      return JSON.stringify(rest)
    }
  } catch {
    // fall through
  }
  return raw
}

export function createLocalRepository<T>(options: {
  key: string
  seed: () => T
  isValid: (value: unknown) => value is T
}): LocalRepository<T> {
  let cache: T | null = null

  function read(): T {
    try {
      const raw = localStorage.getItem(options.key)
      if (!raw) return options.seed()
      const parsed: unknown = JSON.parse(raw)
      if (!options.isValid(parsed)) return options.seed()
      return parsed
    } catch {
      return options.seed()
    }
  }

  return {
    load() {
      if (!cache) cache = read()
      return cache
    },
    save(data) {
      cache = data
      try {
        const next = JSON.stringify(data)
        // Skip no-op writes: otherwise tabs that reload on `storage` events
        // would echo the same snapshot back and forth forever.
        if (contentOf(localStorage.getItem(options.key)) === contentOf(next)) return
        localStorage.setItem(options.key, next)
      } catch {
        // quota / private mode
      }
    },
    clear() {
      cache = null
      localStorage.removeItem(options.key)
    },
    subscribe(cb) {
      const onStorage = (ev: StorageEvent) => {
        if (ev.key !== options.key && ev.key !== null) return
        if (contentOf(ev.oldValue) === contentOf(ev.newValue)) return
        cache = null
        cb()
      }
      window.addEventListener('storage', onStorage)
      return () => window.removeEventListener('storage', onStorage)
    },
  }
}
