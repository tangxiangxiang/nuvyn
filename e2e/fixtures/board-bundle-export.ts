// Served by the test Vite instance; generate the source with the real Board
// exporter and the Excalidraw font assets available to a normal browser.
import { convertToExcalidrawElements, FONT_FAMILY } from '@excalidraw/excalidraw'
import { exportExcalidrawSvg } from '../../src/features/board/engine/excalidraw/export'

export async function exportChineseBoardFixture(): Promise<string> {
  const elements = convertToExcalidrawElements([
    { type: 'rectangle', x: 10, y: 10, width: 140, height: 80, strokeColor: '#1971c2', roughness: 0 },
    { type: 'arrow', x: 150, y: 45, points: [[0, 0], [75, 0]], endArrowhead: 'arrow', roughness: 0 },
    { type: 'line', x: 10, y: 95, points: [[0, 0], [140, 0]], roughness: 0 },
    { type: 'text', x: 20, y: 27, text: '线程死锁', fontFamily: FONT_FAMILY.Xiaolai, fontSize: 27, strokeColor: '#e03131' },
  ])
  return (await exportExcalidrawSvg({ elements, appState: { viewBackgroundColor: '#ffffff' }, files: {} })).text()
}
