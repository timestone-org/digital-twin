/**
 * @fileoverview Storybook 预览画布全局配置，注册设计 token、换肤工具栏与文档主题。
 */
import { applyTheme, DEFAULT_THEME_ID, listThemes } from '@dt/tokens'
import { themes } from 'storybook/theming'
import type { Decorator, Preview } from '@storybook/vue3-vite'

import '@dt/tokens/fonts.scss'
import '@dt/tokens/tokens.scss'
import './preview.scss'

// 可选主题工具栏条目
const THEME_ITEMS = listThemes().map((theme) => ({
  value: theme.id,
  title: `${theme.name}（${theme.mode === 'dark' ? '深色' : '浅色'}）`,
}))

/**
 * 从 Storybook 全局参数中解析主题标识，缺失或非法时回退默认主题。
 * @param globals 当前 story 的全局参数字典
 */
function themeIdOf(globals: Record<string, unknown>): string {
  const value = globals['theme']
  return typeof value === 'string' ? value : DEFAULT_THEME_ID
}

/**
 * 将当前选中的主题应用到画布文档根节点的装饰器。
 * @param _story 待渲染的 story 函数
 * @param context 当前 story 的上下文对象
 */
const withTheme: Decorator = (_story, context) => {
  applyTheme(document.documentElement, themeIdOf(context.globals))
  return { template: '<div class="sb-canvas"><story /></div>' }
}

const preview: Preview = {
  decorators: [withTheme],
  tags: ['autodocs'],
  initialGlobals: { theme: DEFAULT_THEME_ID },
  globalTypes: {
    theme: {
      description: '换肤：写文档根的内联 CSS 变量，覆盖 tokens.scss 的 :root',
      toolbar: {
        title: '主题',
        icon: 'paintbrush',
        items: THEME_ITEMS,
        dynamicTitle: true,
      },
    },
  },
  parameters: {
    layout: 'padded',
    docs: { theme: themes.dark },
    controls: {
      matchers: { color: /(background|color)$/i, date: /Date$/i },
      expanded: true,
    },
    options: {
      storySort: { order: ['通用', '表单', '数据展示', '反馈', '浮层', '*'] },
    },
  },
}

export default preview
