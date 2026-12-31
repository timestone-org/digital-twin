/** @fileoverview 克隆角色名称建议规则的后缀递增与重名跳过测试。 */
import { describe, expect, it } from 'vitest'

import { suggestCloneName } from '@/pages/System/Roles/scripts/cloneName'

/** 克隆角色名称建议测试。 */
describe('suggestCloneName', () => {
  /** 验证无重名时在原名称后追加拷贝后缀。 */
  it('没人占用就直接加 _copy', () => {
    expect(suggestCloneName('admin', [])).toBe('admin_copy')
  })

  /** 验证默认拷贝后缀被占用时从序号 2 开始递增。 */
  it('_copy 被占用就从 2 开始编号', () => {
    expect(suggestCloneName('admin', ['admin_copy'])).toBe('admin_copy2')
  })

  /** 验证多个编号连续占用时继续向后递增。 */
  it('连续占用时继续递增', () => {
    const taken = ['admin_copy', 'admin_copy2', 'admin_copy3']
    expect(suggestCloneName('admin', taken)).toBe('admin_copy4')
  })

  /** 验证跳过中间空号时返回最小的未占用名称。 */
  it('只看重名不看顺序，中间空号也照样跳过已占的', () => {
    expect(suggestCloneName('admin', ['admin_copy', 'admin_copy3'])).toBe(
      'admin_copy2',
    )
  })

  /** 验证其他角色名称不干扰当前角色命名建议。 */
  it('别的角色名不影响判断', () => {
    expect(suggestCloneName('ops', ['admin_copy', 'viewer'])).toBe('ops_copy')
  })
})
