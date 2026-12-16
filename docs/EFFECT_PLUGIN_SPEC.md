# 三维模型特效插件包开发规范（API v1）

本文档定义 DigitalTwin 平台三维特效插件包（`.dtefx.zip`）的标准目录结构、清单格式（`plugin.json`）、配置表单 Schema、三级运行时开发契约、安全闸门以及本地打包自检流程。架构取舍见 [ADR-0070](adr/0070-三维模型特效插件化与分级安全运行时.md)。

---

## 1. 核心概念

平台将三维特效拆为三层：

1. **特效插件（Effect Plugin）**：全局可复用的渲染能力单元（内置或上传导入），携带不可变 SemVer 版本、配置表单定义 `configSchema`、默认变量模板 `variables` 与示例预设 `presets`。
2. **模型特效方案（Asset Model Effect）**：挂在单个 3D 模型素材下（`models/{asset_id}/effects/{effect_id}.json`）。
   - `schemaVersion: 1`：存量单文件声明式特效包，保持零改动兼容。
   - `schemaVersion: 2`：由一个或多个已发布特效插件实例组合而成，可在页面可视化配置并实时预览。
3. **大屏点位绑定（Twin Node Binding）**：在大屏 3D 孪生编辑器中为方案声明的 `variables` 绑定现场实时点位、静态值或线性缩放（沿用 `modelEffectValues`）。

---

## 2. 插件包归档规范（`.dtefx.zip`）

### 2.1 标准目录结构

```text
<slug>-<version>.dtefx.zip
├── plugin.json               # 必填：插件清单、configSchema、variables、presets、preview
├── README.md                 # 可选：说明文档
├── thumbnail.png             # 可选：封面图（推荐 512×320 PNG/WebP，≤ 512 KiB）
├── entry.mjs                 # runtime="esm" 时必填：单文件 ES 模块
├── shader.json               # runtime="shader" 时必填：几何载体与 uniform 映射
├── shaders/                  # runtime="shader" 时存放 GLSL
│   ├── main.vert.glsl
│   └── main.frag.glsl
├── template.json             # runtime="declarative" 时必填：内置原语编排模板
└── assets/                   # 可选：静态贴图（.png/.webp/.jpg）
```

### 2.2 归档硬限制（服务端与打包工具双重拦截）

| 项目 | 限制 |
| --- | --- |
| 压缩包总大小 | ≤ 5 MiB |
| 解压后总大小 | ≤ 10 MiB（防止 Zip Bomb） |
| 包内文件总数 | ≤ 64 个 |
| 单文件最大体积 | ≤ 2 MiB（GLSL 单文件 ≤ 64 KiB，ESM 单文件 ≤ 512 KiB） |
| 路径规范 | 仅允许相对 POSIX 路径，禁止 `..`、前导 `/`、反斜杠、空字节、符号链接及隐藏目录（`__MACOSX/` 等） |
| 文件后缀白名单 | `.json`、`.md`、`.png`、`.webp`、`.jpg`、`.jpeg`、`.glsl`、`.vert`、`.frag`、`.mjs`（仅 `runtime="esm"` 允许 `.mjs`） |
| 图片魔数校验 | `.png` / `.webp` / `.jpg` 必须通过二进制文件头核验 |

---

## 3. `plugin.json` 清单规范

### 3.1 顶层字段

| 字段 | 类型 | 必填 | 约束 |
| --- | --- | --- | --- |
| `apiVersion` | `1` | 是 | 当前固定为 `1` |
| `slug` | `string` | 是 | 全局唯一插件标识，`^[a-z0-9][a-z0-9._-]{1,63}$`（禁止 `builtin.` 前缀，保留给系统内置） |
| `name` | `string` | 是 | 展示名称，1–128 字符 |
| `version` | `string` | 是 | 严格 SemVer：`MAJOR.MINOR.PATCH`（已发布版本不可覆盖，升级须递增版本） |
| `category` | `string` | 是 | `fluid` \| `thermal` \| `mechanics` \| `environment` \| `indicator` \| `material` \| `composite` \| `custom` |
| `runtime` | `string` | 是 | `declarative` \| `shader` \| `esm` |
| `entry` | `string` | 是 | 入口相对路径：`declarative` 指向 `.json`、`shader` 指向 `shader.json`、`esm` 指向 `.mjs` |
| `description` | `string` | 否 | 简介，≤ 500 字符 |
| `author` | `string` | 否 | 作者/组织名，≤ 128 字符 |
| `license` | `string` | 否 | 许可证标识，≤ 64 字符 |
| `thumbnail` | `string` | 否 | 封面图相对路径（须存在于包内） |
| `tags` | `string[]` | 否 | 标签列表，≤ 12 个，每个 ≤ 32 字符 |
| `preview` | `object` | 否 | 素材库默认预览舞台（`stageGeometry`: `box`\|`cylinder`\|`sphere`\|`grid`，`stageSize`: `[w,h,d]`，`camera`: `{position,target,fov}`） |
| `variables` | `VariableSpec[]` | 否 | 插件消费的实时变量模板，≤ 64 个 |
| `configSchema` | `ConfigSchema` | 是 | 页面可视化配置表单结构（`groups` + `fields`） |
| `presets` | `PresetSpec[]` | 否 | 一键试演预设（`key`、`label`、`description`、`config`、`variableValues`） |

### 3.2 `configSchema` 字段控件规范

每个 `field` 包含：`key`（`^[A-Za-z0-9_-]{1,64}$`）、`label`、`type`、`group`（可选）、`default`、`help`（可选）、`when`（可选条件显隐）。

| `type` | 含义 | 附加属性 | 默认值类型 |
| --- | --- | --- | --- |
| `number` | 数值 / 滑块 | `min`、`max`、`step`、`unit` | `number` |
| `boolean` | 开关 | — | `boolean` |
| `string` | 单行文本 | `maxLength`、`placeholder` | `string` |
| `select` | 闭合单选 | `options: [{value, label}]` | `string` |
| `color` | 颜色选择器 | — | `#RRGGBB` |
| `vec3` | 三维局部坐标 `[x,y,z]` | `step`、`unit` | `[number, number, number]` |
| `path3d` | 三维折线路径点数组 | `minPoints`（默认 2） | `Array<[number, number, number]>` |
| `bbox3d` | 三维包围盒 `{min, max}` | — | `{min: Vec3, max: Vec3}` |
| `nodeName` | 模型节点名拾取 | — | `string` |
| `nodeNameList` | 多模型节点名拾取 | — | `string[]` |
| `materialName` | 模型材质名选择 | — | `string` |
| `varRef` | 引用当前模型方案的变量 `key` | — | `string` |
| `list` | 可重复子项对象数组 | `itemFields: FieldSpec[]`、`maxItems` | `Array<Record<string, unknown>>` |

---

## 4. 三级运行时开发契约

### 4.1 `declarative`（声明式原语编排插件）

`entry` 指向 `template.json`，可将系统内置原子能力按行业语义封装为带自定义配置表单的插件：

```json
{
  "targetKind": "airflow",
  "defaults": { "particleCount": 600, "particleSize": 0.18 },
  "bindings": {
    "intakeColor": "$config.intakeColor",
    "coolColor": "$config.coolColor",
    "speedVar": "$config.speedVar",
    "streamlines": "$config.streamlines"
  }
}
```

### 4.2 `shader`（受限 GLSL 着色器插件）

`entry` 指向 `shader.json`，无需任何 JavaScript 即可实现自定义三维几何与着色视觉：

```json
{
  "geometry": {
    "kind": "cylinder",
    "radiusTop": "$config.radius",
    "radiusBottom": "$config.radius",
    "height": "$config.maxHeight",
    "radialSegments": 48,
    "openEnded": false
  },
  "transform": {
    "position": "$config.center",
    "rotation": [0, 0, 0],
    "scale": [1, 1, 1]
  },
  "material": {
    "vertexShader": "shaders/main.vert.glsl",
    "fragmentShader": "shaders/main.frag.glsl",
    "transparent": true,
    "depthWrite": false,
    "blending": "normal",
    "side": "double"
  },
  "uniforms": {
    "uLiquidColor": { "type": "color", "source": "$config.liquidColor" },
    "uAlarmColor": { "type": "color", "source": "$config.alarmColor" },
    "uWaveSpeed": { "type": "float", "source": "$config.waveSpeed" },
    "uOpacity": { "type": "float", "source": "$config.opacity" },
    "uLevel": { "type": "float", "source": "$var.$config.levelVar", "min": 0, "max": 100, "normalize": true },
    "uAlarm": { "type": "float", "source": "$var.$config.alarmVar" }
  }
}
```

支持的 `geometry.kind`：`box`、`cylinder`、`sphere`、`plane`、`ring`、`torus`、`tube`（使用 `points: "$config.path"` 与 `radius`）、`cone`。

平台向所有 `shader` 插件自动注入标准内置 uniform：
- `uniform float uTime;`（累计运行秒数）
- `uniform float uDelta;`（帧间隔秒数，钳制 ≤ 0.1）
- `uniform float uWorldScale;`（模型世界缩放）
- `uniform float uMotionScale;`（`prefers-reduced-motion` 系数：`0.25` 或 `1.0`）

### 4.3 `esm`（受控 ES 模块 Three.js 渲染插件）

`entry` 指向单文件 `entry.mjs`，默认导出无参工厂函数 `createEffectPlugin()`：

```js
export default function createEffectPlugin() {
  let group = null
  let ringMesh = null
  let cfg = {}

  return {
    mount(ctx) {
      const { THREE } = ctx
      group = ctx.group
      cfg = { ...ctx.initialConfig }
      const geo = ctx.track(new THREE.RingGeometry(0.8, 1.0, 48))
      const mat = ctx.track(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(cfg.color || '#00e5ff'),
          transparent: true,
          opacity: 0.75,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      )
      ringMesh = new THREE.Mesh(geo, mat)
      ringMesh.rotation.x = -Math.PI / 2
      group.add(ringMesh)
    },

    applyConfig(nextConfig) {
      cfg = { ...nextConfig }
      if (ringMesh) {
        ringMesh.material.color.set(cfg.color || '#00e5ff')
        const scale = Number(cfg.radius || 1)
        ringMesh.scale.setScalar(scale)
      }
    },

    update(frame) {
      if (!ringMesh) return
      const speed = frame.readVar(String(cfg.speedVar || 'speed'), 10)
      ringMesh.rotation.z += frame.dt * (0.2 + speed * 0.05) * frame.motionScale
    },

    dispose() {
      ringMesh = null
      group = null
    },
  }
}
```

#### `esm` 插件安全红线（服务端静态扫描拦截）
- **禁止** `import` 任何外部模块或 URL（Three.js 一律由 `ctx.THREE` 注入）。
- **禁止** 访问或引用：`eval`、`Function`、`window`、`document`、`globalThis`、`self`、`localStorage`、`sessionStorage`、`indexedDB`、`cookie`、`fetch`、`XMLHttpRequest`、`WebSocket`、`EventSource`、`sendBeacon`、`importScripts`、`Worker`、`SharedWorker`、`__proto__`、`constructor.constructor`。
- **必须** 通过 `ctx.track()` 登记自行创建的 GPU 资源；卸载或连续报错（≥ 3 次）熔断时，平台强制释放 `ctx.group` 及所有追踪资源并还原原模型材质/节点变换。

---

## 5. 本地校验与打包工具

开发完成后使用仓内打包工具进行离线校验并输出 `.dtefx.zip`：

```bash
uv run --python 3.12 --no-project python scripts/pack_effect_plugin.py <插件源码目录> -o <输出文件>.dtefx.zip
```

工具会执行与平台服务端一致的校验流程（目录结构、大小限制、`plugin.json` Schema、GLSL/ESM 静态安全扫描、文件 SHA-256 清单），校验通过后即可在「素材库 → 特效插件 → 导入特效插件」上传试演并发布。
