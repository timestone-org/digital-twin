/** @fileoverview 定义应用路由表、创建路由实例并安装全局路由守卫。 */

import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

import { PERMISSION_CODES } from '@dt/contracts'
import { runtimePermissions } from '@/config/runtimeGroups'
import { AI_ENABLED } from '@/config/app'
import { isAiPageEnabled } from '@/config/aiFeatures'

import { installAuthGuard } from './guards'

// 大屏及其子编辑器路由所需的通用权限集合
const DASHBOARD_EDITOR_PERMISSIONS = [
  PERMISSION_CODES.dashboardView,
  PERMISSION_CODES.dashboardEdit,
]

// 全量应用路由定义表
const ALL_ROUTES: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: () => import('@/pages/Login/index.vue'),
    meta: { anonymous: true, title: '登录' },
  },
  {
    path: '/public/:publicToken',
    name: 'public-dashboard',
    component: () => import('@/pages/PublicDashboard/index.vue'),
    meta: { anonymous: true, title: '大屏' },
  },
  {
    path: '/',
    name: 'home',
    component: () => import('@/pages/Home/index.vue'),
    meta: { title: '工作台' },
  },
  {
    path: '/profile',
    name: 'profile',
    component: () => import('@/pages/Profile/index.vue'),
    meta: { title: '个人资料' },
  },
  {
    path: '/dashboards',
    redirect: { name: 'home' },
  },
  {
    path: '/dashboards/:dashboardId',
    name: 'dashboard-view',
    component: () => import('@/pages/DashboardView/index.vue'),
    meta: {
      title: '大屏',
      permissions: [PERMISSION_CODES.dashboardView],
    },
  },
  {
    path: '/dashboards/:dashboardId/edit',
    name: 'dashboard-editor',
    component: () => import('@/pages/DashboardEditor/index.vue'),
    meta: {
      title: '大屏编辑器',
      permissions: DASHBOARD_EDITOR_PERMISSIONS,
    },
  },
  {
    path: '/dashboards/:dashboardId/edit/twin/:nodeId',
    name: 'twin-editor',
    component: () => import('@/pages/TwinEditor/index.vue'),
    meta: {
      title: '孪生编辑器',
      permissions: DASHBOARD_EDITOR_PERMISSIONS,
    },
  },
  {
    path: '/dashboards/:dashboardId/edit/twin-2d/:nodeId',
    name: 'twin-2d-editor',
    component: () => import('@/pages/Twin2dEditor/index.vue'),
    meta: {
      title: '2D 孪生编辑器',
      permissions: DASHBOARD_EDITOR_PERMISSIONS,
    },
  },
  {
    path: '/dashboards/:dashboardId/edit/card/:nodeId',
    name: 'card-editor',
    component: () => import('@/pages/CardEditor/index.vue'),
    meta: {
      title: '自定义卡片',
      permissions: DASHBOARD_EDITOR_PERMISSIONS,
    },
  },
  {
    path: '/assets',
    name: 'assets',
    component: () => import('@/pages/Assets/index.vue'),
    meta: {
      title: '素材库',
      permissions: [PERMISSION_CODES.assetView],
    },
  },
  {
    path: '/knowledge',
    name: 'knowledge',
    component: () => import('@/pages/Knowledge/index.vue'),
    meta: {
      title: '知识库',
      permissions: [PERMISSION_CODES.knowledgeUse],
    },
  },
  {
    path: '/knowledge/chat',
    name: 'knowledge-chat',
    component: () => import('@/pages/KnowledgeChat/index.vue'),
    meta: {
      title: '知识库对话',
      permissions: [PERMISSION_CODES.knowledgeUse],
    },
  },
  {
    path: '/collect/opcua',
    name: 'collect-opcua',
    component: () => import('@/pages/Collect/Opcua/index.vue'),
    meta: {
      title: 'OPC UA 采集',
      permissions: [PERMISSION_CODES.collectView],
    },
  },
  {
    path: '/collect/modbus-tcp',
    name: 'collect-modbus-tcp',
    component: () => import('@/pages/Collect/ModbusTcp/index.vue'),
    meta: {
      title: 'Modbus TCP 采集',
      permissions: [PERMISSION_CODES.collectView],
    },
  },
  {
    path: '/collect/s7',
    name: 'collect-s7',
    component: () => import('@/pages/Collect/S7/index.vue'),
    meta: {
      title: '西门子 S7 采集',
      permissions: [PERMISSION_CODES.collectView],
    },
  },
  {
    path: '/collect/http',
    name: 'collect-http',
    component: () => import('@/pages/Collect/Http/index.vue'),
    meta: {
      title: 'HTTP / HTTPS 采集',
      permissions: [PERMISSION_CODES.collectView],
    },
  },
  {
    path: '/datasets',
    name: 'dataset-tables',
    component: () => import('@/pages/Dataset/Tables/index.vue'),
    meta: {
      title: '数据台账',
      permissions: [PERMISSION_CODES.datasetView],
    },
  },
  {
    path: '/datasets/:tableId',
    component: () => import('@/pages/Dataset/TableDetail/index.vue'),
    meta: {
      title: '台账详情',
      permissions: [PERMISSION_CODES.datasetView],
    },
    children: [
      {
        path: '',
        name: 'dataset-table-detail',
        redirect: (to) => ({
          name: 'dataset-table-columns',
          params: { tableId: to.params.tableId },
        }),
      },
      {
        path: 'columns',
        name: 'dataset-table-columns',
        component: () =>
          import('@/pages/Dataset/TableDetail/components/ColumnsPanel.vue'),
        meta: { title: '列配置' },
      },
      {
        path: 'records',
        name: 'dataset-table-records',
        component: () =>
          import('@/pages/Dataset/TableDetail/components/RecordsPanel.vue'),
        meta: { title: '数据' },
      },
      {
        path: 'trend',
        name: 'dataset-table-trend',
        component: () =>
          import('@/pages/Dataset/TableDetail/components/TrendPanel.vue'),
        meta: { title: '趋势' },
      },
    ],
  },
  {
    path: '/formulas',
    name: 'dataset-formulas',
    component: () => import('@/pages/Dataset/Formulas/index.vue'),
    meta: {
      title: '公式库',
      permissions: [PERMISSION_CODES.formulaView],
    },
  },
  {
    path: '/reports',
    name: 'report-templates',
    component: () => import('@/pages/Reports/Templates/index.vue'),
    meta: { title: '自动报告', permissions: [PERMISSION_CODES.reportView] },
  },
  {
    path: '/reports/templates/:templateId',
    name: 'report-editor',
    component: () => import('@/pages/Reports/Editor/index.vue'),
    meta: { title: '编辑报告', permissions: [PERMISSION_CODES.reportView] },
  },
  {
    path: '/reports/renders',
    name: 'report-renders',
    component: () => import('@/pages/Reports/Renders/index.vue'),
    meta: { title: '生成记录', permissions: [PERMISSION_CODES.reportView] },
  },
  {
    path: '/reports/schedules',
    name: 'report-schedules',
    component: () => import('@/pages/Reports/Schedules/index.vue'),
    meta: { title: '定时规则', permissions: [PERMISSION_CODES.reportView] },
  },
  {
    path: '/modeling/pipelines',
    name: 'modeling-pipelines',
    component: () => import('@/pages/Modeling/Pipelines/index.vue'),
    meta: {
      title: '工作流',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    path: '/modeling/pipelines/:pipelineId',
    name: 'modeling-canvas',
    component: () => import('@/pages/Modeling/Canvas/index.vue'),
    meta: {
      title: '画布',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    path: '/modeling/templates',
    name: 'modeling-templates',
    redirect: '/modeling/pipelines',
    meta: {
      title: '工作流模板',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    path: '/modeling/instances',
    name: 'modeling-instances',
    component: () => import('@/pages/Modeling/Instances/index.vue'),
    meta: { title: '模型实例', permissions: [PERMISSION_CODES.modelingView] },
  },
  {
    path: '/modeling/instances/:instanceId',
    name: 'modeling-instance',
    component: () => import('@/pages/Modeling/Instance/index.vue'),
    meta: { title: '模型配置', permissions: [PERMISSION_CODES.modelingView] },
  },
  {
    path: '/modeling/integration',
    name: 'modeling-integration',
    component: () => import('@/pages/Modeling/Integration/index.vue'),
    meta: { title: '第三方接入', permissions: [PERMISSION_CODES.modelingView] },
  },
  {
    path: '/modeling/models',
    name: 'modeling-models',
    component: () => import('@/pages/Modeling/Models/index.vue'),
    meta: {
      title: '模型版本',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    path: '/modeling/runs',
    name: 'modeling-runs',
    component: () => import('@/pages/Modeling/Runs/index.vue'),
    meta: {
      title: '训练记录',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    path: '/modeling/services',
    name: 'modeling-services',
    component: () => import('@/pages/Modeling/Services/index.vue'),
    meta: {
      title: '已发布模型',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    path: '/trend',
    name: 'trend',
    component: () => import('@/pages/Trend/index.vue'),
    meta: {
      title: '趋势分析',
      permissions: [PERMISSION_CODES.collectView, PERMISSION_CODES.datasetView],
      permissionMode: 'any',
    },
  },
  {
    path: '/hvac/units',
    name: 'hvac-units',
    component: () => import('@/pages/Hvac/Units/index.vue'),
    meta: {
      title: '空调台账',
      permissions: [PERMISSION_CODES.acView],
    },
  },
  {
    path: '/hvac/ac-units/:acUnitId/data',
    name: 'hvac-ac-data',
    component: () => import('@/pages/Hvac/AcData/index.vue'),
    meta: {
      title: '空调数据',
      permissions: [PERMISSION_CODES.acView],
    },
  },
  {
    path: '/hvac/startups',
    name: 'hvac-startups',
    component: () => import('@/pages/Hvac/Startups/index.vue'),
    meta: {
      title: '开关机事件',
      permissions: [PERMISSION_CODES.acView],
    },
  },
  {
    path: '/hvac/prediction-studio',
    name: 'hvac-prediction-studio',
    component: () => import('@/pages/Hvac/PredictionStudio/index.vue'),
    meta: { title: '空调预测工作台', permissions: [PERMISSION_CODES.acView] },
  },
  {
    path: '/hvac/models',
    name: 'hvac-models',
    redirect: (to) => ({
      name: 'hvac-prediction-studio',
      query: { ...to.query, view: 'assessment' },
    }),
    meta: {
      title: '达标预测',
      permissions: [PERMISSION_CODES.acView],
    },
  },
  {
    path: '/hvac/models/:modelId',
    name: 'hvac-model-detail',
    component: () => import('@/pages/Hvac/ModelDetail/index.vue'),
    meta: {
      title: '模型详情',
      permissions: [PERMISSION_CODES.acView],
    },
  },
  {
    path: '/hvac/spaces',
    name: 'hvac-spaces',
    component: () => import('@/pages/Hvac/Spaces/index.vue'),
    meta: {
      title: '空间配置',
      permissions: [PERMISSION_CODES.acView],
    },
  },
  {
    path: '/tools/hierarchy',
    name: 'tools-hierarchy',
    component: () => import('@/pages/Tools/Hierarchy/index.vue'),
    meta: { title: '层级图', permissions: [PERMISSION_CODES.hierarchyView] },
  },
  {
    path: '/tools/opcua-servers',
    name: 'tools-opcua-servers',
    component: () => import('@/pages/Tools/OpcuaServers/index.vue'),
    meta: {
      title: 'OPC UA 服务端',
      permissions: [PERMISSION_CODES.opcuaView],
    },
  },
  {
    path: '/tools/opcua-servers/:instanceId',
    component: () => import('@/pages/Tools/OpcuaServerDetail/index.vue'),
    meta: {
      title: 'OPC UA 实例',
      permissions: [PERMISSION_CODES.opcuaView],
    },
    children: [
      {
        path: '',
        name: 'tools-opcua-server-detail',
        redirect: (to) => ({
          name: 'tools-opcua-server-nodes',
          params: { instanceId: to.params.instanceId },
        }),
      },
      {
        path: 'nodes',
        name: 'tools-opcua-server-nodes',
        component: () =>
          import('@/pages/Tools/OpcuaServerDetail/components/NodeExplorer.vue'),
        meta: { title: '地址空间' },
      },
      {
        path: 'sessions',
        name: 'tools-opcua-server-sessions',
        component: () =>
          import('@/pages/Tools/OpcuaServerDetail/components/SessionsPanel.vue'),
        meta: { title: '在线会话' },
      },
      {
        path: 'security',
        name: 'tools-opcua-server-security',
        component: () =>
          import('@/pages/Tools/OpcuaServerDetail/components/SecurityPanel.vue'),
        meta: { title: '接入安全' },
      },
    ],
  },
  {
    path: '/system/runtime-params',
    name: 'system-runtime-params',
    component: () => import('@/pages/System/RuntimeParams/index.vue'),
    meta: {
      title: '运行参数',
      permissions: runtimePermissions,
      permissionMode: 'any',
    },
  },
  {
    path: '/system/users',
    name: 'system-users',
    component: () => import('@/pages/System/Users/index.vue'),
    meta: {
      title: '用户管理',
      permissions: [PERMISSION_CODES.userView],
    },
  },
  {
    path: '/system/roles',
    name: 'system-roles',
    component: () => import('@/pages/System/Roles/index.vue'),
    meta: {
      title: '角色管理',
      permissions: [PERMISSION_CODES.userView, PERMISSION_CODES.roleManage],
      permissionMode: 'any',
    },
  },
  {
    path: '/system/permissions',
    name: 'system-permissions',
    component: () => import('@/pages/System/Permissions/index.vue'),
    meta: {
      title: '权限目录',
      permissions: [
        PERMISSION_CODES.userView,
        PERMISSION_CODES.roleManage,
        PERMISSION_CODES.routeRuleManage,
      ],
      permissionMode: 'any',
    },
  },
  {
    path: '/system/route-rules',
    name: 'system-route-rules',
    component: () => import('@/pages/System/RouteRules/index.vue'),
    meta: {
      title: '路由规则',
      permissions: [PERMISSION_CODES.routeRuleView],
    },
  },
  {
    path: '/system/api-keys',
    name: 'system-api-keys',
    component: () => import('@/pages/System/ApiKeys/index.vue'),
    meta: {
      title: 'API 密钥',
      permissions: [PERMISSION_CODES.userView],
    },
  },
  {
    path: '/system/models',
    name: 'system-models',
    component: () => import('@/pages/System/Models/index.vue'),
    meta: {
      title: '模型管理',
      permissions: [PERMISSION_CODES.llmView],
    },
  },
  {
    path: '/system/assistant',
    redirect: '/system/models',
  },
  {
    path: '/forbidden',
    name: 'forbidden',
    component: () => import('@/pages/Forbidden/index.vue'),
    meta: { title: '无权访问' },
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('@/pages/NotFound/index.vue'),
    meta: { anonymous: true, title: '页面不存在' },
  },
]

export const routes: RouteRecordRaw[] = ALL_ROUTES.filter((route) =>
  isAiPageEnabled(route.path, AI_ENABLED),
)

export const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
})

installAuthGuard(router)
