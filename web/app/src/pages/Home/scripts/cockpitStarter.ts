/** @fileoverview 将三列驾驶舱预设布局与标题组装为新大屏配置包。 */
import type { DashboardExportPayload } from '@dt/contracts'

import layout from '@/assets/dashboards/cockpit-layout.json'
import { GLASS_STYLE } from '@/features/dashboard/cardStyleVariants'

/**
 * 为新大屏生成包含驾驶舱预设布局与主题的配置包。
 * @param name 大屏名称
 */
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
