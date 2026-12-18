/**
 * @fileoverview 路由表与守卫。
 * ⚠ `meta.permissions` 是闸 3：它只决定「看不看得见入口」，
 * 真正的拦截在 auth-server 的路由规则与端点权限上。
 */

import { createRouter, createWebHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

import { PERMISSION_CODES } from '@dt/contracts'
import { runtimePermissions } from '@/config/runtimeGroups'
import { AI_ENABLED } from '@/config/app'
import { isAiPageEnabled } from '@/config/aiFeatures'

import { installAuthGuard } from './guards'

const DASHBOARD_EDITOR_PERMISSIONS = [
  PERMISSION_CODES.dashboardView,
  PERMISSION_CODES.dashboardEdit,
]

const ALL_ROUTES: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: () => import('@/pages/Login/index.vue'),
    meta: { anonymous: true, title: '登录' },
  },
  {
    // 公开大屏：拿链接就能看，**不需要登录**（ADR-0014）。
    // ⚠ 全站唯一一条匿名的业务路由。授权凭据是地址里那个令牌，由后端按
    // 「已发布」核对；前端这边不做任何判定，也不许在这里加权限码。
    path: '/public/:publicToken',
    name: 'public-dashboard',
    component: () => import('@/pages/PublicDashboard/index.vue'),
    meta: { anonymous: true, title: '大屏' },
  },
  {
    // 工作台即大屏的管理面：项目与大屏都在这一页里管，没有另一张列表页。
    // ⚠ 它是路由守卫的兜底目的地，因此**自身不能挂 meta.permissions**——
    // 挂了就会「没权限 → 跳 403 → 403 也要鉴权 → 再跳」绕成死循环。
    // 无权看大屏的账号由页面自己渲染空态。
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
    // 旧的大屏列表页已并进工作台。留一条重定向而不是直接删：
    // 收藏夹与外发链接里还躺着这个地址，直接删就是一个 404。
    path: '/dashboards',
    redirect: { name: 'home' },
  },
  {
    // 每张大屏一个的**运行态**路由，因此不进 NAV_ITEMS——那张表里每一项都要有
    // 静态路径，且由契约测试钉着。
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
    // 挂在大屏编辑器下面：改的是某个节点的一段 config，权限与它同一档
    path: '/dashboards/:dashboardId/edit/twin/:nodeId',
    name: 'twin-editor',
    component: () => import('@/pages/TwinEditor/index.vue'),
    meta: {
      title: '孪生编辑器',
      permissions: DASHBOARD_EDITOR_PERMISSIONS,
    },
  },
  {
    // 2D 孪生子编辑器：与三维那条平级，改的同样是某个节点的一段 config。
    // ⚠ 路径必须同时接 `:dashboardId` 与 `:nodeId`：属性面板的入口按这两个
    // 参数跳，少一个就跳到一个空页，而 `sub-editor-routes` 契约按字面查这两段
    path: '/dashboards/:dashboardId/edit/twin-2d/:nodeId',
    name: 'twin-2d-editor',
    component: () => import('@/pages/Twin2dEditor/index.vue'),
    meta: {
      title: '2D 孪生编辑器',
      permissions: DASHBOARD_EDITOR_PERMISSIONS,
    },
  },
  {
    // 卡片子编辑器：与两条孪生平级，改的同样是某个节点的一段 config。
    // ⚠ 路径必须同时接 `:dashboardId` 与 `:nodeId`：入口按这两个参数跳，
    // 少一个就跳到一个空页，而 `sub-editor-routes` 契约按字面查这两段
    path: '/dashboards/:dashboardId/edit/card/:nodeId',
    name: 'card-editor',
    component: () => import('@/pages/CardEditor/index.vue'),
    meta: {
      title: '自定义卡片',
      permissions: DASHBOARD_EDITOR_PERMISSIONS,
    },
  },
  {
    // 素材是跨大屏的公共资源，故不挂在某张大屏或某个项目下面
    path: '/assets',
    name: 'assets',
    component: () => import('@/pages/Assets/index.vue'),
    meta: {
      title: '素材库',
      permissions: [PERMISSION_CODES.assetView],
    },
  },
  {
    // 知识库是**跨大屏、跨模块**的公共资源，故与素材同级挂在顶层。
    // ⚠ 这一条只挂**读码**：写码（knowledge:write / knowledge:manage）在页内
    // 逐个入口门控，挂到路由上会把只读账号整个挡在门外——而他们本该能检索
    path: '/knowledge',
    name: 'knowledge',
    component: () => import('@/pages/Knowledge/index.vue'),
    meta: {
      title: '知识库',
      permissions: [PERMISSION_CODES.knowledgeUse],
    },
  },
  {
    // 知识库对话：对着资料多轮提问。与管理页同一个读码——能检索就能问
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
    // 数据台账：从点位历史汇总出来的业务派生层。这一条只挂**读码**——
    // 写码（dataset:manage）在页内逐个入口门控，挂到路由上会把只读账号
    // 整个挡在门外（docs/DATASET_DESIGN.md §7.1）。
    path: '/datasets',
    name: 'dataset-tables',
    component: () => import('@/pages/Dataset/Tables/index.vue'),
    meta: {
      title: '数据台账',
      permissions: [PERMISSION_CODES.datasetView],
    },
  },
  {
    // 详情的三个分区是**子路由**而不是页内状态：地址会变，于是「把列配置发给
    // 同事」「刷新还停在这一页」「后退回上一个分区」都成立。
    // ⚠ 子路由不重复写 permissions——`to.meta` 是全部匹配记录的合并，父级这一条
    // 就管住了整棵子树，两处各写一份反而会漂（docs/DATASET_DESIGN.md §7.1）。
    // ⚠ 带 `:tableId` 故不进 NAV_ITEMS；回列表靠 AppShell 的 backTo。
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
    // 公式库：跨台账的全局资源，故与台账列表**平级**而不是挂在它下面——
    // 挂成子路由就得先选一张台账，才能改一条影响全部台账的东西。
    // ⚠ 只挂读码 `formula:view`：它与 `dataset:view` 分家，看得见某一张台账
    // 不等于看得见全局口径；写码 `formula:manage` 在页内逐个入口门控
    // （docs/DATASET_DESIGN.md §6、§9）。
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
    // 分析建模：把台账数据串成一张算子图，训练出模型，再发布成台账公式。
    // ⚠ 这一条只挂**读码** `modeling:view`——写（modeling:manage）、跑
    // （modeling:run）、发布（modeling:publish）三档在页内逐个入口门控。把写码
    // 挂到路由上会把只读账号整个挡在门外，连算子面板都打不开
    // （docs/MODELING_DESIGN.md §7.7）。
    path: '/modeling/pipelines',
    name: 'modeling-pipelines',
    component: () => import('@/pages/Modeling/Pipelines/index.vue'),
    meta: {
      title: '工作流',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    // ⚠ 带 `:pipelineId` 故不进 NAV_ITEMS；回列表靠 AppShell 的 backTo。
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
    // 模型库与流水线**平级**：一个版本一旦发布出去就脱离了产它的那条流水线，
    // 绑定与下线都按版本自己走（设计 §6.1）。
    path: '/modeling/models',
    name: 'modeling-models',
    component: () => import('@/pages/Modeling/Models/index.vue'),
    meta: {
      title: '模型版本',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    // 跨流水线的运行记录。⚠ 一次训练跑在 worker 上，用户离开画布之后就再也
    // 找不到它了——这一页存在的理由就是这个。
    path: '/modeling/runs',
    name: 'modeling-runs',
    component: () => import('@/pages/Modeling/Runs/index.vue'),
    meta: {
      title: '训练记录',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    // 模型对外服务：把版本开给第三方系统调。
    // ⚠ 与模型库分成两页：绑定是把模型接进系统**内**的台账，部署是把它开给
    // 系统**外**，两者的爆炸半径与看的人都不同（MODELING_PLATFORM_DESIGN D13）。
    // ⚠ 路由只挂读码，开通与铸钥匙那两档在页内按 `modeling:publish` 门控。
    path: '/modeling/services',
    name: 'modeling-services',
    component: () => import('@/pages/Modeling/Services/index.vue'),
    meta: {
      title: '已发布模型',
      permissions: [PERMISSION_CODES.modelingView],
    },
  },
  {
    // 趋势分析：点位历史与台账曲线合在一页。
    // ⚠ 两个源的读码互不蕴含，故按**下界**放行（`permissionMode: 'any'`）：
    // 只有其中一个码的账号该看得到自己那一半，而不是被整页挡在门外。页内按
    // 各自的码决定哪一面渲染得出来（docs/DATASET_DESIGN.md §7.1）。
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
    // ⚠ 每台空调一个的**详情**路由，因此不进 NAV_ITEMS——那张表里每一项都要有
    // 静态路径，且由契约测试钉着。回台账靠 AppShell 的 backTo。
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
      title: '开机事件',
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
    // 每个模型一个的**详情**路由，不进 NAV_ITEMS；回列表靠 AppShell 的 backTo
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
    // 详情的三个分区是**子路由**而不是页内状态：地址会变，于是「把安全页
    // 发给同事」「刷新还停在这一页」「浏览器后退回上一个分区」都成立。
    // ⚠ 子路由不重复写 permissions——`to.meta` 是全部匹配记录的合并，
    // 父级这一条就管住了整棵子树，两处各写一份反而会漂。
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
    // 读面挂 userView 与用户管理同档：列表只出前缀，不出明文
    path: '/system/api-keys',
    name: 'system-api-keys',
    component: () => import('@/pages/System/ApiKeys/index.vue'),
    meta: {
      title: 'API 密钥',
      permissions: [PERMISSION_CODES.userView],
    },
  },
  {
    // 模型供应商目录同时喂助手与知识库（ADR-0039）：读面挂 llm:view，
    // 写面与订阅账号那一节在页内按各自的码另判
    path: '/system/models',
    name: 'system-models',
    component: () => import('@/pages/System/Models/index.vue'),
    meta: {
      title: '模型管理',
      permissions: [PERMISSION_CODES.llmView],
    },
  },
  {
    // 旧地址：书签与文档里还有它，直接带到新页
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
