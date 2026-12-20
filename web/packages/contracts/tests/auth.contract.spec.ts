/** @fileoverview 权限码常量与权限档位集合的契约测试。 */
import { describe, expect, it } from 'vitest'

import { PERMISSION_CODES, PERMISSION_KINDS } from '../src/index'
import type { PermissionKind } from '../src/index'

// 权限档位类型成员全集
const PERMISSION_KIND_MEMBERS: Record<PermissionKind, true> = {
  view: true,
  manage: true,
  operate: true,
  admin: true,
}

// 已发布的权限码基准字典
const PUBLISHED = {
  userView: 'user:view',
  userManage: 'user:manage',
  userDelete: 'user:delete',
  userGrant: 'user:grant',
  roleManage: 'role:manage',
  routeRuleView: 'route_rule:view',
  routeRuleManage: 'route_rule:manage',
  acView: 'ac:view',
  acManage: 'ac:manage',
  opcuaView: 'opcua:view',
  opcuaOperate: 'opcua:operate',
  opcuaManage: 'opcua:manage',
}

/**
 * 将权限码转换为对应的驼峰键名。
 * @param code 权限码
 */
function camelKeyOf(code: string): string {
  return code
    .split(/[:_]/)
    .map((word, index) =>
      index === 0 ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`,
    )
    .join('')
}

/** 校验权限码集合与命名约定。 */
describe('权限码', () => {
  /** 校验大屏相关权限码。 */
  it('大屏面是看、编辑、管理三档', () => {
    expect(PERMISSION_CODES.dashboardView).toBe('dashboard:view')
    expect(PERMISSION_CODES.dashboardEdit).toBe('dashboard:edit')
    expect(PERMISSION_CODES.dashboardManage).toBe('dashboard:manage')
  })

  /** 校验采集相关权限码。 */
  it('采集面是看、操作、管理三档', () => {
    expect(PERMISSION_CODES.collectView).toBe('collect:view')
    expect(PERMISSION_CODES.collectOperate).toBe('collect:operate')
    expect(PERMISSION_CODES.collectManage).toBe('collect:manage')
  })

  /** 校验素材与特效插件相关权限码。 */
  it('素材面是看、管理与特效插件管理三档', () => {
    expect(PERMISSION_CODES.assetView).toBe('asset:view')
    expect(PERMISSION_CODES.assetManage).toBe('asset:manage')
    expect(PERMISSION_CODES.effectPluginManage).toBe('effect_plugin:manage')
  })

  /** 校验台账读写相关权限码。 */
  it('台账面是一个读码加四个按爆炸半径切开的写码', () => {
    expect(PERMISSION_CODES.datasetView).toBe('dataset:view')
    expect(PERMISSION_CODES.datasetManage).toBe('dataset:manage')
    expect(PERMISSION_CODES.datasetRecordWrite).toBe('dataset:record:write')
    expect(PERMISSION_CODES.datasetOverride).toBe('dataset:override')
    expect(PERMISSION_CODES.datasetBackfill).toBe('dataset:backfill')
  })

  /** 校验已发布权限码字面量保持不变。 */
  it('先前已发布的码一字未改', () => {
    expect(PERMISSION_CODES).toMatchObject(PUBLISHED)
  })

  /** 校验每个键名均与其权限码对应。 */
  it('每个键名由它的码派生，接错档位当场对不上', () => {
    const mismatched = Object.entries(PERMISSION_CODES).filter(
      ([key, code]) => camelKeyOf(code) !== key,
    )
    expect(mismatched).toEqual([])
  })

  /** 校验权限码取值不存在重复。 */
  it('没有两个键指向同一个码', () => {
    const codes = Object.values(PERMISSION_CODES)
    expect(new Set(codes).size).toBe(codes.length)
  })
})

/** 校验权限档位集合与类型定义一致。 */
describe('权限档位', () => {
  /** 校验权限档位常量包含完整四档。 */
  it('档位是看、管理、操作、超管四种', () => {
    expect([...PERMISSION_KINDS]).toEqual([
      'view',
      'manage',
      'operate',
      'admin',
    ])
  })

  /** 校验权限档位类型成员与运行时常量一致。 */
  it('档位的类型成员与运行时常量对齐', () => {
    expect(Object.keys(PERMISSION_KIND_MEMBERS).sort()).toEqual(
      [...PERMISSION_KINDS].sort(),
    )
  })
})
