# 项目状态

更新日期：2026-10-23。当前版本v1.4.0，工作分支codex/stability-popup-redesign，起点提交3b9b324。用户不能确认日常Chrome当前加载版本，未将代码复现断言为其现场重复目录原因。

本轮已实现目标书签目录最后同步日期，格式为Research（最后同步：2026-10-23）。日期取执行设备本地日期，只在成功同步或核对原生内容与目录完全一致后更新；关闭快照、暂停、失败、读取状态和恢复group不更新日期。日期不作为映射身份，不带回原生group名；云端内容不同且本机未变时保留旧日期。日期改名中途关闭也恢复原名和上次成功快照。弹窗显示实际目录名称、日期及运行中版本号。

重复保护增加三类回归：部分重开同时参考独立本机快照；映射缺失时只读发现旧根目录和合法标记，确认前不自动创建或绑定；已关闭快照的原目录暂缺时仍保护可能重开的组，即使另一组正常同步也不绕过。新发现目录须确认，仍可能对应打开组时先处理关联，没有可能打开组时允许确认恢复。云自动首建不根据固定秒数推定账号书签已下载完成。已有有效映射仍按唯一URL及重复次数恢复。原有重复目录不自动合并或删除。

保留原需求：所有管理在四页签弹窗内；自动同步与云关联分别默认关闭，扫描60秒、最低30秒；单向group到bookmarks，同URL逐条、同名UUID分离；关闭/解除/删除group保留单个原folder最后成功内容；恢复复用原folder并保留颜色；清除已删除记录后仍暂停，明确操作才恢复。权限保持tabGroups/tabs/bookmarks/storage/alarms，无host权限和扩展远端服务。

验证已完成：169/169项模拟测试及静态检查、38组隔离真实Chrome检查通过，data/source-verification.json核对所有扩展文件SHA256一致。正常重启实际恢复原生groups；实际删除根目录后Undo复用原ID；仅清除映射并重新加载后未改写书签、未新增目录，明确选择后复用UUID及folder/bookmark IDs。真实SIGKILL保留ID和URL，本轮Chrome重开groups，但未落盘标题与颜色回退到已有磁盘值。真实Google重新登录、跨设备传输、休眠及大规模实际Chrome未测试。

已核对GitHub认证有效、目标仓库private=true。仓库为https://github.com/KafuuKion/chrome-tab-group-bookmarks-sync，交付分支codex/stability-popup-redesign。main未修改；实现提交b48a14e08b6a5d345f190daad1bc64df9a0baa6e已成功推送，并通过git ls-remote读回一致；远端main仍为dfed51a5819f4b5c286f5fcf981973649ef8df69。交付回执见docs/delivery-2026-10-23.md。没有发布Chrome Web Store，也没有主动重新加载日常Chrome扩展。更新后在chrome://extensions重新加载同一extension目录，并到弹窗设置确认版本1.4.0。

项目入口：README.md、docs/design.md、docs/sync-date-design-2026-10-22.md、docs/duplicate-audit-2026-10-22.md和docs/validation.md。最新原始验证在data，逐次运行在data/browser-runs，旧119/35证据归档data/audit-2026-10-22/previous-v1.3.0。测试profile位于data/browser-profile，不纳入Git。
