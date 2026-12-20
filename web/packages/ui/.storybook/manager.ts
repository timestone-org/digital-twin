/**
 * @fileoverview 配置 Storybook 管理界面为深色主题。
 */
import { addons } from 'storybook/manager-api'
import { themes } from 'storybook/theming'

addons.setConfig({ theme: themes.dark })
