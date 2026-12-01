import {
  BoardApiError,
  createImportedBoard,
  getBoardPreview,
  type BoardAggregate,
  type CreateImportedBoardOptions,
} from './api'
import {
  BOARD_ASSET_MAX_BYTES,
  BoardAssetError,
  cleanupUnreferencedAsset,
  uploadAsset,
} from './assetClient'
import { excalidrawAdapter } from './engine/excalidrawAdapter'
import type { ExcalidrawRuntimeScene } from './engine/types'
import {
  CURRENT_BOARD_SCENE_VERSION,
  BOARD_SCENE_MAX_JSON_BYTES,
  DEFAULT_BOARD_TITLE,
  type BoardScene,
} from '../../../shared/boardProtocol'
import { isBoardAssetMimeType } from '../../../shared/assetProtocol'

export const BOARD_NATIVE_IMPORT_MAX_FILE_BYTES = 100 * 1024 * 1024

export type BoardImportErrorCode =
  | 'BOARD_IMPORT_EXTENSION_INVALID'
  | 'BOARD_IMPORT_FILE_EMPTY'
  | 'BOARD_IMPORT_FILE_TOO_LARGE'
  | 'BOARD_IMPORT_FILE_INVALID'
  | 'BOARD_IMPORT_RESOURCE_INVALID'
  | 'BOARD_IMPORT_SCENE_TOO_LARGE'
  | 'BOARD_IMPORT_STATUS_UNCERTAIN'
  | 'BOARD_IMPORT_CLEANUP_FAILED'

export class BoardImportError extends Error {
  readonly code: BoardImportErrorCode
  readonly uncertain: boolean
  readonly cleanupFailures: readonly unknown[]

  constructor(
    code: BoardImportErrorCode,
    message: string,
    options?: { cause?: unknown; uncertain?: boolean; cleanupFailures?: readonly unknown[] },
  ) {
    super(message, { cause: options?.cause })
    this.name = 'BoardImportError'
    this.code = code
    this.uncertain = options?.uncertain ?? false
    this.cleanupFailures = options?.cleanupFailures ?? []
  }
}

export interface BoardImportDependencies {
  readonly importExcalidrawFile?: typeof excalidrawAdapter.importExcalidrawFile
  readonly serialize?: typeof excalidrawAdapter.serialize
  readonly upload?: typeof uploadAsset
  readonly cleanup?: typeof cleanupUnreferencedAsset
  readonly createBoard?: typeof createImportedBoard
  readonly getBoardPreview?: typeof getBoardPreview
  readonly createId?: () => string
  readonly decodeDataUrl?: (dataURL: string) => Promise<Blob>
}

function defaultCreateId(): string {
  const id = globalThis.crypto?.randomUUID?.()
  if (!id) throw new BoardImportError('BOARD_IMPORT_FILE_INVALID', 'Secure IDs are unavailable in this browser.')
  return id
}

function titleFromFilename(filename: string): string {
  return filename.replace(/\.excalidraw$/iu, '').trim()
}

function activeImageFileIds(runtime: ExcalidrawRuntimeScene): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const element of runtime.elements) {
    if (!element || typeof element !== 'object' || Array.isArray(element)) continue
    const image = element as { type?: unknown; isDeleted?: unknown; fileId?: unknown }
    if (image.type !== 'image' || image.isDeleted === true) continue
    if (typeof image.fileId !== 'string' || image.fileId.length === 0) {
      throw new BoardImportError('BOARD_IMPORT_RESOURCE_INVALID', 'An image element has no file reference.')
    }
    if (!seen.has(image.fileId)) {
      seen.add(image.fileId)
      ids.push(image.fileId)
    }
  }
  return ids
}

async function blobFromBinaryFile(
  runtime: ExcalidrawRuntimeScene,
  fileId: string,
  decodeDataUrl: (dataURL: string) => Promise<Blob>,
): Promise<{ mimeType: string; blob: Blob }> {
  const file = runtime.files[fileId]
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    throw new BoardImportError('BOARD_IMPORT_RESOURCE_INVALID', `Image resource ${fileId} is missing.`)
  }
  const binary = file as { id?: unknown; mimeType?: unknown; dataURL?: unknown }
  if (binary.id !== fileId || typeof binary.mimeType !== 'string' || typeof binary.dataURL !== 'string') {
    throw new BoardImportError('BOARD_IMPORT_RESOURCE_INVALID', `Image resource ${fileId} is incomplete.`)
  }
  const mimeType = binary.mimeType.trim().toLowerCase()
  if (!isBoardAssetMimeType(mimeType)) {
    throw new BoardImportError('BOARD_IMPORT_RESOURCE_INVALID', `Image resource ${fileId} uses an unsupported MIME type.`)
  }
  const comma = binary.dataURL.indexOf(',')
  if (!binary.dataURL.startsWith('data:') || comma < 6) {
    throw new BoardImportError('BOARD_IMPORT_RESOURCE_INVALID', `Image resource ${fileId} is not embedded in the file.`)
  }
  const dataMimeType = binary.dataURL.slice(5, comma).split(';', 1)[0]?.trim().toLowerCase()
  if (dataMimeType !== mimeType || binary.dataURL.length <= comma + 1) {
    throw new BoardImportError('BOARD_IMPORT_RESOURCE_INVALID', `Image resource ${fileId} has invalid embedded data.`)
  }
  if (binary.dataURL.length > BOARD_NATIVE_IMPORT_MAX_FILE_BYTES) {
    throw new BoardAssetError('ASSET_TOO_LARGE', 'An imported image exceeds the Board asset size limit.', 413, {
      uncertain: false,
      engineFileId: fileId,
      mimeType,
    })
  }

  let blob: Blob
  try {
    blob = await decodeDataUrl(binary.dataURL)
  } catch (error) {
    throw new BoardImportError('BOARD_IMPORT_RESOURCE_INVALID', `Image resource ${fileId} could not be decoded.`, { cause: error })
  }
  const decodedMimeType = blob.type.toLowerCase().split(';', 1)[0]?.trim()
  if (blob.size > BOARD_ASSET_MAX_BYTES) {
    throw new BoardAssetError('ASSET_TOO_LARGE', 'An imported image exceeds the Board asset size limit.', 413, {
      uncertain: false,
      engineFileId: fileId,
      mimeType,
    })
  }
  if (blob.size <= 0 || decodedMimeType !== mimeType) {
    throw new BoardImportError('BOARD_IMPORT_RESOURCE_INVALID', `Image resource ${fileId} failed size or MIME validation.`)
  }
  return { mimeType, blob }
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function matchesImportedBoard(
  aggregate: BoardAggregate,
  expected: CreateImportedBoardOptions,
): boolean {
  return aggregate.metadata.id === expected.boardId
    && aggregate.metadata.title === (expected.title.trim() || DEFAULT_BOARD_TITLE)
    && aggregate.metadata.folderId === expected.folderId
    && aggregate.sceneRecord.engine === 'excalidraw'
    && aggregate.sceneRecord.sceneVersion === CURRENT_BOARD_SCENE_VERSION
    && stableStringify({
      ...aggregate.sceneRecord.scene,
      assetRefs: [...aggregate.sceneRecord.scene.assetRefs].sort(),
    }) === stableStringify({
      ...expected.scene,
      assetRefs: [...expected.scene.assetRefs].sort(),
    })
}

async function createWithStatusVerification(
  expected: CreateImportedBoardOptions,
  create: typeof createImportedBoard,
  getPreview: typeof getBoardPreview,
): Promise<BoardAggregate> {
  try {
    return await create(expected)
  } catch (error) {
    if (!(error instanceof BoardApiError) || !error.uncertain) throw error
    try {
      const observed = await getPreview(expected.boardId)
      if (matchesImportedBoard(observed, expected)) return observed
      throw new BoardImportError(
        'BOARD_IMPORT_STATUS_UNCERTAIN',
        'The server returned a different Board for the import ID.',
        { cause: error, uncertain: true },
      )
    } catch (verificationError) {
      if (verificationError instanceof BoardImportError) throw verificationError
      if (verificationError instanceof BoardApiError && verificationError.status === 404 && !verificationError.uncertain) {
        throw error
      }
      throw new BoardImportError(
        'BOARD_IMPORT_STATUS_UNCERTAIN',
        'The server could not confirm whether the imported Board was committed.',
        { cause: error, uncertain: true },
      )
    }
  }
}

async function cleanUnreferencedAssets(
  assetIds: readonly string[],
  cleanup: typeof cleanupUnreferencedAsset,
): Promise<unknown[]> {
  const results = await Promise.allSettled([...new Set(assetIds)].map((assetId) => cleanup(assetId)))
  return results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
}

export async function importBoardFromExcalidrawFile(
  file: Blob & { readonly name?: string },
  folderId: string | null,
  dependencies: BoardImportDependencies = {},
): Promise<BoardAggregate> {
  const filename = typeof file.name === 'string' ? file.name : ''
  if (!/\.excalidraw$/iu.test(filename)) {
    throw new BoardImportError('BOARD_IMPORT_EXTENSION_INVALID', 'Select a standard .excalidraw file.')
  }
  if (file.size <= 0) throw new BoardImportError('BOARD_IMPORT_FILE_EMPTY', 'The Excalidraw file is empty.')
  if (file.size > BOARD_NATIVE_IMPORT_MAX_FILE_BYTES) {
    throw new BoardImportError('BOARD_IMPORT_FILE_TOO_LARGE', 'The Excalidraw file exceeds 100 MiB.')
  }

  let runtime: ExcalidrawRuntimeScene
  try {
    runtime = await (dependencies.importExcalidrawFile ?? excalidrawAdapter.importExcalidrawFile)(file)
  } catch (error) {
    throw new BoardImportError('BOARD_IMPORT_FILE_INVALID', 'The file is not a valid, supported Excalidraw scene.', { cause: error })
  }

  const decodeDataUrl = dependencies.decodeDataUrl ?? (async (dataURL) => {
    // The URI was constrained to data: above, so this decodes local embedded
    // bytes and cannot fetch an external image URL.
    const response = await fetch(dataURL)
    if (!response.ok) throw new Error('Embedded image data could not be decoded')
    return response.blob()
  })
  const imageFileIds = activeImageFileIds(runtime)
  const imageBlobs = new Map<string, { mimeType: string; blob: Blob }>()
  try {
    const resolved = await Promise.all(imageFileIds.map(async (fileId) => [
      fileId,
      await blobFromBinaryFile(runtime, fileId, decodeDataUrl),
    ] as const))
    for (const [fileId, asset] of resolved) imageBlobs.set(fileId, asset)
  } catch (error) {
    if (error instanceof BoardImportError || error instanceof BoardAssetError) throw error
    throw new BoardImportError('BOARD_IMPORT_RESOURCE_INVALID', 'An image in the Excalidraw file could not be prepared.', { cause: error })
  }

  const createId = dependencies.createId ?? defaultCreateId
  const boardId = createId()
  const fileMap: Record<string, string> = {}
  const assetIds: string[] = []
  for (const fileId of imageFileIds) {
    const assetId = createId()
    fileMap[fileId] = assetId
    assetIds.push(assetId)
  }

  const scene: BoardScene = (dependencies.serialize ?? excalidrawAdapter.serialize)(runtime, fileMap)
  const options: CreateImportedBoardOptions = {
    boardId,
    title: titleFromFilename(filename),
    folderId,
    scene,
  }
  const requestBytes = new TextEncoder().encode(JSON.stringify(options)).byteLength
  if (requestBytes > BOARD_SCENE_MAX_JSON_BYTES) {
    throw new BoardImportError('BOARD_IMPORT_SCENE_TOO_LARGE', 'The restored scene exceeds the Board scene size limit.')
  }

  const uploadedAssetIds: string[] = []
  const upload = dependencies.upload ?? uploadAsset
  const cleanup = dependencies.cleanup ?? cleanupUnreferencedAsset
  try {
    const uploadResults = await Promise.allSettled(imageFileIds.map(async (fileId, index) => {
      const assetId = assetIds[index]!
      uploadedAssetIds.push(assetId)
      const asset = imageBlobs.get(fileId)!
      await upload(assetId, asset.mimeType, asset.blob)
    }))
    const failedUpload = uploadResults.find((result) => result.status === 'rejected')
    if (failedUpload?.status === 'rejected') throw failedUpload.reason

    return await createWithStatusVerification(
      options,
      dependencies.createBoard ?? createImportedBoard,
      dependencies.getBoardPreview ?? getBoardPreview,
    )
  } catch (error) {
    const cleanupFailures = await cleanUnreferencedAssets(uploadedAssetIds, cleanup)
    if (cleanupFailures.length > 0) {
      throw new BoardImportError(
        'BOARD_IMPORT_CLEANUP_FAILED',
        'The import failed and one or more temporary Assets could not be cleaned up.',
        {
          cause: error,
          uncertain: (error instanceof BoardImportError && error.uncertain)
            || (error instanceof BoardApiError && error.uncertain),
          cleanupFailures,
        },
      )
    }
    throw error
  }
}
