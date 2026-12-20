/**
 * @fileoverview @dt/ui 的 Storybook 构建与插件装配。
 */
import vue from '@vitejs/plugin-vue'
import { mergeConfig } from 'vite'
import type { StorybookConfig } from '@storybook/vue3-vite'

const config: StorybookConfig = {
  framework: { name: '@storybook/vue3-vite', options: {} },
  stories: ['../stories/**/*.stories.ts'],
  addons: ['@storybook/addon-docs', '@storybook/addon-a11y'],
  core: { disableTelemetry: true },

  /**
   * 扩展 Storybook 的 Vite 配置以支持 Vue 单文件组件编译。
   * @param base Storybook 生成的基础 Vite 配置
   */
  viteFinal: (base) =>
    mergeConfig(base, {
      plugins: [vue()],
      css: { preprocessorOptions: { scss: { api: 'modern-compiler' } } },
    }),
}

export default config
