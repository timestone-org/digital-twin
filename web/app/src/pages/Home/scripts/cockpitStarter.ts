/** @fileoverview 将三列驾驶舱布局与用户填写的标题组装成标准导入包。 */
import type { DashboardExportPayload } from '@dt/contracts'

import layout from '@/assets/dashboards/cockpit-layout.json'
import { GLASS_STYLE } from '@/features/dashboard/cardStyleVariants'

/** 为新大屏创建独立的布局、主题和卡片配置。 */
export function cockpitStarter(name: string): DashboardExportPayload {
  return {
    name,
    description: null,
    schemaVersion: 1,
    designWidth: layout.designWidth,
    designHeight: layout.designHeight,
    themeJson: { __base: 'cockpit-glass' },
    chromeJson: { card: { ...GLASS_STYLE }, editor: { units: 'px' } },
    nodes: layout.nodes.map((node) => ({
      ...node,
      configJson:
        node.clientKey === 'screen-title'
          ? { ...node.configJson, text: name }
          : node.configJson,
      zIndex: 0,
      isVisible: true,
      bindings: [],
    })),
  }
}
