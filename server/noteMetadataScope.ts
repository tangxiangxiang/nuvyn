import { classifyDiaryPath } from '../shared/diaryProtocol.js'

// The filesystem scan also supports legacy names outside editor slug syntax.
// Exclude the whole namespace, including aliases on case-insensitive volumes.
export function isNoteMetadataPath(path: string): boolean {
  return classifyDiaryPath(path.toLowerCase().replace(/\.md$/, '')) === 'outside'
}
