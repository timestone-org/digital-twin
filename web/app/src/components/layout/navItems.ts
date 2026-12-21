/** @fileoverview 左侧导航清单与权限码读取辅助定义。 */

import { PERMISSION_CODES } from '@dt/contracts'
import { runtimePermissions } from '@/config/runtimeGroups'
import { AI_ENABLED } from '@/config/app'
import { isAiPageEnabled } from '@/config/aiFeatures'

/** 导航树中的叶子项或分组项定义。 */
export interface NavItem {
  key: string
  label: string
  icon: string
  /** 叶子项的目标路由路径。 */
  to?: string
  /** 可见所需的权限码集合，缺省表示人人可见。 */
  permission?: readonly string[]
  children?: NavItem[]
}

// 全量左侧导航菜单定义
const ALL_NAV_ITEMS: readonly NavItem[] = [
  { key: 'home', label: '工作台', icon: 'layout-grid', to: '/' },
  {
    key: 'assets',
    label: '素材库',
    icon: 'image',
    to: '/assets',
    permission: [PERMISSION_CODES.assetView],
  },
  {
    key: 'knowledge',
    label: '知识库',
    icon: 'search',
    children: [
      {
        key: 'knowledge-manage',
        label: '知识库管理',
        icon: 'folder-open',
        to: '/knowledge',
        permission: [PERMISSION_CODES.knowledgeUse],
      },
      {
        key: 'knowledge-chat',
        label: '知识库对话',
        icon: 'sparkles',
        to: '/knowledge/chat',
        permission: [PERMISSION_CODES.knowledgeUse],
      },
    ],
  },
  {
    key: 'collect',
    label: '数据采集',
    icon: 'gauge',
    children: [
      {
        key: 'collect-opcua',
        label: 'OPC UA 采集',
        icon: 'activity',
        to: '/collect/opcua',
        permission: [PERMISSION_CODES.collectView],
      },
      {
        key: 'collect-modbus-tcp',
        label: 'Modbus TCP 采集',
        icon: 'activity',
        to: '/collect/modbus-tcp',
        permission: [PERMISSION_CODES.collectView],
      },
      {
        key: 'collect-s7',
        label: '西门子 S7 采集',
        icon: 'activity',
        to: '/collect/s7',
        permission: [PERMISSION_CODES.collectView],
      },
      {
        key: 'collect-http',
        label: 'HTTP / HTTPS 采集',
        icon: 'activity',
        to: '/collect/http',
        permission: [PERMISSION_CODES.collectView],
      },
    ],
  },
  {
    key: 'datasets',
    label: '数据台账',
    icon: 'table',
    to: '/datasets',
    permission: [PERMISSION_CODES.datasetView],
  },
  {
    key: 'formulas',
    label: '公式库',
    icon: 'type',
    to: '/formulas',
    permission: [PERMISSION_CODES.formulaView],
  },
  {
    key: 'modeling',
    label: '分析建模',
    icon: 'workflow',
    children: [
      {
        key: 'modeling-workflows',
        label: '工作流',
        icon: 'workflow',
        to: '/modeling/pipelines',
        permission: [PERMISSION_CODES.modelingView],
      },
      {
        key: 'modeling-runs',
        label: '训练记录',
        icon: 'activity',
        to: '/modeling/runs',
        permission: [PERMISSION_CODES.modelingView],
      },
      {
        key: 'modeling-models',
        label: '训练模型与公式',
        icon: 'layers',
        to: '/modeling/models',
        permission: [PERMISSION_CODES.modelingView],
      },
      {
        key: 'modeling-services',
        label: '已发布模型',
        icon: 'share',
        to: '/modeling/services',
        permission: [PERMISSION_CODES.modelingView],
      },
    ],
  },
  {
    key: 'trend',
    label: '趋势分析',
    icon: 'chart-line',
    to: '/trend',
    permission: [PERMISSION_CODES.collectView, PERMISSION_CODES.datasetView],
  },
  {
    key: 'reports',
    label: '自动报告',
    icon: 'calendar',
    children: [
      {
        key: 'report-templates',
        label: '报告模板',
        icon: 'table',
        to: '/reports',
        permission: [PERMISSION_CODES.reportView],
      },
      {
        key: 'report-renders',
        label: '生成记录',
        icon: 'activity',
        to: '/reports/renders',
        permission: [PERMISSION_CODES.reportView],
      },
      {
        key: 'report-schedules',
        label: '定时规则',
        icon: 'calendar',
        to: '/reports/schedules',
        permission: [PERMISSION_CODES.reportView],
      },
    ],
  },
  {
    key: 'hvac',
    label: '空调管理',
    icon: 'snowflake',
    children: [
      {
        key: 'hvac-units',
        label: '空调台账',
        icon: 'list-checks',
        to: '/hvac/units',
        permission: [PERMISSION_CODES.acView],
      },
      {
        key: 'hvac-startups',
        label: '开关机事件',
        icon: 'activity',
        to: '/hvac/startups',
        permission: [PERMISSION_CODES.acView],
      },
      {
        key: 'hvac-prediction-studio',
        label: '预测工作台',
        icon: 'activity',
        to: '/hvac/prediction-studio',
        permission: [PERMISSION_CODES.acView],
      },
      {
        key: 'hvac-spaces',
        label: '空间配置',
        icon: 'building',
        to: '/hvac/spaces',
        permission: [PERMISSION_CODES.acView],
      },
    ],
  },
  {
    key: 'tools',
    label: '工具',
    icon: 'layout-grid',
    children: [
      {
        key: 'hierarchy',
        label: '层级图',
        icon: 'network',
        to: '/tools/hierarchy',
        permission: [PERMISSION_CODES.hierarchyView],
      },
      {
        key: 'opcua-servers',
        label: 'OPC UA 服务端',
        icon: 'activity',
        to: '/tools/opcua-servers',
        permission: [PERMISSION_CODES.opcuaView],
      },
    ],
  },
  {
    key: 'system',
    label: '系统管理',
    icon: 'settings',
    children: [
      {
        key: 'runtime-params',
        label: '运行参数',
        icon: 'settings',
        to: '/system/runtime-params',
        permission: runtimePermissions,
      },
      {
        key: 'users',
        label: '用户管理',
        icon: 'users',
        to: '/system/users',
        permission: [PERMISSION_CODES.userView],
      },
      {
        key: 'roles',
        label: '角色管理',
        icon: 'shield-check',
        to: '/system/roles',
        permission: [PERMISSION_CODES.userView, PERMISSION_CODES.roleManage],
      },
      {
        key: 'permissions',
        label: '权限目录',
        icon: 'key-round',
        to: '/system/permissions',
        permission: [
          PERMISSION_CODES.userView,
          PERMISSION_CODES.roleManage,
          PERMISSION_CODES.routeRuleManage,
        ],
      },
      {
        key: 'route-rules',
        label: '路由规则',
        icon: 'route',
        to: '/system/route-rules',
        permission: [PERMISSION_CODES.routeRuleView],
      },
      {
        key: 'api-keys',
        label: 'API 密钥',
        icon: 'lock',
        to: '/system/api-keys',
        permission: [PERMISSION_CODES.userView],
      },
      {
        key: 'models',
        label: '模型管理',
        icon: 'sparkles',
        to: '/system/models',
        permission: [PERMISSION_CODES.llmView],
      },
    ],
  },
]

// 按特性开关过滤后的左侧导航菜单
export const NAV_ITEMS: readonly NavItem[] = ALL_NAV_ITEMS.flatMap((item) => {
  if (!item.children) return isAiPageEnabled(item.to, AI_ENABLED) ? [item] : []
  const children = item.children.filter((child) =>
    isAiPageEnabled(child.to, AI_ENABLED),
  )
  return children.length ? [{ ...item, children }] : []
})

/**
 * 获取导航项声明的权限码列表。
 * @param item 导航项定义
 */
export function navPermissionCodes(item: NavItem): readonly string[] {
  return item.permission ?? []
}
