// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Router } from 'vue-router'
import { createGoBackChord, goBackInWorkspace } from '../goBack'

function routerAt(back: unknown, current = '/note/example', workspace = true, desktopOnly = false) {
  const router = {
    options: { history: { state: { back } } },
    currentRoute: { value: { fullPath: current } },
    resolve: (path: string) => ({ fullPath: path, meta: { workspace, desktopOnly } }),
    back: vi.fn(),
    replace: vi.fn(),
  }
  return { router: router as unknown as Router, back: router.back, replace: router.replace }
}

describe('Go Back workspace history', () => {
  it('pops the previous in-app entry instead of pushing another route', () => {
    const h = routerAt('/')
    goBackInWorkspace(h.router, '/')
    expect(h.back).toHaveBeenCalledOnce()
    expect(h.replace).not.toHaveBeenCalled()
    const note = routerAt('/note/first?tab=preview#anchor', '/board/example')
    goBackInWorkspace(note.router, '/board')
    expect(note.back).toHaveBeenCalledOnce()
  })

  it.each([null, '/login', 'https://example.com', '//example.com', '/unknown'])(
    'never leaves the workspace for invalid history %s', back => {
      const h = routerAt(back)
      goBackInWorkspace(h.router, '/')
      expect(h.back).not.toHaveBeenCalled()
      expect(h.replace).toHaveBeenCalledWith('/')
    },
  )

  it('allows phone Home history but rejects desktop-only Projects history', () => {
    const unavailable = routerAt('/note/missing', '/ledger', false)
    goBackInWorkspace(unavailable.router, '/')
    expect(unavailable.replace).toHaveBeenCalledWith('/')
    const phone = routerAt('/', '/ledger')
    goBackInWorkspace(phone.router, '/', true)
    expect(phone.back).toHaveBeenCalledOnce()
    expect(phone.replace).not.toHaveBeenCalled()
    const project = routerAt('/projects', '/ledger', true, true)
    goBackInWorkspace(project.router, '/', true)
    expect(project.back).not.toHaveBeenCalled()
    expect(project.replace).toHaveBeenCalledWith('/')
    const home = routerAt(null, '/')
    goBackInWorkspace(home.router, '/')
    expect(home.replace).not.toHaveBeenCalled()
  })
})

describe('G B chord', () => {
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren() })
  function harness() {
    const goBack = vi.fn()
    const chord = createGoBackChord({ canGoBack: () => true, goBack })
    function press(key: string, init?: KeyboardEventInit, target?: Element) {
      const event = new KeyboardEvent('keydown', { key, cancelable: true, ...init })
      if (target) Object.defineProperty(event, 'target', { value: target })
      chord.onKeydown(event)
      return event
    }
    return { chord, goBack, press }
  }

  it('consumes G then B, but not unrelated or expired keys', () => {
    vi.useFakeTimers()
    const h = harness()
    expect(h.press('G').defaultPrevented).toBe(true)
    expect(h.press('B').defaultPrevented).toBe(true)
    expect(h.goBack).toHaveBeenCalledOnce()
    h.press('g')
    expect(h.press('x').defaultPrevented).toBe(false)
    expect(h.press('b').defaultPrevented).toBe(false)
    h.press('g')
    vi.advanceTimersByTime(701)
    expect(h.press('b').defaultPrevented).toBe(false)
    expect(h.goBack).toHaveBeenCalledTimes(1)
    h.chord.reset()
  })

  it('does not intercept edit targets, focused input, composition, modifiers or modal/menu state', () => {
    const h = harness()
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    expect(h.press('g').defaultPrevented).toBe(false)
    expect(h.press('b').defaultPrevented).toBe(false)
    input.blur()
    expect(h.press('g', { isComposing: true }).defaultPrevented).toBe(false)
    expect(h.press('g', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(h.press('g', { repeat: true }).defaultPrevented).toBe(false)
    for (const role of ['dialog', 'menu']) {
      h.press('g')
      const overlay = document.createElement('div')
      overlay.setAttribute('role', role)
      document.body.append(overlay)
      expect(h.press('b').defaultPrevented).toBe(false)
      overlay.remove()
    }
    const editable = document.createElement('div')
    editable.setAttribute('contenteditable', 'true')
    expect(h.press('g', {}, editable).defaultPrevented).toBe(false)
    expect(h.goBack).not.toHaveBeenCalled()
    h.chord.reset()
  })
})
