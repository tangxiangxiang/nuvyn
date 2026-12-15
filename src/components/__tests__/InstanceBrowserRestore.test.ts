// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { useI18n } from '../../composables/useI18n'
import SetupInstanceMigration from '../SetupInstanceMigration.vue'
import InstanceBrowserRestore from '../InstanceBrowserRestore.vue'

afterEach(() => vi.unstubAllGlobals())

it('keeps verification available but offers no replacement over retained storage', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ enabled: false, retainedRollback: true })))
  const view = mount(SetupInstanceMigration, { props: { bootstrapToken: 'fixture' } })
  await flushPromises()
  expect(view.get('[role=status]').text()).toBe(useI18n().t('migration.restore_retained'))
  expect(view.find('#migration-setup-file').exists()).toBe(true)
  expect(view.find('#setup-restore-file').exists()).toBe(false)
  expect(view.find('details').exists()).toBe(false)
  view.unmount()
})

it('hides Setup back while confirming a restore and waiting for restart', async () => {
  let finishConfirm!: (response: Response) => void
  const confirmResponse = new Promise<Response>(resolve => { finishConfirm = resolve })
  const fetch = vi.fn((_url: string, init: RequestInit) => {
    if (init.method === 'POST') return Promise.resolve(Response.json({
      result: 'package-verified', id: 'fixture', snapshotAt: '2026-12-15T00:00:00Z',
      schemaVersion: 68, completeness: 'complete', pairing: 'paired',
    }))
    if (init.method === 'PUT') return confirmResponse
    return new Promise<Response>(() => {})
  })
  vi.stubGlobal('fetch', fetch)
  const view = mount(InstanceBrowserRestore, {
    props: { bootstrapToken: 'fixture' },
    slots: { back: '<button type="button" data-test="setup-back">Back</button>' },
  })
  try {
    const back = '[data-test="setup-back"]'
    expect(view.find(back).exists()).toBe(true)
    const file = view.get('#setup-restore-file')
    Object.defineProperty(file.element, 'files', { value: [new File(['test'], 'fixture.nuvyn')] })
    await file.trigger('change')
    await view.get('#setup-restore-package').setValue('fixture-password')
    await view.get('form').trigger('submit')
    await flushPromises()
    expect(view.find(back).exists()).toBe(true)
    await view.get('[role=checkbox]').trigger('click')
    await view.get('form').trigger('submit')
    expect(view.find(back).exists()).toBe(false)
    finishConfirm(new Response(null, { status: 202 }))
    await flushPromises()
    expect(view.get('[role=status]').text()).toBe(useI18n().t('migration.restore_waiting'))
    expect(view.find(back).exists()).toBe(false)
  } finally {
    view.unmount()
  }
})

it.each([
  ['package-authentication-failed', 'migration.setup_authentication_failed'],
  ['migration-package-invalid', 'migration.setup_invalid'],
  ['reset-storage-unrecognized-entry', 'reset.in_place_blocked'],
  ['reset-windows-handle-unavailable', 'migration.restore_busy_file'],
  ['migration-permission-denied', 'migration.permission_failed'],
  ['reset-filesystem-unsupported', 'migration.restore_filesystem'],
  ['restore-target-master-key-mismatch', 'migration.restore_key'],
  ['insufficient-space', 'migration.restore_space'],
  ['reset-source-changed', 'migration.restore_changed'],
  ['reset-forward-recovery-required', 'migration.restore_recovery'],
  ['partial-package-not-restorable', 'migration.partial_package_not_restorable'],
] as const)('shows a specific import error for %s', async (code, key) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code }, { status: 409 })))
  const view = mount(InstanceBrowserRestore, { props: { bootstrapToken: 'fixture' } })
  const file = view.get('#setup-restore-file')
  Object.defineProperty(file.element, 'files', { value: [new File(['test'], 'fixture.nuvyn')] })
  await file.trigger('change')
  await view.get('#setup-restore-package').setValue('fixture-password')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(view.get('[role=alert]').text()).toBe(useI18n().t(key))
  view.unmount()
})
