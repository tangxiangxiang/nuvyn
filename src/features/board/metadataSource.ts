import type { BoardMetadata } from '../../../shared/boardProtocol'
import { listBoards } from './api'
import { createBoardCollectionSource, type BoardCollectionSource } from './createBoardCollectionSource'

export type BoardMetadataSource = BoardCollectionSource<BoardMetadata>

type BoardFetcher = () => Promise<readonly BoardMetadata[]>

function compareBoards(left: BoardMetadata, right: BoardMetadata): number {
  const leftOpenedAt = left.lastOpenedAt ?? left.updatedAt ?? left.createdAt
  const rightOpenedAt = right.lastOpenedAt ?? right.updatedAt ?? right.createdAt
  return rightOpenedAt - leftOpenedAt || right.id.localeCompare(left.id)
}

export function createBoardMetadataSource(fetchBoards: BoardFetcher = listBoards): BoardMetadataSource {
  return createBoardCollectionSource(fetchBoards, (boards) => boards, compareBoards)
}

export const boardMetadataSource = createBoardMetadataSource()
