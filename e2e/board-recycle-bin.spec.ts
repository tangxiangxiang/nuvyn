import type { BoardTrashKey } from '../shared/boardProtocol'
import { expect, test } from './fixtures/auth'
import { deleteBoardIfExists, getBoard, uniqueBoardTitle } from './helpers/board'

test('Settings restores the original whiteboard and confirms permanent deletion', async ({ page, request }) => {
  const title = uniqueBoardTitle('Recycled board')
  const created = await request.post('/api/board', { data: { title } })
  expect(created.status()).toBe(201)
  const original = (await created.json()) as Awaited<ReturnType<typeof getBoard>>
  const { id } = original.metadata
  const url = '/api/board/' + encodeURIComponent(id)

  try {
    expect((await request.delete(url)).status()).toBe(204)
    await page.goto('/board')
    await expect(page.getByTestId('board-home')).toBeVisible()
    const boardCard = page.locator(`[data-board-id="${id}"]`)
    await expect(boardCard).toHaveCount(0)

    const settings = page.getByRole('dialog', { name: /设置|Settings/ })
    const bin = settings.getByRole('region', { name: /白板回收站|Board recycle bin/ })
    const openBin = async () => {
      await page.getByTestId('account-button').click()
      await page.getByTestId('account-settings').click()
      await settings.getByRole('button', { name: /^(回收站|Recycle bin)$/ }).click()
      await expect(bin).toBeVisible()
    }
    await openBin()
    const row = bin.getByRole('listitem').filter({ hasText: title })
    await expect(row).toContainText(/剩余 30 天|30 days left/)
    await row.getByRole('button', { name: /^(恢复|Restore):|^恢复：/ }).click()
    await expect(row).toHaveCount(0)
    await expect(bin).toBeVisible()
    expect(await getBoard(request, id)).toMatchObject({
      metadata: { id, title, createdAt: original.metadata.createdAt },
      sceneRecord: { scene: original.sceneRecord.scene, revision: original.sceneRecord.revision },
    })

    await settings.getByRole('button', { name: /^(关闭|Close)$/ }).click()
    await expect(boardCard).toBeVisible()
    await boardCard.getByRole('button', { name: /白板操作|Board actions/ }).click()
    await page.getByText(/^(删除|Delete)$/, { exact: true }).last().click()
    const trashConfirmation = page.getByRole('dialog').last()
    await trashConfirmation.getByRole('button', { name: /确定|Confirm/ }).click()
    await expect(boardCard).toHaveCount(0)

    await openBin()
    await row.getByRole('button', { name: /^(彻底删除：|Delete permanently:)/ }).click()
    const purgeConfirmation = page.getByRole('dialog').last()
    await expect(purgeConfirmation).toBeVisible()
    await purgeConfirmation.getByRole('button', { name: /^(取消|Cancel)$/ }).click()
    await expect(row).toBeVisible()
    await row.getByRole('button', { name: /^(彻底删除：|Delete permanently:)/ }).click()
    const { boards } = await (await request.get('/api/board/trash')).json() as { boards: BoardTrashKey[] }
    const confirmed = boards.find(board => board.id === id)!
    expect((await request.post(`/api/board/trash/${id}/restore`, {
      data: { expectedDeletedAt: confirmed.deletedAt },
    })).status()).toBe(200)
    expect((await request.delete(url)).status()).toBe(204)
    await purgeConfirmation.getByRole('button', { name: /^(彻底删除|Delete permanently)$/ }).click()
    await expect(bin.getByText(/请核对刷新后的列表|Review the refreshed list/)).toBeVisible()
    await expect(row).toBeVisible()

    await row.getByRole('button', { name: /^(彻底删除：|Delete permanently:)/ }).click()
    await purgeConfirmation.getByRole('button', { name: /^(彻底删除|Delete permanently)$/ }).click()
    await expect(row).toHaveCount(0)
    const purged = await request.get(url)
    expect(purged.status()).toBe(404)
    expect(await purged.json()).toMatchObject({ code: 'BOARD_NOT_FOUND' })
  } finally {
    await deleteBoardIfExists(request, id)
  }
})
