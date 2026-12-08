import { readonly, shallowRef, type ShallowRef } from 'vue'

export interface BoardCollectionSource<T> {
  readonly snapshot: Readonly<ShallowRef<readonly T[]>>
  getSnapshot(): readonly T[]
  ensureLoaded(): Promise<void>
  refresh(): Promise<void>
  upsert(item: T): void
  remove(id: string): void
  invalidate(): void
}

export function createBoardCollectionSource<T extends { id: string }, Response>(
  fetch: () => Promise<Response>,
  select: (response: Response) => readonly T[],
  compare: (left: T, right: T) => number,
): BoardCollectionSource<T> {
  const snapshot = shallowRef<readonly T[]>([])
  let loaded = false
  let generation = 0
  let inFlight: Promise<void> | null = null

  function startLoad(): Promise<void> {
    const requestGeneration = generation
    // Fetch synchronously; convert and publish in the same continuation.
    const pending = fetch().then((response) => {
      if (requestGeneration !== generation) return
      snapshot.value = [...select(response)].sort(compare)
      loaded = true
    }).finally(() => {
      if (inFlight === pending) inFlight = null
    })
    inFlight = pending
    return pending
  }

  return {
    // Vue expresses readonly() via DeepReadonly; keep the existing public ref type.
    snapshot: readonly(snapshot) as BoardCollectionSource<T>['snapshot'],
    getSnapshot: () => snapshot.value,
    ensureLoaded: () => loaded ? Promise.resolve() : (inFlight ?? startLoad()),
    refresh() {
      loaded = false
      return inFlight ?? startLoad()
    },
    upsert(item) {
      snapshot.value = [...snapshot.value.filter((entry) => entry.id !== item.id), item].sort(compare)
    },
    remove(id) {
      snapshot.value = snapshot.value.filter((entry) => entry.id !== id)
    },
    invalidate() {
      generation += 1
      loaded = false
      inFlight = null
      snapshot.value = []
    },
  }
}
