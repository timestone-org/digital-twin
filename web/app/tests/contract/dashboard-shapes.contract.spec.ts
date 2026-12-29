/** @fileoverview 校验大屏、素材、模型效果及点位历史相关前端线形类型与平台 OpenAPI 契约字段一致。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { PROJECT_THEME_MODES } from '@dt/contracts'
import type {
  BindingWire,
  DashboardSummaryWire,
  DashboardWire,
  NodeWire,
  ProjectWire,
} from '@/api/dashboardWire'
import type {
  ComputedBindingWarningWire,
  DashboardImportWire,
  UnresolvedBindingWire,
} from '@/api/dashboardTransferWire'
import type {
  DashboardPublicationStateWire,
  DashboardPublicationWire,
  PublicBindingWire,
  PublicDashboardWire,
  PublicNodeWire,
  UnpublishedJumpTargetWire,
} from '@/api/dashboardShareWire'
import { toPublicationState } from '@/api/dashboardShareWire'
import type {
  DashboardTemplateDetailWire,
  DashboardTemplateSummaryWire,
} from '@/api/dashboardTemplatesWire'
import type { DashboardThumbnailWire } from '@/api/dashboardThumbnailWire'
import type { ProjectThemeWire } from '@/api/projectThemesWire'
import type { HistoryPointWire } from '@/api/pointHistories'
import type {
  PublicDatasetLatestItemWire,
  PublicDatasetLatestWire,
} from '@/api/publicDatasetLatest'
import type { LayoutIssue, ValidationReportWire } from '@/api/dashboard'
import type {
  AssetKindWire,
  AssetVariantWire,
  AssetWire,
  ModelEffectCameraPresetWire,
  ModelEffectLayerWire,
  ModelEffectManifestWire,
  ModelEffectOptionWire,
  ModelEffectScenarioWire,
  ModelEffectThemeWire,
  ModelEffectVariableWire,
  ModelEffectWire,
  UploadTicketWire,
} from '@/api/assetsWire'

/** OpenAPI Schema 字段定义。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// 平台服务 OpenAPI 契约文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'openapi.json',
)

const schemas = (
  JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
    components: { schemas: Record<string, OpenApiSchema> }
  }
).components.schemas

/** 类型键集完整性校验辅助类型。 */
type Keys<T> = Record<keyof T, true>

// 契约名与前端线形键集的映射表
const SHAPES = {
  PublicDatasetLatestOut: {
    items: true,
  } satisfies Keys<PublicDatasetLatestWire>,
  PublicDatasetLatestItemOut: {
    dataset_key: true,
    status: true,
    value: true,
    ts: true,
    stale_at: true,
    message: true,
  } satisfies Keys<PublicDatasetLatestItemWire>,
  DashboardSummaryOut: {
    created_at: true,
    description: true,
    design_height: true,
    design_width: true,
    has_thumbnail: true,
    id: true,
    is_public: true,
    name: true,
    node_count: true,
    project_id: true,
    row_version: true,
    schema_version: true,
    updated_at: true,
  } satisfies Keys<DashboardSummaryWire>,
  DashboardOut: {
    chrome_json: true,
    created_at: true,
    description: true,
    design_height: true,
    design_width: true,
    id: true,
    is_public: true,
    name: true,
    node_count: true,
    nodes: true,
    project_id: true,
    row_version: true,
    schema_version: true,
    theme_json: true,
    updated_at: true,
  } satisfies Keys<DashboardWire>,
  NodeOut: {
    bindings: true,
    client_key: true,
    config_json: true,
    created_at: true,
    dashboard_id: true,
    h: true,
    id: true,
    is_visible: true,
    module_type: true,
    parent_id: true,
    updated_at: true,
    w: true,
    x: true,
    y: true,
    z_index: true,
  } satisfies Keys<NodeWire>,
  BindingOut: {
    compute_json: true,
    created_at: true,
    detail_json: true,
    field_key: true,
    id: true,
    node_id: true,
    node_key: true,
    source_kind: true,
    static_value_json: true,
    transform_json: true,
    updated_at: true,
  } satisfies Keys<BindingWire>,
  ProjectOut: {
    brand_json: true,
    created_at: true,
    dashboard_count: true,
    description: true,
    id: true,
    name: true,
    theme_json: true,
    updated_at: true,
  } satisfies Keys<ProjectWire>,
  DashboardImportOut: {
    computed_binding_warnings: true,
    chrome_json: true,
    created_at: true,
    description: true,
    design_height: true,
    design_width: true,
    id: true,
    is_public: true,
    name: true,
    node_count: true,
    nodes: true,
    project_id: true,
    row_version: true,
    schema_version: true,
    theme_json: true,
    unresolved_bindings: true,
    updated_at: true,
  } satisfies Keys<DashboardImportWire>,
  UnresolvedBindingOut: {
    field_key: true,
    node_key: true,
    reason: true,
    source_kind: true,
  } satisfies Keys<UnresolvedBindingWire>,
  ComputedBindingWarningOut: {
    field: true,
    field_key: true,
    message: true,
    module_type: true,
    node_client_key: true,
    reason: true,
  } satisfies Keys<ComputedBindingWarningWire>,
  DashboardShareOut: {
    dashboard_id: true,
    is_public: true,
    public_token: true,
    updated_at: true,
  } satisfies Keys<DashboardPublicationWire>,
  DashboardPublicationStateOut: {
    dashboard_id: true,
    is_public: true,
    public_token: true,
    unpublished_targets: true,
    updated_at: true,
  } satisfies Keys<DashboardPublicationStateWire>,
  UnpublishedJumpTargetOut: {
    dashboard_id: true,
    name: true,
    project_name: true,
  } satisfies Keys<UnpublishedJumpTargetWire>,
  PublicBindingOut: {
    compute_json: true,
    detail_json: true,
    field_key: true,
    id: true,
    node_key: true,
    source_kind: true,
    static_value_json: true,
    transform_json: true,
  } satisfies Keys<PublicBindingWire>,
  PublicNodeOut: {
    bindings: true,
    client_key: true,
    config_json: true,
    h: true,
    id: true,
    is_visible: true,
    module_type: true,
    parent_id: true,
    w: true,
    x: true,
    y: true,
    z_index: true,
  } satisfies Keys<PublicNodeWire>,
  PublicDashboardOut: {
    chrome_json: true,
    description: true,
    design_height: true,
    design_width: true,
    name: true,
    nodes: true,
    schema_version: true,
    theme_json: true,
    updated_at: true,
  } satisfies Keys<PublicDashboardWire>,
  TemplateSummaryOut: {
    category: true,
    created_at: true,
    description: true,
    id: true,
    name: true,
    source_project_id: true,
    thumbnail: true,
    updated_at: true,
  } satisfies Keys<DashboardTemplateSummaryWire>,
  TemplateOut: {
    category: true,
    created_at: true,
    description: true,
    id: true,
    name: true,
    payload: true,
    source_project_id: true,
    thumbnail: true,
    updated_at: true,
  } satisfies Keys<DashboardTemplateDetailWire>,
  ThumbnailOut: {
    dashboard_id: true,
    data: true,
    updated_at: true,
  } satisfies Keys<DashboardThumbnailWire>,
  ThemeOut: {
    id: true,
    mode: true,
    name: true,
    tokens: true,
  } satisfies Keys<ProjectThemeWire>,
  HistoryPointOut: {
    node_key: true,
    quality: true,
    ts: true,
    value: true,
  } satisfies Keys<HistoryPointWire>,
  LayoutIssueOut: {
    code: true,
    field: true,
    message: true,
  } satisfies Keys<LayoutIssue>,
  ValidationReportOut: {
    dashboard_id: true,
    is_valid: true,
    issues: true,
  } satisfies Keys<ValidationReportWire>,
  AssetOut: {
    checksum: true,
    content_type: true,
    created_at: true,
    created_by: true,
    effect_count: true,
    id: true,
    kind: true,
    name: true,
    ref: true,
    size_bytes: true,
    variants: true,
  } satisfies Keys<AssetWire>,
  AssetVariantOut: {
    checksum: true,
    error: true,
    hint: true,
    label: true,
    size_bytes: true,
    status: true,
    variant: true,
  } satisfies Keys<AssetVariantWire>,
  AssetKindOut: {
    content_types: true,
    kind: true,
    label: true,
    max_bytes: true,
  } satisfies Keys<AssetKindWire>,
  UploadTicketOut: {
    asset_id: true,
    expires_seconds: true,
    fields: true,
    url: true,
  } satisfies Keys<UploadTicketWire>,
  ModelEffectOption: {
    label: true,
    value: true,
  } satisfies Keys<ModelEffectOptionWire>,
  ModelEffectVariableOut: {
    default_value: true,
    description: true,
    key: true,
    kind: true,
    label: true,
    max: true,
    min: true,
    options: true,
    step: true,
    unit: true,
  } satisfies Keys<ModelEffectVariableWire>,
  ModelEffectThemeOut: {
    key: true,
    label: true,
    swatch: true,
  } satisfies Keys<ModelEffectThemeWire>,
  ModelEffectLayerOut: {
    default_enabled: true,
    key: true,
    kind: true,
    label: true,
  } satisfies Keys<ModelEffectLayerWire>,
  ModelEffectCameraPresetOut: {
    fov: true,
    key: true,
    label: true,
    position: true,
    target: true,
  } satisfies Keys<ModelEffectCameraPresetWire>,
  ModelEffectScenarioOut: {
    color: true,
    description: true,
    key: true,
    label: true,
    preset_values: true,
  } satisfies Keys<ModelEffectScenarioWire>,
  ModelEffectManifestOut: {
    camera_presets: true,
    has_xray: true,
    layers: true,
    scenarios: true,
    themes: true,
    variables: true,
  } satisfies Keys<ModelEffectManifestWire>,
  ModelEffectOut: {
    asset_id: true,
    checksum: true,
    created_at: true,
    created_by: true,
    description: true,
    id: true,
    manifest: true,
    name: true,
    schema_version: true,
    size_bytes: true,
    updated_at: true,
  } satisfies Keys<ModelEffectWire>,
}

/** 验证大屏与素材相关线形定义与 OpenAPI 契约一致。 */
describe('大屏与素材线形与 openapi 一致', () => {
  /** 验证各线形映射键集与契约声明字段一致。 */
  it.each(Object.keys(SHAPES))('%s 的键与后端逐字相等', (name) => {
    const declared = Object.keys(schemas[name]?.properties ?? {}).sort()
    expect(declared.length).toBeGreaterThan(0)
    const mapped = SHAPES[name as keyof typeof SHAPES]
    const expected = Object.keys(mapped).sort()
    if (
      name === 'DashboardImportOut' &&
      !declared.includes('computed_binding_warnings')
    ) {
      expect(
        expected.filter((key) => key !== 'computed_binding_warnings'),
      ).toEqual(declared)
      return
    }
    expect(expected).toEqual(declared)
  })

  /** 验证导入结果中的派生绑定警告结构与契约一致。 */
  it('已发布的派生绑定警告逐字段与后端一致', () => {
    const declared =
      schemas.DashboardImportOut?.properties?.computed_binding_warnings
    if (declared === undefined) return
    expect(declared).toMatchObject({
      type: 'array',
      items: { $ref: '#/components/schemas/ComputedBindingWarningOut' },
    })
    expect(
      Object.keys(
        schemas['ComputedBindingWarningOut']?.properties ?? {},
      ).sort(),
    ).toEqual([
      'field',
      'field_key',
      'message',
      'module_type',
      'node_client_key',
      'reason',
    ])
  })

  /** 验证项目主题明暗档枚举与后端契约一致。 */
  it('项目主题明暗档枚举与 ThemeOut 一致', () => {
    expect(schemas['ThemeOut']?.properties?.['mode']).toMatchObject({
      type: 'string',
      enum: [...PROJECT_THEME_MODES],
    })
  })

  /** 验证发布状态转换兼容缺少未发布目标列表的响应。 */
  it('继续读取旧服务的发布令牌', () => {
    expect(
      toPublicationState({
        dashboard_id: 'd1',
        is_public: true,
        public_token: 'tok-existing',
        updated_at: '2026-08-01T00:00:00Z',
      }),
    ).toEqual({
      dashboardId: 'd1',
      isPublic: true,
      publicToken: 'tok-existing',
      unpublishedTargets: [],
    })
  })
})
