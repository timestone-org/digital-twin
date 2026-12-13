/** @fileoverview 真实构建关键页面在深浅主题下的 axe 检查。 */
import { expect, test } from '@playwright/test'
import axe from 'axe-core'
import type { AxeResults, Result } from 'axe-core'

import { previewOrigin, targets, useRouteFixtures } from './routes'

declare global {
  interface Window {
    axe: { run(): Promise<AxeResults> }
  }
}

const themes = [
  { id: 'dark-tech', scheme: 'dark' },
  { id: 'light', scheme: 'light' },
] as const

function evidence(result: Result) {
  return {
    rule: result.id,
    impact: result.impact,
    targets: result.nodes.map(({ target, failureSummary }) => ({
      target,
      failureSummary,
    })),
  }
}

for (const target of targets) {
  for (const theme of themes) {
    test(`${target.name} · ${theme.id}`, async ({ page }, info) => {
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const unexpected = await useRouteFixtures(page, theme.id, target.signedIn)
      const url = `${previewOrigin}${target.path}`
      await page.goto(url)
      await expect(page).toHaveURL(url)
      await expect(target.ready(page)).toBeVisible()
      await expect(page.locator('html')).toHaveCSS('color-scheme', theme.scheme)
      await page.evaluate(() => document.fonts.ready)

      await page.addScriptTag({ content: axe.source })
      const { violations, incomplete, testEngine } = await page.evaluate(() =>
        window.axe.run(),
      )
      await info.attach('axe', {
        body: JSON.stringify({
          engine: testEngine,
          violations: violations.map(evidence),
          incomplete: incomplete.map(evidence),
        }),
        contentType: 'application/json',
      })
      expect(
        violations
          .filter(
            ({ id, impact }) =>
              impact === 'serious' ||
              impact === 'critical' ||
              target.blockingRules?.includes(id),
          )
          .map(evidence),
      ).toEqual([])
      await target.verifyControls?.(page)
      expect(unexpected).toEqual([])
      expect(errors).toEqual([])
    })
  }
}

for (const theme of themes) {
  test(`长标题和连续编码不挤压表单控件 · ${theme.id}`, async ({ page }) => {
    const unexpected = await useRouteFixtures(page, theme.id, true)
    await page.goto(`${previewOrigin}/ai/modeling/pipelines`)
    const trigger = page.getByRole('button', {
      name: '新建工作流',
      exact: true,
    })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: '新建工作流' })
    const close = dialog.getByRole('button', { name: '关闭', exact: true })
    const submit = dialog.getByRole('button', { name: '创建并进入流程图' })
    await expect(close).toBeVisible()
    await page.evaluate(() => document.fonts.ready)
    const initialWidth = await close.evaluate((button) => button.clientWidth)
    const longCode = '冷站_' + 'AHU_1234567890_'.repeat(16)
    for (const selector of ['.dt-modal__title', '.dt-field__hint']) {
      await dialog
        .locator(selector)
        .first()
        .evaluate((label, value) => {
          label.textContent = value
        }, longCode)
    }
    expect
      .soft(await close.evaluate((button) => button.clientWidth))
      .toBe(initialWidth)
    const body = dialog.locator('.dt-modal__body')
    expect(
      await body.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1)
    await expect(submit).toBeInViewport({ ratio: 1 })
    await close.click()
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    expect(unexpected).toEqual([])
  })
}
