/** @fileoverview 将光伏运维导出包重排为可编辑的省域大屏并保留数据绑定。 */
import { readFile, writeFile } from 'node:fs/promises'

/**
 * 读取并解析指定路径的 JSON 文件。
 * @param path JSON 文件路径
 */
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'))
const [input, output] = process.argv.slice(2)
if (!input || !output)
  throw new Error('用法：node recreate-atlas.mjs 输入.json 输出.json')
const doc = await readJson(input)
const boundaries = await readJson(new URL('./anhui.geojson', import.meta.url))
const header = await readFile(new URL('./atlas-header.svg', import.meta.url))
const byKey = new Map(doc.nodes.map((node) => [node.client_key, node]))
const detail = byKey.has('string-inverters') ? 'string-inverters' : 'm1-c8gb'
const bare = { borderStyle: 'none', corners: false, bg: 'transparent' }
const exemplar = await readJson(new URL('./dashboard.json', import.meta.url))
const catalog = await readJson(
  new URL(
    '../../server/services/platform-server/src/platform_server/apps/dashboard/module_types.json',
    import.meta.url,
  ),
)
const content = new Map(
  catalog.modules.map((module) => [module.type, module.content_keys ?? []]),
)
for (const sample of exemplar.nodes) {
  const key =
    sample.client_key === 'string-inverters' ? detail : sample.client_key
  const node = source(key)
  const original = node.config_json
  const config = { ...sample.config_json }
  for (const field of content.get(node.module_type) ?? []) {
    if (Object.hasOwn(original, field)) config[field] = original[field]
    else delete config[field]
  }
  if (node.module_type === 'info-card') {
    config.items = config.items.map((item, i) => {
      const { icon, emoji, ...metric } = item
      return {
        ...metric,
        emoji: sample.config_json.items[i]?.emoji ?? emoji ?? '',
      }
    })
  }
  node.config_json = config
}
const ink = 'var(--text-title)'
const colors = ['#47deed', '#6396ee', '#e0b969', '#49caa9']
/**
 * 按节点键获取导出文档中的现有节点，缺失时抛出错误。
 * @param key 节点标识
 */
function source(key) {
  const node = byKey.get(key)
  if (!node) throw new Error('缺少光伏节点 ' + key)
  return node
}
/**
 * 更新指定节点的几何位置、尺寸及扩展配置。
 * @param key 节点标识
 * @param x 左上角横坐标
 * @param y 左上角纵坐标
 * @param w 节点宽度
 * @param h 节点高度
 * @param config 需要合并的配置字段
 */
function box(key, x, y, w, h, config = {}) {
  const node = source(key)
  Object.assign(node, { x, y, w, h })
  Object.assign(node.config_json, config)
}
/**
 * 向文档新增一个大屏节点。
 * @param key 节点标识
 * @param type 模块类型
 * @param x 左上角横坐标
 * @param y 左上角纵坐标
 * @param w 节点宽度
 * @param h 节点高度
 * @param config 节点配置项
 * @param parent 父节点标识
 */
function add(key, type, x, y, w, h, config, parent = null) {
  if (byKey.has(key)) throw new Error('节点重复 ' + key)
  const node = {
    client_key: key,
    parent_key: parent,
    module_type: type,
    x,
    y,
    w,
    h,
    z_index: 2,
    is_visible: true,
    config_json: config,
    bindings: [],
  }
  doc.nodes.push(node)
  byKey.set(key, node)
  return node
}
/**
 * 向文档新增一个文本标签节点。
 * @param key 节点标识
 * @param text 显示文本
 * @param x 左上角横坐标
 * @param y 左上角纵坐标
 * @param w 节点宽度
 * @param h 节点高度
 * @param size 字号大小
 * @param extra 附加文本样式配置
 * @param parent 父节点标识
 */
function label(key, text, x, y, w, h, size, extra = {}, parent = null) {
  return add(
    key,
    'text-block',
    x,
    y,
    w,
    h,
    {
      text,
      fontSize: size,
      padding: 0,
      align: 'center',
      vAlign: 'center',
      color: ink,
      __cardStyle: bare,
      ...extra,
    },
    parent,
  )
}
/**
 * 注册点击节点打开目标弹窗的交互规则。
 * @param trigger 触发节点标识
 * @param target 目标弹窗节点标识
 * @param title 弹窗标题
 */
function modal(trigger, target, title) {
  doc.chrome_json.interactions.push({
    id: 'open-' + trigger,
    source: { nodeId: { client_key: trigger }, event: 'click' },
    action: { type: 'openModal', target: { client_key: target }, title },
  })
}
/**
 * 新增一个用于打开弹窗的导航按钮节点。
 * @param key 节点标识
 * @param title 按钮与弹窗标题
 * @param target 目标弹窗节点标识
 * @param x 左上角横坐标
 * @param y 左上角纵坐标
 * @param w 节点宽度
 * @param h 节点高度
 * @param parent 父节点标识
 */
function button(key, title, target, x, y, w, h, parent = null) {
  add(
    key,
    'action-button',
    x,
    y,
    w,
    h,
    {
      text: title,
      variant: 'contour',
      tone: 'primary',
      shape: parent === 'hdr' ? 'pill' : 'cut',
      fontSize: 15,
      paddingX: 8,
      paddingY: 0,
      glow: false,
      radius: 12,
      textColor: ink,
      fontWeight: 600,
    },
    parent,
  )
  modal(key, target, title)
}
doc.name = '阜阳光伏 · 省域运维'
doc.theme_json = {
  ...doc.theme_json,
  __base: 'dark-tech',
  __background: 'atlas',
}
doc.chrome_json.card = {
  bg: 'rgba(23, 52, 71, .84)',
  border: 'rgba(82, 192, 221, .38)',
  borderStyle: 'solid',
  radius: 2,
  corners: false,
  titleRule: 'ribbon',
  titleRuleOpacity: 0.52,
  titleFontWeight: '600',
  titlePadding: [8, 14, 7],
  titleFontSize: 17,
  titleGap: 10,
  titleLetterSpacing: 1,
  titleBarWidth: 2,
  titleBarGlow: 0,
}
doc.chrome_json.interactions ??= []
const demo = source('wind').bindings.some((b) =>
  b.detail_json?.dataset_key?.startsWith('ds:photovoltaic_demo:'),
)
box('hdr', 0, 0, 1920, 90, {
  variant: 'podium',
  bgImage: 'data:image/svg+xml;base64,' + header.toString('base64'),
  bgFilter: 'none',
  deco: 'none',
  scan: false,
  scanlines: false,
  __cardStyle: bare,
})
box('hdr-title', 554, 0, 812, 60, {
  text: '阜阳光伏智慧运维平台',
  fontSize: 40,
  weight: 700,
  letterSpacing: 4,
  align: 'center',
  glow: false,
  color: ink,
})
label(
  'masthead-en',
  'Fuyang Photovoltaic Operations Center',
  580,
  57,
  760,
  20,
  13,
  { letterSpacing: 3, opacity: 0.74 },
  'hdr',
)
box('hdr-site', 22, 28, 165, 36, {
  text: '安徽 · 阜阳',
  align: 'left',
  fontSize: 16,
})
box('hdr-clock', 1674, 25, 225, 40, { fontSize: 15 })
box('ftr', 0, 1013, 1920, 67, {
  showDotGrid: false,
  backgroundImage:
    'url("data:image/svg+xml;base64,' +
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 67" fill="none"><g stroke="#358295" stroke-linecap="round"><path d="M0 64C236 64 462 62 650 50C692 47 704 45 718 58Q724 65 744 65H1176Q1196 65 1202 58C1216 45 1228 47 1270 50C1458 62 1684 64 1920 64"/><path d="M124 66C335 64 532 62 654 55C687 53 699 52 709 62M1211 62C1221 52 1233 53 1266 55C1388 62 1585 64 1796 66" opacity=".66"/></g></svg>',
    ).toString('base64') +
    '") center bottom / 100% 100% no-repeat',
  dividerWidth: 0,
  sweepOpacity: 0,
  __cardStyle: bare,
})
box('ftr-l', 24, 18, 440, 34, {
  text: '组串逆变器 12 台   /   楼宇逆变器 2 台',
  fontSize: 14,
  align: 'left',
})
box('ftr-c', 660, 54, 600, 12, { text: '', fontSize: 12 })
box('ftr-r', 1444, 18, 452, 34, {
  text: demo ? '样本回放   /   2025.06.15' : '阜阳电站   /   现场台账',
  fontSize: 14,
  align: 'right',
})
box('day-energy', 24, 117, 400, 210, {
  title: '逆变器日发电量',
  barGradient: true,
  barWidth: 6,
  xLabelInterval: 2,
  showValueLabel: false,
  palette: ['#3cc0d6', '#51c3aa', '#6cb9d6'].map((color) => ({ color })),
  barGradientTo: '#33899e',
  showLegend: false,
})
box('wind', 24, 344, 400, 207, { title: '风向与风速' })
box('irr-trend', 24, 568, 400, 207, {
  title: '辐照强度趋势',
  areaGradient: true,
  areaOpacity: 0.23,
  showLegend: false,
  showDataZoom: false,
})
source('irr-trend').config_json.series.forEach((s, i) => (s.color = colors[i]))
box('irr-day', 24, 792, 400, 207, {
  title: '日累计辐照量',
  valueSize: 22,
  cellShell: 'plain',
  labelPlace: 'above',
  columns: '2',
  __cardStyle: { borderStyle: 'solid' },
})
box('analysis', 1496, 117, 400, 210, {
  title: '发电预测与目标',
  background: 'rgba(23,52,71,.84)',
  showBorder: true,
  showDotGrid: false,
  __container: { pad: 10 },
})
for (const [i, key] of ['analysis-1', 'analysis-2'].entries()) {
  box(key, 3, 3 + i * 78, 372, 77, {
    valueSize: 22,
    meter: {
      ...source(key).config_json.meter,
      kind: 'bar',
      source: 'range',
      height: 6,
      width: 268,
      color: colors[i],
      showPercent: false,
    },
    rowLines: [
      { left: 'label', left2: 'none', right: 'value', right2: 'none' },
      { left: 'meter', left2: 'none', right: 'badge', right2: 'none' },
    ],
    __cardStyle: bare,
  })
}
box('conv', 1496, 344, 400, 207, {
  title: '光伏系统转化率',
  shape: 'arc',
  valueSize: 25,
  fillStyle: 'stops',
  colorStops: [
    { at: 0, color: '#40d2aa' },
    { at: 58, color: '#24bbdf' },
    { at: 100, color: '#e4af59' },
  ],
  geometry: { arcSpan: 330, thickness: 6 },
  scale: { showRange: true, ticks: true, tickCount: 10 },
  readoutPlace: 'beside',
  readout: 'value',
  unitPlace: 'attached',
})
source('conv').config_json.items[0].label = '当前转化率'
source('conv').config_json.labelPlace = 'above'
box('office-inv', 1496, 792, 400, 207, {
  title: '办公楼逆变器',
  headSize: 12,
  nameSize: 14,
  valueSize: 15,
})
const current = add('power-history', 'trend-chart', 1496, 568, 400, 207, {
  title: '发电功率趋势',
  chartStyle: 'area',
  areaGradient: true,
  areaOpacity: 0.2,
  showLegend: true,
  showSymbol: false,
  unit: 'kW',
  precision: 1,
  series: [
    { name: '实际功率', color: colors[0] },
    { name: '预测功率', color: colors[3] },
  ],
})
current.bindings = ['kpi-top-1', 'analysis-2'].map((key, i) => ({
  ...structuredClone(source(key).bindings[0]),
  field_key: 'seriesValues[' + i + '].series',
}))
box(detail, 400, 190, 1040, 550, { title: '组串逆变器明细' })
source(detail).is_visible = false
box('weather', 400, 200, 720, 380, { title: '气象站 GF1-QXZ' })
source('weather').is_visible = false
add('kpi-detail', 'container', 400, 280, 900, 180, {
  showTitle: false,
  showDotGrid: false,
  __container: { pad: 0 },
}).is_visible = false
for (const [i, key] of ['kpi-top-3', 'kpi-top-4', 'kpi-top-5'].entries()) {
  source(key).parent_key = 'kpi-detail'
  box(key, 10 + i * 296, 12, 288, 152)
}
for (const [i, key] of ['kpi-top-1', 'kpi-top-2'].entries()) {
  const cfg = source(key).config_json
  box(key, 485 + i * 498, 122, 438, 67, {
    __cardStyle: bare,
    cellShell: 'plain',
    labelPlace: 'left',
    valueSize: 36,
    valueGlow: 3,
    valueColor: ink,
    labelTone: 'title',
    labelSize: 19,
    labelOpacity: 1,
    cellPadX: 4,
    icon: { ...cfg.icon, mode: 'badge', size: 36, fontSize: 22 },
  })
  cfg.items[0].icon = ''
  cfg.items[0].emoji = i ? '▥' : 'ϟ'
  label(
    'kpi-caption-' + i,
    i ? 'DAILY ENERGY YIELD' : 'ACTIVE POWER OUTPUT',
    527 + i * 498,
    176,
    310,
    17,
    11,
    { align: 'left', letterSpacing: 1, opacity: 0.68 },
  )
}
for (const key of ['analysis-1', 'analysis-2']) {
  const range = source(key).config_json.items[0].range
  Object.assign(range, { min: 0, max: Math.ceil(range.target * 1.25) })
}
const headerStrip =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 406 201"><defs><linearGradient id="t"><stop stop-color="#22718b"/><stop offset="1" stop-color="#19425b"/></linearGradient><pattern id="h" width="10" height="8" patternUnits="userSpaceOnUse"><path d="m-3-2 10 12m3-12 10 12" stroke="#36708a" stroke-width="4"/></pattern></defs><path fill="url(#t)" d="M0 6 6 0h153l8 6h239v22H0Z"/><path fill="url(#h)" d="M305 9h91v8h-91z"/></svg>'
source('analysis').config_json.backgroundImage =
  'data:image/svg+xml;base64,' + Buffer.from(headerStrip).toString('base64')
for (const key of ['irr-trend', 'power-history'])
  Object.assign(source(key).config_json, { timeSplits: 4, areaSmooth: true })
const map = add('site-map', 'geo-map', 429, 202, 1062, 648, {
  boundaries,
  relief: true,
  bearing: -106,
  showCapitals: false,
  showCapitalLabel: false,
  markerLabelPill: true,
  markerRipple: true,
  __cardStyle: bare,
  markers: [
    ['阜阳光伏电站', 115.8197, 32.897, '#fff0aa'],
    ['合肥市', 117.283, 31.861, '#b6f6ff'],
    ['黄山市', 118.317, 29.709, '#78e7ff'],
    ['宿州市', 116.984, 33.634, '#8de4ff'],
    ['安庆市', 117.044, 30.509, '#aaebee'],
  ].map(([label, lng, lat, color], i) => ({
    label,
    lng,
    lat,
    color,
    interactive: i === 0,
    unit: i === 0 ? 'kW' : '',
  })),
})
map.z_index = 0
map.bindings = [
  {
    ...structuredClone(source('kpi-top-1').bindings[0]),
    field_key: 'markerValues[0].value',
  },
]
modal('site-map', detail, '阜阳电站 · 组串逆变器')
label('province', '安徽省', 670, 743, 580, 64, 42, {
  weight: 700,
  letterSpacing: 8,
})
label('province-en', 'ANHUI PROVINCE', 670, 801, 580, 24, 14, {
  weight: 600,
  letterSpacing: 4,
  opacity: 0.76,
})
button('weather-link', '气象监测', 'weather', 188, 28, 110, 32, 'hdr')
button('inverter-link', '设备台账', detail, 319, 28, 110, 32, 'hdr')
button('forecast-link', '运行预测', 'analysis', 1373, 28, 110, 32, 'hdr')
button('yield-link', '发电指标', 'kpi-detail', 1506, 28, 110, 32, 'hdr')
for (const [i, [name, target]] of [
  ['场站指标', 'kpi-detail'],
  ['组串明细', detail],
  ['楼宇明细', 'office-inv'],
  ['气象数据', 'weather'],
].entries()) {
  button('detail-' + i, name, target, 672 + i * 148, 10, 134, 34, 'ftr')
}
box('wind', 668, 239, 560, 340)
source('wind').is_visible = false
button('wind-link', '风况观测', 'wind', 447, 28, 110, 32, 'hdr')
box('office-inv', 458, 250, 860, 265)
source('office-inv').is_visible = false
const mix = add('inverter-share', 'pie-chart', 24, 344, 400, 207, {
  title: '典型组串功率占比',
  chartStyle: 'raised',
  innerRadius: 39,
  outerRadius: 72,
  showValueLabel: false,
  centerText: 'sum',
  centerUnit: 'kW',
  unit: 'kW',
  precision: 1,
  showLegend: true,
  showTooltip: true,
  animation: false,
  slices: colors.map((color, i) => ({
    name: '组串 ' + String(i + 1).padStart(2, '0'),
    color,
  })),
})
mix.bindings = colors.map((_, i) => ({
  ...source(detail).bindings.find(
    (b) => b.field_key === 'cellValues[' + i + '].c1',
  ),
  field_key: 'sliceValues[' + i + '].value',
}))
const daily = add('building-yield', 'bar-chart', 1496, 792, 400, 207, {
  title: '楼宇日发电量',
  unit: 'kWh',
  barWidth: 19,
  barGradient: true,
  showValueLabel: true,
  palette: colors.map((color) => ({ color })),
  items: [{ name: '一号楼' }, { name: '二号楼' }],
  animation: false,
})
daily.bindings = [0, 1].map((i) => ({
  ...source('office-inv').bindings.find(
    (b) => b.field_key === 'cellValues[' + i + '].c2',
  ),
  field_key: 'barValues[' + i + '].value',
}))
const wings = [
  {
    x: 23,
    width: 420,
    yaw: 18.5,
    rows: [
      ['day-energy', 128, 4.0],
      ['inverter-share', 354, 1.45],
      ['irr-trend', 580, -1.15],
      ['irr-day', 805, -3.75],
    ],
  },
  {
    x: 1492,
    width: 406,
    yaw: -11.5,
    rows: [
      ['analysis', 128, -2.4],
      ['conv', 352, -0.95],
      ['power-history', 579, 0.75],
      ['building-yield', 803, 2.5],
    ],
  },
]
for (const { x, width, yaw, rows } of wings) {
  for (const [key, y, skew] of rows) {
    const node = source(key)
    box(key, x, y, width, 201, {
      __cardStyle: {
        ...node.config_json.__cardStyle,
        panelSkewY: skew,
        panelYaw: yaw,
      },
    })
  }
}
await writeFile(output, JSON.stringify(doc, null, 2) + '\n')
