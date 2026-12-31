/** @fileoverview 验证信息牌样式契约中显式卡宽上限、标签自适应宽度与窄牌换行规则。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeTwinConfig, TWIN_PANEL_VARIANTS } from '@dt/twin-config'
import { compileString } from 'sass-embedded'
import { afterEach, expect, it } from 'vitest'
import { buildPanelCard, paintPanelField } from '../src/panelCard'

// 编译后的信息牌样式表文本
const CSS = compileString(
  readFileSync(
    join(process.cwd(), 'packages/three-core/src/styles/panel.scss'),
    'utf8',
  ),
).css

afterEach(() => {
  document.body.replaceChildren()
})

/** 验证显式配置卡宽可突破自适应牌面的默认最大宽度。 */
it('显式卡宽可以超过自适应牌面的上限', () => {
  const stylesheet = document.createElement('style')
  stylesheet.textContent = CSS
  document.body.append(stylesheet)
  const panel = normalizeTwinConfig({
    panels: [{ id: 'wide', style: { width: 840 } }],
  }).panels[0]
  if (!panel) throw new Error('缺少信息牌')
  const { mount, card } = buildPanelCard(panel)
  document.body.append(mount)
  expect(getComputedStyle(card).maxWidth).toBe('840px')
})

/** 验证全部变体的标签按内容宽度排列且窄牌读数允许换行。 */
it.each(TWIN_PANEL_VARIANTS)(
  '%s 标签按实际内容参与行宽计算，不额外预占固定字数',
  (variant) => {
    const stylesheet = document.createElement('style')
    stylesheet.textContent = CSS
    document.body.append(stylesheet)
    const panel = normalizeTwinConfig({
      panels: [
        {
          id: 'p',
          style: { variant, width: 0, columns: 2 },
          fields: [
            { key: 'temperature', label: '混风温度', unit: '℃', decimals: 2 },
          ],
        },
      ],
    }).panels[0]
    if (!panel) throw new Error('缺少信息牌')
    const { mount, fields } = buildPanelCard(panel)
    document.body.append(mount)
    for (const view of fields) {
      paintPanelField(view, { 'p::temperature': { value: 19.12 } })
    }
    const label = mount.querySelector('.twin-panel__label')
    const line = mount.querySelector('.twin-panel__line')
    const value = mount.querySelector('.twin-panel__value')
    if (!label || !line || !value) throw new Error('缺少字段行')

    expect(getComputedStyle(label).flexBasis).toBe('auto')
    expect(getComputedStyle(line).flexWrap).toBe('wrap')
    expect(getComputedStyle(value).overflowWrap).toBe('anywhere')
  },
)
