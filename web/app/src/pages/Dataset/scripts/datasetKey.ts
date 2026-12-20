/**
 * @fileoverview 台账域共用的标识字符集校验规则与提示文案。
 */

export const KEY_PATTERN = /^[^\s@'"(),.:{}[\]]+$/ // 台账标识合法字符正则

// 标识字符集不合法时的提示文案
export const KEY_CHARSET_HINT =
  '不能含空格与 @ . : , ( ) { } [ ] 引号，其余（含中文）都可以'
