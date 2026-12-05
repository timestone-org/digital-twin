# 大屏初始化素材来源

素材包收录八张最终演示大屏引用的模型、图片和图标。`manifest.json` 记录素材的稳定 UUID、类型、原件字节数和 SHA-256。同一原件用作图片和图标时，两个 UUID 各自保留，ZIP 内只存一份文件。`assets.zip` 的 `LICENSES/` 目录包含与上游固定提交逐字节核对过的第三方许可。

## 模型

| 素材 | 来源与处理 | 许可及署名 |
| --- | --- | --- |
| `factory-astra-campus-v2.glb` | DigitalTwin 原创厂房程序化模型，随 GLB 内嵌表面贴图。 | 项目原创素材 |
| `wind-nacelle-v2.glb` | 将上游生成的风机机舱几何导出为 GLB，透明件增加贴合曲面的 UV 网格。 [风机几何源码](https://github.com/agentthink/three-screen-lab/blob/f413a2f1f2efd556b37797c8e8971fcde7514d88/src/screens/wind/model.js) | MIT，© 2026 yinweinidongle and VIZ / LAB contributors，见 `LICENSES/wind-LICENSE.txt`。 [上游素材许可说明](https://github.com/agentthink/three-screen-lab/blob/f413a2f1f2efd556b37797c8e8971fcde7514d88/THIRD_PARTY_NOTICES.md) |
| `port-terminal.glb` | DigitalTwin 原创港口码头程序化模型。 | 项目原创素材 |
| `airport-operations.glb` | DigitalTwin 原创双指廊航站区程序化模型。 | 项目原创素材 |
| `city-grid.glb` | DigitalTwin 原创城市街区程序化模型。 | 项目原创素材 |
| `water-pretreatment-soft.glb` | 将上游水处理场景几何导出为 GLB，调整地面颜色和网格透明度。 [水处理几何源码](https://github.com/agentthink/scada-deck/blob/5c007ffdc76b927944d0252ee2bf95ab8e604b16/assets/models/water-process/water-process.js) | MIT，© 2026 Migeking，见 `LICENSES/water-LICENSE.txt`。 [上游许可](https://github.com/agentthink/scada-deck/blob/5c007ffdc76b927944d0252ee2bf95ab8e604b16/LICENSE) |
| `utilities-cutaway.glb` | DigitalTwin 原创公用工程剖切程序化模型。 | 项目原创素材 |
| `warehouse-cyber-final.glb` | 改编自上游仓储模型，调整夜间材质、灯光和车辆位置。上游 GLB 的 SHA-256 与归档模型内嵌的来源校验值一致。 [仓储模型原件](https://github.com/Xxcool/smart-warehouse/blob/13f04d17304fedbc4cb4cf53002c4eb4abc4d188/public/smart_warehouse.glb) | MIT，© 2026 Xxcool，见 `LICENSES/warehouse-LICENSE.txt`。 [上游许可](https://github.com/Xxcool/smart-warehouse/blob/13f04d17304fedbc4cb4cf53002c4eb4abc4d188/LICENSE) |

## 图片与图标

- `wind-icon-*.png` 由上游风电模板中的五个 SVG 图标分别渲染为透明 PNG，并调整描边与填色。MIT，© 2026 yinweinidongle and VIZ / LAB contributors，见 `LICENSES/wind-LICENSE.txt`。 [风电图标模板](https://github.com/agentthink/three-screen-lab/blob/f413a2f1f2efd556b37797c8e8971fcde7514d88/src/screens/wind/template.html)
- Lucide 的 `*-light.svg` 与 `*-dark.svg` 使用 v0.468.0 的图标路径，修改描边颜色并保留署名。ISC，见 `LICENSES/lucide-LICENSE.txt`，其中也保留了对原 Feather 部分的署名。 [图标源码](https://github.com/lucide-icons/lucide/tree/f12b0de177fbc2a6795e99be065887e72b237123/icons) · [上游许可](https://github.com/lucide-icons/lucide/blob/f12b0de177fbc2a6795e99be065887e72b237123/LICENSE)
- 其余 SVG，包括项目边框、页头、风电表盘、公交标识及水电气标识，由 DigitalTwin 演示制作流程生成。

风电演示导出的五个图片节点可在 `config_json.src` 使用以下素材引用。

| 节点 `client_key` | 素材文件 | 素材引用 |
| --- | --- | --- |
| `heading-icon` | `wind-icon-heading.png` | `asset:01a24427-6243-7647-b0ae-b6e2d7a064c3` |
| `power-icon` | `wind-icon-power.png` | `asset:01a24427-6243-7dcf-a10c-0b427cc4d875` |
| `speed-icon` | `wind-icon-speed.png` | `asset:01a24427-6243-776d-a79b-b6de0a605b02` |
| `temperature-icon` | `wind-icon-temperature.png` | `asset:01a24427-6243-7aee-92b8-e9942e8e4dcb` |
| `machine-icon` | `wind-icon-unit.png` | `asset:01a24427-6243-7727-b436-5ca22f691809` |
