import { BOARD_MAX_ZOOM, BOARD_MIN_ZOOM, type BoardViewport } from '../../../shared/boardProtocol'

export interface BoardViewportRect {
  x: number
  y: number
  width: number
  height: number
}

export function isBoardViewport(value: unknown): value is BoardViewport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const viewport = value as Record<string, unknown>
  const allowedFields = new Set(['centerX', 'centerY', 'zoom', 'viewportWidth', 'viewportHeight'])
  if (Object.keys(viewport).some((key) => !allowedFields.has(key))) return false
  return typeof viewport.centerX === 'number'
    && Number.isFinite(viewport.centerX)
    && typeof viewport.centerY === 'number'
    && Number.isFinite(viewport.centerY)
    && typeof viewport.zoom === 'number'
    && Number.isFinite(viewport.zoom)
    && (viewport.zoom as number) >= BOARD_MIN_ZOOM
    && (viewport.zoom as number) <= BOARD_MAX_ZOOM
    && typeof viewport.viewportWidth === 'number'
    && Number.isFinite(viewport.viewportWidth)
    && (viewport.viewportWidth as number) > 0
    && typeof viewport.viewportHeight === 'number'
    && Number.isFinite(viewport.viewportHeight)
    && (viewport.viewportHeight as number) > 0
}

export function viewportDimensionsMatch(
  left: Pick<BoardViewport, 'viewportWidth' | 'viewportHeight'>,
  right: Pick<BoardViewport, 'viewportWidth' | 'viewportHeight'>,
): boolean {
  const matches = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(2, a * 0.01)
  return matches(left.viewportWidth, right.viewportWidth)
    && matches(left.viewportHeight, right.viewportHeight)
}

export function resolveResponsiveBoardViewport(
  source: BoardViewport,
  viewportWidth: number,
  viewportHeight: number,
): BoardViewport | null {
  if (!isBoardViewport(source)
    || !Number.isFinite(viewportWidth)
    || !Number.isFinite(viewportHeight)
    || viewportWidth <= 0
    || viewportHeight <= 0) return null

  const scale = Math.min(
    viewportWidth / source.viewportWidth,
    viewportHeight / source.viewportHeight,
  )
  const zoom = Math.max(BOARD_MIN_ZOOM, Math.min(BOARD_MAX_ZOOM, source.zoom * scale))
  return {
    centerX: source.centerX,
    centerY: source.centerY,
    zoom,
    viewportWidth,
    viewportHeight,
  }
}

export function boardViewportTargetRect(viewport: BoardViewport): BoardViewportRect {
  const width = viewport.viewportWidth / viewport.zoom
  const height = viewport.viewportHeight / viewport.zoom
  return {
    x: viewport.centerX - width / 2,
    y: viewport.centerY - height / 2,
    width,
    height,
  }
}
