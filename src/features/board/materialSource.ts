import type { BoardMaterial } from '../../../shared/boardMaterialProtocol'
import { listBoardMaterials } from './api'
import { createBoardCollectionSource, type BoardCollectionSource } from './createBoardCollectionSource'

export type BoardMaterialSource = BoardCollectionSource<BoardMaterial>

type MaterialFetcher = (archived: boolean) => Promise<readonly BoardMaterial[]>

function compareMaterials(left: BoardMaterial, right: BoardMaterial): number {
  return right.updatedAt - left.updatedAt || right.id.localeCompare(left.id)
}

export function createBoardMaterialSource(
  fetchMaterials: MaterialFetcher = listBoardMaterials,
): BoardMaterialSource {
  return createBoardCollectionSource(
    () => Promise.all([fetchMaterials(false), fetchMaterials(true)]),
    ([active, archived]) => [...active, ...archived],
    compareMaterials,
  )
}

export const boardMaterialSource = createBoardMaterialSource()
