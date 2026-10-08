# 项目状态

更新日期：2026-10-08。

当前版本v1.2.0。用户已确认v1.0在日常Chrome可用；v1.2.0已完成代码、README、设计和验证，尚未替用户重新加载日常Chrome扩展或修改日常书签。

持续同步方向仍是Chrome原生tab group到bookmarks。默认自动同步关闭，扫描周期60秒可配置，检测所有普通窗口的groups及名称，恢复书签时读取当前直接bookmarks并复用原folder、固定UUID和颜色。重复URL逐条保留；同名group保持独立；单个group持续更新原folder，不保存多份历史快照。

本次新增：已删除folder单独列出，打开面板、书签删除事件和同步时检测。逐个或全部清除均需确认并可取消。清除仅移除旧folder缓存和关联；用户明确要求继续暂停对应group，直到明确恢复同步。暂停偏好独立持久保存，不保留旧folder ID/bookmark ID，重载和浏览器重启后仍保护该group。线索不足或原生ID复用时先要求选择；不会自动生成替代folder。

本次新增：默认关闭的「云同步关联」开关。开启后在folder内发布一条专用书签标记，UUID和颜色随Chrome自身书签同步。另一设备也需启用此开关和Chrome书签同步，按标记重建本机folder/bookmark ID，不要求Load unpacked扩展ID相同。恢复和普通同步跳过标记。重复身份、损坏标记和身份冲突暂停同步；关闭开关保留标记，停止发布及导入。已删除并清除的本地身份不会因迟到的云副本复活。

云同步限制：现有本地目录不自动复制或迁移；面板显示syncing字段，提示用户将本地folder移入Chrome账号书签。新的cloud目录优先在账号书签栏创建。设置、已删除列表和暂停偏好仍本地。自动扫描只在本机group变化时写普通bookmarks，手动同步仍以本机为准；两设备同时修改可能覆盖，建议仅在正在使用的设备开启自动同步。

Chrome操作说明已核对官方帮助和Chromium实现：「グループを解除」保留打开的tabs，取消并移除已保存group；「グループを削除」删除已保存group并关闭当前成员tabs，原生同步开启时均移除其他设备上的同一group。扩展对这两个动作及整组关闭均保留原folder的最后成功快照，只有普通书签folder本身被删才进入「已删除」。证据和URL在data/chrome-group-actions.json及README。

验证：69项Chrome API模拟测试与静态检查通过；隔离的macOS Chrome for Testing152完成29组真实端到端检查，runtimeErrors为空。覆盖现有21组功能和新增8组云关联/删除/暂停/恢复操作。真实测试使用未登录profile，未验证Google服务器及两台实际登录设备之间的传输。Chrome账号书签优先选择由模拟测试覆盖。现有重复folder未自动合并或删除，用户实际重复的具体原因仍未确定。

证据：data/static-tests.json、data/browser-test.json，历次运行原始记录保留在data/browser-runs。data/popup-cloud.png和data/popup-deleted-confirmation.png已查看。交付扩展源码SHA256与静态及最后真实浏览器测试逐一核对，脚本scripts/verify-source.mjs和结果data/source-verification.json可复核。运行脚本在scripts，模拟测试在tests，决策在docs/design.md，验证范围在docs/validation.md。

交付：本地Git提交，不推送远端。保持已有安装和本地数据，在chrome://extensions重新加载扩展后使用。先在两台设备分别启用云关联并确认Chrome书签同步；面板若提示本地folder，需要在Chrome书签管理器移入账号书签。
