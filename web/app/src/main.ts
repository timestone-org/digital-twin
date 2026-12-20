/** @fileoverview 应用挂载入口，负责初始化全局功能并挂载根组件。 */
import { createApp } from 'vue'
import { createPinia } from 'pinia'

import App from './App.vue'
import { installAiAssistant } from './bootstrap/ai'
import { installTwinModelHost } from './bootstrap/twinModelHost'
import { router } from './router'
import './styles/tailwind.css'
import '@dt/tokens/fonts.scss'
import './styles/index.scss'
import '@dt/tokens/decor.scss'

installAiAssistant()
installTwinModelHost()

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount('#app')
