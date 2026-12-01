import { describe, expect, it } from 'vitest'
import { BOARD_MAX_ZOOM, BOARD_MIN_ZOOM } from '../../../../shared/boardProtocol'
import {
  boardViewportTargetRect,
  isBoardViewport,
  resolveResponsiveBoardViewport,
  viewportDimensionsMatch,
} from '../viewport'

describe('Board portable viewport', () => {
  const source = {
    centerX: -12000,
    centerY: 8000,
    zoom: 1.2,
    viewportWidth: 1200,
    viewportHeight: 800,
  }

  it('preserves the scene center and resolves zoom from the limiting viewport dimension', () => {
    const resolved = resolveResponsiveBoardViewport(source, 400, 900)!
    expect(resolved).toMatchObject({
      centerX: -12000,
      centerY: 8000,
      viewportWidth: 400,
      viewportHeight: 900,
    })
    expect(resolved.zoom).toBeCloseTo(0.4)
  })

  it('resolves each resize from the unchanged stable reference instead of compounding scales', () => {
    const mobile = resolveResponsiveBoardViewport(source, 400, 900)!
    expect(resolveResponsiveBoardViewport(source, 1200, 800)?.zoom).toBeCloseTo(1.2)
    expect(resolveResponsiveBoardViewport(source, 390, 844)?.zoom).toBeCloseTo(0.39)
    expect(mobile.centerX).toBe(source.centerX)
    expect(resolveResponsiveBoardViewport(source, 1200, 800)?.zoom).toBe(source.zoom)
  })

  it('clamps zoom to the Excalidraw engine limits without moving the center', () => {
    expect(resolveResponsiveBoardViewport({ ...source, zoom: 1 }, 10, 10)?.zoom).toBe(BOARD_MIN_ZOOM)
    expect(resolveResponsiveBoardViewport({ ...source, zoom: 20 }, 10000, 10000)?.zoom).toBe(BOARD_MAX_ZOOM)
    expect(resolveResponsiveBoardViewport(source, 0, 800)).toBeNull()
  })

  it('creates a centered scene-space target rectangle', () => {
    const rect = boardViewportTargetRect(source)
    expect(rect.x + rect.width / 2).toBe(source.centerX)
    expect(rect.y + rect.height / 2).toBe(source.centerY)
    expect(rect.width * source.zoom).toBeCloseTo(source.viewportWidth)
    expect(rect.height * source.zoom).toBeCloseTo(source.viewportHeight)
  })

  it('validates positive CSS viewport dimensions and engine zoom bounds', () => {
    expect(isBoardViewport(source)).toBe(true)
    expect(isBoardViewport({ ...source, viewportWidth: 0 })).toBe(false)
    expect(isBoardViewport({ ...source, zoom: 0.09 })).toBe(false)
    expect(isBoardViewport({ ...source, devicePixelRatio: 2 })).toBe(false)
    expect(viewportDimensionsMatch(source, { viewportWidth: 1201, viewportHeight: 800 })).toBe(true)
    expect(viewportDimensionsMatch(source, { viewportWidth: 1200, viewportHeight: 850 })).toBe(false)
  })
})
