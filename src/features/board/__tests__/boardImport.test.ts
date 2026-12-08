import { describe, expect, it, vi } from 'vitest'
import { CURRENT_BOARD_SCENE_VERSION } from '../../../../shared/boardProtocol'
import { BoardApiError, type BoardAggregate, type CreateImportedBoardOptions } from '../api'
import type { AssetUploadResult } from '../assetClient'
import {
  BoardImportError,
  importBoardFromExcalidrawFile,
} from '../boardImport'
import type { ExcalidrawRuntimeScene } from '../engine/types'
import type { BoardScene } from '../../../../shared/boardProtocol'

const folderId = 'folder-id'

function boardFor(input: CreateImportedBoardOptions): BoardAggregate {
  return {
    metadata: {
      id: input.boardId,
      title: input.title.trim() || 'Untitled Board',
      thumbnailAssetId: null,
      folderId: input.folderId,
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: null,
    },
    sceneRecord: {
      boardId: input.boardId,
      engine: 'excalidraw',
      sceneVersion: CURRENT_BOARD_SCENE_VERSION,
      revision: 0,
      scene: input.scene,
    },
  }
}

function runtime(overrides: Partial<ExcalidrawRuntimeScene> = {}): ExcalidrawRuntimeScene {
  return {
    elements: [{ id: 'rectangle-1', type: 'rectangle', isDeleted: false }],
    appState: { viewBackgroundColor: '#fff', collaborators: { ignored: true } },
    files: {},
    ...overrides,
  }
}

function serialize(value: ExcalidrawRuntimeScene, fileMap: Readonly<Record<string, string>> = {}): BoardScene {
  return {
    engineData: { elements: value.elements, fileMap },
    persistentAppState: { viewBackgroundColor: '#fff' },
    assetRefs: [...new Set(Object.values(fileMap))],
  }
}

function deps(options: {
  runtime?: ExcalidrawRuntimeScene
  upload?: (assetId: string, mimeType: string, blob: Blob) => Promise<AssetUploadResult>
  cleanup?: (assetId: string) => Promise<void>
  createBoard?: (input: CreateImportedBoardOptions) => Promise<BoardAggregate>
  getBoardPreview?: (boardId: string) => Promise<BoardAggregate>
} = {}) {
  let nextId = 0
  return {
    importExcalidrawFile: vi.fn(async () => options.runtime ?? runtime()),
    serialize: vi.fn(serialize),
    upload: vi.fn(options.upload ?? (async (assetId, mimeType, blob) => ({
      id: assetId,
      mimeType: mimeType as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif' | 'image/svg+xml',
      byteSize: blob.size,
      sha256: 'hash',
    }))),
    cleanup: vi.fn(options.cleanup ?? (async () => {})),
    createBoard: vi.fn(options.createBoard ?? (async (input) => boardFor(input))),
    getBoardPreview: vi.fn(options.getBoardPreview ?? (async () => { throw new Error('unexpected preview lookup') })),
    decodeDataUrl: vi.fn(async () => new Blob(['image-bytes'], { type: 'image/png' })),
    createId: () => `generated-${++nextId}`,
  }
}

function file(name = '系统架构.excalidraw', data = '{}'): File {
  return new File([data], name, { type: 'application/vnd.excalidraw+json' })
}

describe('Board native Excalidraw import', () => {
  it('creates a new Board in the current folder using the file title and adapter scene', async () => {
    const dependencies = deps()

    const imported = await importBoardFromExcalidrawFile(file(), folderId, dependencies)

    expect(imported.metadata).toMatchObject({ id: 'generated-1', title: '系统架构', folderId })
    expect(dependencies.importExcalidrawFile).toHaveBeenCalledOnce()
    expect(dependencies.serialize).toHaveBeenCalledWith(expect.any(Object), {})
    expect(dependencies.createBoard).toHaveBeenCalledWith({
      boardId: 'generated-1',
      title: '系统架构',
      folderId,
      scene: serialize(runtime()),
    })
    expect(dependencies.upload).not.toHaveBeenCalled()
  })

  it('rejects non-native files before parsing and uses the default title for an empty filename', async () => {
    const invalidDependencies = deps()
    await expect(importBoardFromExcalidrawFile(file('drawing.json'), null, invalidDependencies))
      .rejects.toMatchObject({ code: 'BOARD_IMPORT_EXTENSION_INVALID' })
    expect(invalidDependencies.importExcalidrawFile).not.toHaveBeenCalled()

    const blankTitleDependencies = deps()
    await importBoardFromExcalidrawFile(file(' .excalidraw'), null, blankTitleDependencies)
    expect(blankTitleDependencies.createBoard).toHaveBeenCalledWith(expect.objectContaining({ title: '' }))
  })

  it.each([
    [0, 'BOARD_IMPORT_FILE_EMPTY'],
    [100 * 1024 * 1024 + 1, 'BOARD_IMPORT_FILE_TOO_LARGE'],
  ] as const)('rejects a %i-byte file before invoking the parser or writing any data', async (size, code) => {
    const input = file()
    // Simulate File.size without allocating a >100 MiB buffer in the test.
    Object.defineProperty(input, 'size', { value: size })
    const dependencies = deps()
    await expect(importBoardFromExcalidrawFile(input, folderId, dependencies)).rejects.toMatchObject({ code })
    expect(dependencies.importExcalidrawFile).not.toHaveBeenCalled()
    expect(dependencies.upload).not.toHaveBeenCalled()
    expect(dependencies.createBoard).not.toHaveBeenCalled()
  })

  it('reports invalid native data without uploading resources or creating a Board', async () => {
    const input = file('broken.excalidraw', 'not JSON')
    const dependencies = deps()
    dependencies.importExcalidrawFile.mockRejectedValueOnce(new Error('Parser failed'))
    await expect(importBoardFromExcalidrawFile(input, folderId, dependencies))
      .rejects.toMatchObject({ code: 'BOARD_IMPORT_FILE_INVALID' })
    expect(dependencies.importExcalidrawFile).toHaveBeenCalledExactlyOnceWith(input)
    expect(dependencies.upload).not.toHaveBeenCalled()
    expect(dependencies.createBoard).not.toHaveBeenCalled()
  })

  it('uploads one asset for a shared fileId and persists only the asset mapping', async () => {
    const source = runtime({
      elements: [
        { id: 'image-1', type: 'image', fileId: 'shared-file', isDeleted: false },
        { id: 'image-2', type: 'image', fileId: 'shared-file', isDeleted: false },
      ],
      files: {
        'shared-file': {
          id: 'shared-file',
          mimeType: 'image/png',
          dataURL: 'data:image/png;base64,aW1hZ2UtYnl0ZXM=',
        },
      },
    })
    const dependencies = deps({ runtime: source })

    await importBoardFromExcalidrawFile(file(), null, dependencies)

    expect(dependencies.decodeDataUrl).toHaveBeenCalledOnce()
    expect(dependencies.upload).toHaveBeenCalledOnce()
    expect(dependencies.upload).toHaveBeenCalledWith('generated-2', 'image/png', expect.any(Blob))
    expect(dependencies.serialize).toHaveBeenCalledWith(source, { 'shared-file': 'generated-2' })
    const persisted = dependencies.createBoard.mock.calls[0]![0].scene
    expect(persisted).toMatchObject({
      engineData: { fileMap: { 'shared-file': 'generated-2' } },
      assetRefs: ['generated-2'],
    })
    expect(JSON.stringify(persisted)).not.toContain('data:image')
  })

  it('fails before upload when an image resource is missing', async () => {
    const dependencies = deps({
      runtime: runtime({ elements: [{ id: 'image-1', type: 'image', fileId: 'missing', isDeleted: false }] }),
    })

    await expect(importBoardFromExcalidrawFile(file(), null, dependencies))
      .rejects.toMatchObject({ code: 'BOARD_IMPORT_RESOURCE_INVALID' })
    expect(dependencies.upload).not.toHaveBeenCalled()
    expect(dependencies.createBoard).not.toHaveBeenCalled()
  })

  it('cleans every allocated Asset after a partial upload failure', async () => {
    const source = runtime({
      elements: [
        { id: 'image-1', type: 'image', fileId: 'file-a', isDeleted: false },
        { id: 'image-2', type: 'image', fileId: 'file-b', isDeleted: false },
      ],
      files: {
        'file-a': { id: 'file-a', mimeType: 'image/png', dataURL: 'data:image/png;base64,YQ==' },
        'file-b': { id: 'file-b', mimeType: 'image/png', dataURL: 'data:image/png;base64,Yg==' },
      },
    })
    const dependencies = deps({
      runtime: source,
      upload: async (assetId) => {
        if (assetId === 'generated-2') throw new Error('upload failed')
        return { id: assetId, mimeType: 'image/png', byteSize: 1, sha256: 'hash' }
      },
    })

    await expect(importBoardFromExcalidrawFile(file(), null, dependencies)).rejects.toThrow('upload failed')
    expect(dependencies.upload).toHaveBeenCalledTimes(2)
    expect(dependencies.cleanup).toHaveBeenCalledTimes(2)
    expect(dependencies.createBoard).not.toHaveBeenCalled()
  })

  it('verifies an uncertain commit by reading the generated Board ID', async () => {
    let expected: CreateImportedBoardOptions | undefined
    const dependencies = deps({
      createBoard: async (input) => {
        expected = input
        throw new BoardApiError('connection lost', 500, 'NETWORK', true)
      },
      getBoardPreview: async () => boardFor(expected!),
    })

    const imported = await importBoardFromExcalidrawFile(file(), null, dependencies)

    expect(imported.metadata.id).toBe('generated-1')
    expect(dependencies.createBoard).toHaveBeenCalledOnce()
    expect(dependencies.getBoardPreview).toHaveBeenCalledWith('generated-1')
    expect(dependencies.cleanup).not.toHaveBeenCalled()
  })

  it('reports cleanup failure rather than hiding a stranded temporary Asset', async () => {
    const source = runtime({
      elements: [{ id: 'image-1', type: 'image', fileId: 'file-a', isDeleted: false }],
      files: { 'file-a': { id: 'file-a', mimeType: 'image/png', dataURL: 'data:image/png;base64,YQ==' } },
    })
    const dependencies = deps({
      runtime: source,
      upload: async () => { throw new Error('upload failed') },
      cleanup: async () => { throw new Error('cleanup failed') },
    })

    await expect(importBoardFromExcalidrawFile(file(), null, dependencies))
      .rejects.toMatchObject({ code: 'BOARD_IMPORT_CLEANUP_FAILED' } satisfies Partial<BoardImportError>)
  })
})
