/** @fileoverview 素材引用、对象键与取回地址契约测试。 */
import { describe, expect, it } from 'vitest'

import {
  ASSET_KINDS,
  assetObjectKey,
  assetRef,
  assetUrl,
  effectPluginFileUrl,
  effectPluginPublicPrefix,
  modelEffectObjectKey,
  modelEffectUrl,
  parseAssetRef,
  modelVariantUrl,
} from '../src/asset'

const ID = '0192f0aa-0000-7000-8000-000000000001' // 测试素材 UUID
const EFFECT_ID = '0192f0aa-0000-7000-8000-000000000002' // 测试特效 UUID

/** 验证素材引用的构造与解析规则。 */
describe('素材引用', () => {
  /** 验证合法引用在构造与解析往返后保持原 ID。 */
  it('构造与解析是一对', () => {
    expect(parseAssetRef(assetRef(ID))).toBe(ID)
  })

  /** 验证解析素材引用时忽略首尾空白。 */
  it('容忍首尾空白：配置往返一趟常常带上它', () => {
    expect(parseAssetRef(`  asset:${ID} `)).toBe(ID)
  })

  /** 验证裸 UUID 不被视为有效素材引用。 */
  it('裸 uuid 不是引用', () => {
    expect(parseAssetRef(ID)).toBeNull()
  })

  /** 验证普通 URL 不被视为有效素材引用。 */
  it('URL 不是引用——存 URL 正是下一次部署就 404 的写法', () => {
    expect(parseAssetRef('https://cdn.example.com/a.glb')).toBeNull()
  })

  /** 验证前缀正确但非 UUID 的引用会被拒绝。 */
  it('前缀对但 id 不是 uuid 时拒绝', () => {
    expect(parseAssetRef('asset:not-a-uuid')).toBeNull()
    expect(parseAssetRef('asset:')).toBeNull()
  })
})

/** 验证各类素材的对象键生成规则。 */
describe('对象键', () => {
  /** 验证不同素材类型生成互不重复的对象键。 */
  it('每一类各有一个键，互不相同', () => {
    const keys = ASSET_KINDS.map((kind) => assetObjectKey(kind, ID))
    expect(new Set(keys).size).toBe(keys.length)
  })

  /** 验证模型对象键落在独立前缀下。 */
  it('模型落在自己的前缀下，将来的派生件与它同处一地', () => {
    expect(assetObjectKey('model', ID)).toBe(`models/${ID}/original`)
  })

  /** 验证图片与图标生成扁平对象键。 */
  it('图片与图标是平的一个对象', () => {
    expect(assetObjectKey('image', ID)).toBe(`images/${ID}`)
    expect(assetObjectKey('icon', ID)).toBe(`icons/${ID}`)
  })
})

/** 验证素材取回地址拼接与校验规则。 */
describe('取回地址', () => {
  /** 验证前缀与对象键正确拼接为解析地址。 */
  it('前缀 + 对象键', () => {
    expect(assetUrl('/oss/', 'model', assetRef(ID))).toBe(
      `/oss/resolve/models/${ID}/original`,
    )
  })

  /** 验证前缀缺少结尾斜杠时自动补齐。 */
  it('前缀没带斜杠时自己补上', () => {
    expect(assetUrl('/oss', 'model', assetRef(ID))).toBe(
      `/oss/resolve/models/${ID}/original`,
    )
  })

  /** 验证引用不合法时返回空字符串。 */
  it('引用不合法时给空串，不拼出一条半截地址', () => {
    expect(assetUrl('/oss/', 'model', 'nonsense')).toBe('')
    expect(assetUrl('/oss/', 'model', '')).toBe('')
  })
})

/** 验证模型原件及各压缩档变体地址生成与非法引用处理。 */
it('原件和各压缩档都按稳定引用解析当前内容版本', () => {
  for (const variant of ['original', 'high', 'medium', 'low'] as const) {
    expect(modelVariantUrl('/oss/', assetRef(ID), variant)).toBe(
      `/oss/resolve/models/${ID}/${variant}`,
    )
  }
  expect(modelVariantUrl('/oss/', 'invalid', 'high')).toBe('')
})

/** 验证模型特效对象键与取回地址拼接及参数校验。 */
it('模型特效对象键与取回地址按固定前缀拼出并校验引用与特效 id', () => {
  expect(modelEffectObjectKey(ID, EFFECT_ID)).toBe(
    `models/${ID}/effects/${EFFECT_ID}.json`,
  )
  expect(modelEffectUrl('/oss/', assetRef(ID), EFFECT_ID)).toBe(
    `/oss/models/${ID}/effects/${EFFECT_ID}.json`,
  )
  expect(modelEffectUrl('/oss', assetRef(ID), ` ${EFFECT_ID} `)).toBe(
    `/oss/models/${ID}/effects/${EFFECT_ID}.json`,
  )
  expect(modelEffectUrl('/oss/', 'invalid', EFFECT_ID)).toBe('')
  expect(modelEffectUrl('/oss/', assetRef(ID), 'not-a-uuid')).toBe('')
})

/** 验证特效插件公开前缀与包内文件地址对非法路径与标识的拦截。 */
it('特效插件公开前缀与包内文件地址拒绝非法路径与非 UUID', () => {
  expect(effectPluginPublicPrefix(ID, '1.0.0')).toBe(
    `effect-plugins/${ID}/1.0.0/`,
  )
  expect(effectPluginFileUrl('/oss/', ID, '1.0.0', 'shaders/a.glsl')).toBe(
    `/oss/effect-plugins/${ID}/1.0.0/shaders/a.glsl`,
  )
  expect(effectPluginFileUrl('/oss', ID, '1.0.0', '/entry.mjs')).toBe(
    `/oss/effect-plugins/${ID}/1.0.0/entry.mjs`,
  )
  expect(effectPluginFileUrl('/oss/', 'not-a-uuid', '1.0.0', 'entry.mjs')).toBe(
    '',
  )
  expect(effectPluginFileUrl('/oss/', ID, '1.0.0', '../secret')).toBe('')
  for (const badVersion of [
    '../../images',
    '../../../api/v1/auth/me#',
    '1.0.0/../../secret',
    '1.0.0?x=1',
    '1.0.0#frag',
    '1.0.0\\win',
    '1..0',
  ]) {
    expect(effectPluginFileUrl('/oss/', ID, badVersion, 'entry.mjs')).toBe('')
  }
  for (const badRelPath of [
    'a\\b\\c.js',
    'entry.mjs?token=leak',
    'entry.mjs#frag',
    'a/%2e%2e/secret',
    './entry.mjs',
  ]) {
    expect(effectPluginFileUrl('/oss/', ID, '1.0.0', badRelPath)).toBe('')
  }
})
