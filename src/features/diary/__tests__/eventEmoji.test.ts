import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EVENT_EMOJI, eventEmojiSource } from '../eventEmoji'
import { FLUENT_EVENT_EMOJI_CATALOG } from '../generated/fluentEventEmojiCatalog'
import { FLUENT_EVENT_EMOJI_CODES } from '../generated/fluentEventEmojiCodes'

const publicRoot = resolve('public')

describe('Fluent event Emoji catalog', () => {
  it('keeps the pinned complete catalog and every local asset accessible', () => {
    const codes = FLUENT_EVENT_EMOJI_CODES.split(' ')
    expect(new Set(codes).size).toBe(3145)
    expect(FLUENT_EVENT_EMOJI_CATALOG).toHaveLength(3145)
    expect(new Set(FLUENT_EVENT_EMOJI_CATALOG.map(entry => entry[1])).size).toBe(9)
    expect(readdirSync(join(publicRoot, 'emoji/fluent')).sort()).toEqual(codes.map(code => `${code}.svg`).sort())
    const sources = FLUENT_EVENT_EMOJI_CATALOG.map(([glyph]) => eventEmojiSource(glyph))
    expect(new Set(sources).size).toBe(3145)
    expect(sources.every(source => source && existsSync(join(publicRoot, source)))).toBe(true)
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    expect(FLUENT_EVENT_EMOJI_CATALOG.every(([glyph]) => [...segmenter.segment(glyph)].length === 1)).toBe(true)
  })

  it('preserves legacy event presets and supports animals, skin tones and Chinese keywords', () => {
    for (const { glyph, asset } of EVENT_EMOJI) expect(eventEmojiSource(glyph)).toBe(`/emoji/event-${asset}.svg`)
    expect(eventEmojiSource('🐕')).toBe('/emoji/fluent/1f415.svg')
    expect(eventEmojiSource('👍🏻')).toBe('/emoji/fluent/1f44d-1f3fb.svg')
    expect(eventEmojiSource('not an emoji')).toBeUndefined()
    expect(FLUENT_EVENT_EMOJI_CATALOG.find(([glyph]) => glyph === '🐕')?.[3]).toContain('小狗')
  })
})
