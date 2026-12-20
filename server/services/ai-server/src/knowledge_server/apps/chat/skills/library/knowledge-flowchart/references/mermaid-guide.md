# Mermaid v11 绘图规范与避坑范例

## 1. 流程图与泳道子图（`flowchart TD` / `flowchart LR`）

```mermaid
flowchart TD
    subgraph S1["值班排查阶段"]
        A["监测 2#冷机 (COP < 4.20)"] --> B{"蒸发器趋近温度 > 2.0℃?"}
        B -->|是| C["判定结垢或冷媒不足"]
        B -->|否| D{"冷凝器趋近温度 > 2.5℃?"}
    end
    subgraph S2["处置与闭环"]
        C --> E["安排洗管与检漏"]
        D -->|是| F["检查冷却塔填料与水流量"]
        D -->|否| G["核查负荷率 (<40% 优化台数)"]
    end
    classDef danger fill:#dc2626,color:#ffffff,stroke:#991b1b;
    class A danger;
```

## 2. 状态机图（`stateDiagram-v2`）

```mermaid
stateDiagram-v2
    [*] --> 停机
    停机 --> 自检: 启动指令
    自检 --> 空载启动: 自检通过
    空载启动 --> 加载运行: 排气压力正常
    加载运行 --> 卸载运行: 压力 >= 0.85MPa
    卸载运行 --> 停机: 卸载超时 15min
    加载运行 --> 喘振保护: 触发喘振告警
    喘振保护 --> 故障停机: 3分钟未消除
```

## 3. 时序图（`sequenceDiagram`）

```mermaid
sequenceDiagram
    participant PLC as 现场PLC
    participant Collector as 数采服务
    participant Engine as 告警引擎
    PLC->>Collector: 超限触发
    Collector->>Engine: 上报异常值
    Engine->>Engine: 去抖确认 (30s)
    alt 人工确认
        Engine-->>Collector: 记录已确认
    else 超时升级
        Engine-->>Collector: 升级派单
    end
```

## 4. 常见语法报错自查
- 节点内裸写 `A[出水温度(℃) > 8.5]` 会把 `(` 识别为圆角节点语法，改为 `A["出水温度 (℃) > 8.5"]`。
- 把 `classDef` 写在第一行会导致无法识别图表类型，必须放在 `flowchart TD` 声明之后。
- 分支箭头文字含特殊符号时用双引号：`B -->|"压差 >= 0.15MPa"| C`。
