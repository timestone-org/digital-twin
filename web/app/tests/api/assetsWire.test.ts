/** @fileoverview 验证素材线形解析对素材类型、压缩档、类型登记及直传凭证的校验与转换。 */
import { describe, expect, it } from 'vitest'

import { toAsset, toAssetKindSpec, toUploadTicket } from '@/api/assetsWire'
import { TransportError } from '@/api/client'

/** 素材线形数据解析契约。 */
describe('assetsWire', () => {
  /** 验证完整素材与压缩档解析及未知状态默认值处理。 */
  it('解析完整素材与压缩档，未知状态回落 pending、空值保留 null', () => {
    const asset = toAsset({
      id: 'a-1',
      ref: 'asset:a-1',
      kind: 'model',
      name: '冷机',
      content_type: 'model/gltf-binary',
      size_bytes: 2048,
      checksum: 'abc',
      created_at: '2026-01-01T00:00:00Z',
      created_by: 'u1',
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
  })

  /** 验证畸形素材对象、未知类型或未知压缩档会抛出传输错误。 */
  it('非对象、未知素材类型、未知压缩档与非对象压缩档均抛 TransportError', () => {
    expect(() => toAsset(null)).toThrow(TransportError)
    expect(() => toAsset({ kind: 'video' })).toThrow('未知的素材类型')
    expect(() => toAsset({ kind: 'model', variants: ['bad-variant'] })).toThrow(
      '压缩档数据格式不对',
    )
    expect(() =>
      toAsset({ kind: 'model', variants: [{ variant: 'ultra-hd' }] }),
    ).toThrow('未知的压缩档')
  })

  /** 验证素材类型登记与直传凭证解析并拒绝非对象输入。 */
  it('解析素材类型登记与直传凭证，拒绝非对象输入', () => {
    expect(
      toAssetKindSpec({
        kind: 'image',
        label: '图片',
        content_types: ['image/png', 123],
        max_bytes: 1024,
      }),
    ).toEqual({
      kind: 'image',
      label: '图片',
      contentTypes: ['image/png', ''],
      maxBytes: 1024,
    })
    expect(
      toAssetKindSpec({ kind: 'icon', label: '图标', max_bytes: Infinity }),
    ).toEqual({
      kind: 'icon',
      label: '图标',
      contentTypes: [],
      maxBytes: 0,
    })
    expect(() => toAssetKindSpec('bad')).toThrow(TransportError)

    expect(
      toUploadTicket({
        asset_id: 'a-1',
        url: '/oss/upload',
        fields: { key: 'k1', count: 5 },
        expires_seconds: 300,
      }),
    ).toEqual({
      assetId: 'a-1',
      url: '/oss/upload',
      fields: { key: 'k1', count: '' },
      expiresSeconds: 300,
    })
    expect(
      toUploadTicket({ asset_id: 'a-2', url: '/oss', fields: null }),
    ).toEqual({
      assetId: 'a-2',
      url: '/oss',
      fields: {},
      expiresSeconds: 0,
    })
    expect(() => toUploadTicket([])).toThrow(TransportError)
  })
})
