import type {
  AttachmentIndexStatus,
  AttachmentListQuery,
  AttachmentPage,
  AttachmentResourceType,
  AttachmentSource,
  AttachmentSourceStatus,
  AttachmentSummary,
  ManagedAttachment,
} from '../../shared/attachmentProtocol.js'

export interface AttachmentAdapterResult {
  items: ManagedAttachment[]
  complete: boolean
  errorCode?: 'source-unavailable' | 'scan-limited'
}

export interface AttachmentCatalogAdapter {
  source: AttachmentSource
  scan(signal: AbortSignal): Promise<AttachmentAdapterResult>
}

export interface AttachmentCatalogAdapters {
  boardAssets: AttachmentCatalogAdapter
  vaultFiles: AttachmentCatalogAdapter
  boardMaterials: AttachmentCatalogAdapter
}

interface CatalogSnapshot {
  resources: ManagedAttachment[]
  sources: Record<AttachmentSource, AttachmentSourceStatus>
  complete: boolean
  refreshedAt: number
}

export interface AttachmentCatalogReferenceProjection {
  isNoteLinked?(resourceKey: string): boolean
  isLibraryVisible?(resourceKey: string): boolean
  get(resourceKey: string): Pick<ManagedAttachment, 'referenceStatus' | 'referenceCount' | 'ownerCount'> | undefined
}

const SOURCES: readonly AttachmentSource[] = ['board-asset', 'vault-file', 'board-material']
const TYPE_VALUES: readonly AttachmentResourceType[] = ['image', 'file', 'material']

function pendingSources(): Record<AttachmentSource, AttachmentSourceStatus> {
  return {
    'board-asset': { state: 'pending', itemCount: 0 },
    'vault-file': { state: 'pending', itemCount: 0 },
    'board-material': { state: 'pending', itemCount: 0 },
  }
}

function stableKey(resource: ManagedAttachment): string {
  switch (resource.key.kind) {
    case 'asset': return `asset:${resource.key.id}`
    case 'vault-file': return `vault-file:${resource.key.path}`
    case 'board-material': return `board-material:${resource.key.id}`
  }
}

function compareResources(left: ManagedAttachment, right: ManagedAttachment): number {
  const a = stableKey(left)
  const b = stableKey(right)
  return (left.displayName ?? a).localeCompare(right.displayName ?? b, undefined, { sensitivity: 'base' })
    || left.source.localeCompare(right.source)
    || a.localeCompare(b)
    || (a < b ? -1 : a > b ? 1 : 0)
}

export class AttachmentCatalog {
  private snapshot: CatalogSnapshot | null = null
  private activePromise: Promise<void> | null = null
  private activeController: AbortController | null = null
  private generation = 0
  private readonly adapters: AttachmentCatalogAdapters
  private readonly now: () => number

  constructor(
    adapters: AttachmentCatalogAdapters,
    now: () => number = Date.now,
  ) {
    this.adapters = adapters
    this.now = now
  }

  getIndexStatus(): AttachmentIndexStatus {
    const snapshot = this.snapshot
    return {
      ready: snapshot !== null,
      refreshing: this.activePromise !== null,
      complete: snapshot?.complete ?? null,
      refreshedAt: snapshot?.refreshedAt ?? null,
      sources: snapshot ? structuredClone(snapshot.sources) : pendingSources(),
    }
  }

  /** A durable write invalidates both the snapshot and any scan started
   * before it. The next read rebuilds rather than publishing obsolete rows. */
  invalidate(): void {
    this.generation += 1
    this.activeController?.abort()
    this.activeController = null
    this.activePromise = null
    this.snapshot = null
  }

  async ensureReady(): Promise<void> {
    while (!this.snapshot) {
      // An explicit refresh can supersede the initial scan while a reader is
      // waiting for it. The superseded promise resolves without publishing;
      // keep waiting for the current generation instead of returning with a
      // null snapshot.
      const active = this.activePromise ?? this.refresh()
      await active
    }
  }

  /**
   * Refresh is deduplicated for ordinary readers. An explicit refresh
   * supersedes the prior generation and aborts its filesystem traversal;
   * generation checks prevent a slow adapter from publishing stale results.
   */
  refresh(supersede = false): Promise<void> {
    if (this.activePromise && !supersede) return this.activePromise
    if (this.activePromise && supersede) this.activeController?.abort()

    const generation = ++this.generation
    const controller = new AbortController()
    this.activeController = controller
    const adapters: AttachmentCatalogAdapter[] = [
      this.adapters.boardAssets,
      this.adapters.vaultFiles,
      this.adapters.boardMaterials,
    ]
    const promise = (async () => {
      const results = await Promise.allSettled(adapters.map((adapter) => adapter.scan(controller.signal)))
      if (generation !== this.generation) return

      // Preserve the last usable snapshot when every source is unavailable.
      // The rejected refresh is surfaced by the API/UI; an initial read still
      // fails because no snapshot exists yet.
      if (results.every((result) => result.status === 'rejected')) {
        throw new Error('All attachment catalog sources are unavailable')
      }

      const resources: ManagedAttachment[] = []
      const sources = pendingSources()
      let complete = true
      results.forEach((result, index) => {
        const adapter = adapters[index]!
        if (result.status === 'rejected') {
          complete = false
          sources[adapter.source] = { state: 'failed', itemCount: 0, errorCode: 'source-unavailable' }
          return
        }
        resources.push(...result.value.items)
        const sourceComplete = result.value.complete
        complete = complete && sourceComplete
        sources[adapter.source] = {
          state: sourceComplete ? 'ready' : 'failed',
          itemCount: result.value.items.length,
          ...(!sourceComplete ? { errorCode: result.value.errorCode ?? 'source-unavailable' } : {}),
        }
      })
      resources.sort(compareResources)
      this.snapshot = {
        resources,
        sources,
        complete,
        refreshedAt: this.now(),
      }
    })().finally(() => {
      if (generation === this.generation) {
        this.activePromise = null
        this.activeController = null
      }
    })
    this.activePromise = promise
    return promise
  }

  async getSummary(projection?: AttachmentCatalogReferenceProjection): Promise<AttachmentSummary> {
    await this.ensureReady()
    const snapshot = this.requireSnapshot()
    return this.summarize(snapshot, this.projectLibraryResources(snapshot.resources, projection))
  }

  async list(query: AttachmentListQuery, projection?: AttachmentCatalogReferenceProjection): Promise<AttachmentPage> {
    await this.ensureReady()
    const snapshot = this.requireSnapshot()
    const resources = this.projectLibraryResources(snapshot.resources, projection)
    const search = query.search?.trim().toLocaleLowerCase() ?? ''
    const filtered = resources.filter((resource) => {
      if (query.workspace === 'note' && resource.source !== 'vault-file' && !projection?.isNoteLinked?.(stableKey(resource))) return false
      if (query.workspace === 'board' && resource.source === 'vault-file') return false
      if (query.type && resource.type !== query.type) return false
      if (query.source && resource.source !== query.source) return false
      if (query.referenceStatus && resource.referenceStatus !== query.referenceStatus) return false
      if (!search) return true
      const key = stableKey(resource)
      const pathOrId = resource.key.kind === 'vault-file' ? resource.key.path : resource.key.id
      return `${resource.displayName ?? ''}\n${pathOrId}\n${resource.mimeType ?? ''}`.toLocaleLowerCase().includes(search)
        || key.toLocaleLowerCase().includes(search)
    })
    const sort = query.sort ?? 'created'
    if (sort !== 'name') {
      const field = sort === 'created' ? 'createdAt' : sort === 'modified' ? 'modifiedAt' : 'byteSize'
      filtered.sort((left, right) => {
        const a = left[field]
        const b = right[field]
        if (a === null || b === null) return a === b ? compareResources(left, right) : a === null ? 1 : -1
        return b - a || compareResources(left, right)
      })
    }
    const offset = query.offset ?? 0
    const limit = query.limit ?? 30
    const status = this.getIndexStatus()
    return {
      items: filtered.slice(offset, offset + limit),
      total: filtered.length,
      offset,
      limit,
      summary: this.summarize(snapshot, resources),
      indexStatus: status,
    }
  }

  async hasResourceKey(resourceKey: string): Promise<boolean> {
    await this.ensureReady()
    return this.requireSnapshot().resources.some((resource) => stableKey(resource) === resourceKey)
  }

  private projectLibraryResources(
    resources: readonly ManagedAttachment[],
    projection?: AttachmentCatalogReferenceProjection,
  ): ManagedAttachment[] {
    const visible: ManagedAttachment[] = []
    for (const resource of resources) {
      // The Board material library owns this identity. Keep it in the full
      // snapshot for lookup and safety, but never project it into this library.
      if (resource.key.kind === 'board-material') continue
      const key = stableKey(resource)
      if (projection?.isLibraryVisible?.(key) === false) continue
      const value = projection?.get(key)
      visible.push(value ? { ...resource, ...value } : resource)
    }
    return visible
  }

  private summarize(snapshot: CatalogSnapshot, resources: readonly ManagedAttachment[]): AttachmentSummary {
    const sources = Object.fromEntries(SOURCES.map((source) => [source, { count: 0, knownBytes: 0 }])) as AttachmentSummary['sources']
    let knownBytes = 0
    let unknownByteSizeCount = 0
    let unknownReferenceCount = 0
    for (const resource of resources) {
      const source = sources[resource.source]
      source.count += 1
      if (resource.byteSize === null) unknownByteSizeCount += 1
      else {
        source.knownBytes += resource.byteSize
        knownBytes += resource.byteSize
      }
      if (resource.referenceStatus === 'unknown') unknownReferenceCount += 1
    }
    return {
      total: resources.length,
      knownBytes,
      unknownByteSizeCount,
      unknownReferenceCount,
      sources,
      complete: snapshot.complete,
    }
  }

  private requireSnapshot(): CatalogSnapshot {
    if (!this.snapshot) throw new Error('Attachment catalog is not ready')
    return this.snapshot
  }
}

export function isAttachmentSource(value: unknown): value is AttachmentSource {
  return typeof value === 'string' && SOURCES.includes(value as AttachmentSource)
}

export function isAttachmentType(value: unknown): value is AttachmentResourceType {
  return typeof value === 'string' && TYPE_VALUES.includes(value as AttachmentResourceType)
}

export function isAttachmentReferenceStatus(value: unknown): value is ManagedAttachment['referenceStatus'] {
  return value === 'referenced' || value === 'unreferenced' || value === 'unknown'
}
