# 分诊标签

skills 用五个标准分诊角色说话。这张表把角色映射到本仓 issue tracker 里实际使用的标签串。

| skills 中的角色    | 本仓实际标签      | 含义                       |
| ----------------- | ---------------- | ------------------------- |
| `needs-triage`    | `needs-triage`   | 需要维护者评估             |
| `needs-info`      | `needs-info`     | 等待报告者补充信息         |
| `ready-for-agent` | `ready-for-agent`| 规格完整，可交给 AFK agent |
| `ready-for-human` | `ready-for-human`| 需要人来实现               |
| `wontfix`         | `wontfix`        | 不予处理                   |

skill 提到某个角色时（例如"打上 AFK-ready 分诊标签"），用表中对应的标签串。

右列记录 GitHub 上的标签名。`gh issue edit --add-label` 按字面匹配，改用其他标签时先在 GitHub 创建，再更新表格。
