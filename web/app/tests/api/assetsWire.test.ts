/** @fileoverview 验证素材与模型特效线形解析对素材类型、压缩档、类型登记、直传凭证与清单的校验与转换。 */
import { describe, expect, it } from 'vitest'

import {
  toAsset,
  toAssetKindSpec,
  toModelEffect,
  toUploadTicket,
  type AssetKindWire,
  type AssetWire,
  type ModelEffectWire,
  type UploadTicketWire,
} from '@/api/assetsWire'
import { TransportError } from '@/api/client'

// 测试用完整素材线形样本
const BASE_ASSET_WIRE: AssetWire = {
  id: 'a-1',
  ref: 'asset:a-1',
  kind: 'model',
  name: '冷机',
  content_type: 'model/gltf-binary',
  size_bytes: 2048,
  checksum: 'abc',
  created_at: '2026-01-01T00:00:00Z',
  created_by: 'u1',
}

// 测试用基础模型特效线形样本
const BASE_EFFECT_WIRE: ModelEffectWire = {
  id: 'e-1',
  asset_id: 'a-1',
  name: '冷机特效',
  description: '主冷机流场',
  schema_version: 2,
  size_bytes: 512,
  checksum: 'sum-1',
  manifest: {},
  created_at: '2026-12-15T00:00:00Z',
  updated_at: '2026-12-15T00:00:00Z',
  created_by: 'admin',
}

/** 素材线形数据解析契约。 */
describe('assetsWire', () => {
  /** 验证完整素材与压缩档解析、未知状态默认值及可选字段处理。 */
  it('解析完整素材与压缩档，未知状态回落 pending、空值保留 null', () => {
    const asset = toAsset({
      ...BASE_ASSET_WIRE,
      effect_count: 3,
      variants: [
        {
          variant: 'high',
          label: '高模',
          hint: '常规',
          status: 'unknown-status',
          size_bytes: null,
          checksum: null,
          error: '',
        },
        {
          variant: 'low',
          label: '低模',
          hint: '精简',
          status: 'ready',
          size_bytes: 512,
          checksum: 'def',
          error: '',
        },
      ],
    })
    expect(asset.effectCount).toBe(3)
    expect(asset.variants).toHaveLength(2)
    expect(asset.variants[0]).toMatchObject({
      status: 'pending',
      sizeBytes: null,
      checksum: null,
    })
    expect(asset.variants[1]).toMatchObject({
      status: 'ready',
      sizeBytes: 512,
      checksum: 'def',
    })

    const minimal = toAsset(BASE_ASSET_WIRE)
    expect(minimal.variants).toEqual([])
    expect(minimal.effectCount).toBe(0)
  })

  /** 验证未知素材类型或未知压缩档会抛出传输错误。 */
  it('未知素材类型与未知压缩档均抛 TransportError', () => {
    expect(() => toAsset({ ...BASE_ASSET_WIRE, kind: 'video' })).toThrow(
      TransportError,
    )
    expect(() => toAsset({ ...BASE_ASSET_WIRE, kind: 'video' })).toThrow(
      '未知的素材类型',
    )
    expect(() =>
      toAsset({
        ...BASE_ASSET_WIRE,
        variants: [
          {
            variant: 'ultra-hd',
            label: '超高模',
            hint: '',
            status: 'ready',
            size_bytes: 10,
            checksum: 'x',
            error: '',
          },
        ],
      }),
    ).toThrow('未知的压缩档')
  })

  /** 验证素材类型登记与直传凭证线形转换及未知类型拒绝。 */
  it('解析素材类型登记与直传凭证并拒绝未知类型', () => {
    const kindWire: AssetKindWire = {
      kind: 'image',
      label: '图片',
      content_types: ['image/png', 'image/webp'],
      max_bytes: 1024,
    }
    expect(toAssetKindSpec(kindWire)).toEqual({
      kind: 'image',
      label: '图片',
      contentTypes: ['image/png', 'image/webp'],
      maxBytes: 1024,
    })
    expect(() => toAssetKindSpec({ ...kindWire, kind: 'audio' })).toThrow(
      TransportError,
    )

    const ticketWire: UploadTicketWire = {
      asset_id: 'a-1',
      url: '/oss/upload',
      fields: { key: 'k1', policy: 'p1' },
      expires_seconds: 300,
    }
    expect(toUploadTicket(ticketWire)).toEqual({
      assetId: 'a-1',
      url: '/oss/upload',
      fields: { key: 'k1', policy: 'p1' },
      expiresSeconds: 300,
    })
  })

  /** 验证模型特效清单映射对 v1 图层、v2 插件标识、变量类型与缺省项的归一化。 */
  it('映射模型特效清单并将 v2 插件标识归一化到图层类型', () => {
    const mapped = toModelEffect({
      ...BASE_EFFECT_WIRE,
      manifest: {
        variables: [
          {
            key: 'speed',
            label: '转速',
            unit: 'rpm',
            kind: 'number',
            default_value: 1200,
            min: 0,
            max: 3000,
            step: 50,
            description: '风机转速',
            options: [],
          },
          {
            key: 'mode',
            label: '模式',
            unit: '',
            kind: 'enum',
            default_value: 'auto',
            options: [{ value: 'auto', label: '自动' }],
          },
          {
            key: 'enabled',
            label: '启停',
            unit: '',
            kind: 'boolean',
            default_value: true,
          },
          {
            key: 'other',
            label: '自定义',
            unit: '',
            kind: 'custom',
            default_value: 1,
          },
        ],
        themes: [{ key: 'cyber', label: '赛博', swatch: '#00d2ff' }],
        layers: [
          { key: 'l1', label: '热场', kind: 'thermal', default_enabled: true },
          {
            key: 'l2',
            label: '内置热场',
            kind: 'builtin.thermal',
            default_enabled: true,
          },
          {
            key: 'l3',
            label: '机械',
            kind: 'mechanics',
            default_enabled: false,
          },
          {
            key: 'l4',
            label: '内置机械',
            kind: 'builtin.mechanics',
            default_enabled: true,
          },
          {
            key: 'l5',
            label: '地板',
            kind: 'holoFloor',
            default_enabled: true,
          },
          {
            key: 'l6',
            label: '内置地板',
            kind: 'builtin.holo-floor',
            default_enabled: true,
          },
          {
            key: 'l7',
            label: '自定义插件',
            kind: 'vendor.smoke-plume',
            default_enabled: true,
          },
        ],
        has_xray: true,
        camera_presets: [
          {
            key: 'hero',
            label: '主视角',
            position: [1, 2, 3],
            target: [0, 0, 0],
            fov: 45,
          },
        ],
        scenarios: [
          {
            key: 's1',
            label: '满载',
            color: '#00e5ff',
            description: '满载工况',
            preset_values: { speed: 2400 },
          },
          {
            key: 's2',
            label: '待机',
            color: '#999999',
          },
        ],
      },
    })

    expect(mapped.schemaVersion).toBe(2)
    expect(mapped.manifest.hasXray).toBe(true)
    expect(mapped.manifest.variables.map((v) => v.kind)).toEqual([
      'number',
      'enum',
      'boolean',
      'number',
    ])
    expect(mapped.manifest.variables[1]).toMatchObject({
      min: null,
      max: null,
      step: null,
      description: '',
      options: [{ value: 'auto', label: '自动' }],
    })
    expect(mapped.manifest.variables[2]?.options).toEqual([])
    expect(mapped.manifest.layers.map((l) => l.kind)).toEqual([
      'thermal',
      'thermal',
      'mechanics',
      'mechanics',
      'holoFloor',
      'holoFloor',
      'airflow',
    ])
    expect(mapped.manifest.layers[2]?.defaultEnabled).toBe(false)
    expect(mapped.manifest.themes).toEqual([
      { key: 'cyber', label: '赛博', swatch: '#00d2ff' },
    ])
    expect(mapped.manifest.cameraPresets[0]?.fov).toBe(45)
    expect(mapped.manifest.scenarios).toEqual([
      {
        key: 's1',
        label: '满载',
        color: '#00e5ff',
        description: '满载工况',
        presetValues: { speed: 2400 },
      },
      {
        key: 's2',
        label: '待机',
        color: '#999999',
        description: '',
        presetValues: {},
      },
    ])

    const empty = toModelEffect(BASE_EFFECT_WIRE)
    expect(empty.manifest).toEqual({
      variables: [],
      themes: [],
      layers: [],
      hasXray: false,
      cameraPresets: [],
      scenarios: [],
    })
  })
})
