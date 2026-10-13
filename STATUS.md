# 项目状态

更新日期：2026-10-13。当前版本v1.3.0，工作分支codex/stability-popup-redesign。

本轮已完成用户操作审查、稳定性修复和全部管理功能的弹窗重设计。用户明确选择所有管理留在弹窗，现提供「当前标签组」「已保存」「需要处理」「设置」四页签，固定底部操作、目录搜索、就近恢复、关联选择和清除确认。

保留原需求：自动同步和云关联分别默认关闭，扫描周期60秒、最低30秒。单向持续同步原生groups到bookmarks，同URL逐条保留，同名group用内部UUID区分；每组持续使用同一个folder。整组关闭、解除、删除及最后一个tab关闭保留最后成功快照。恢复读取当前直接书签，保留颜色并复用原folder。用户清除删除记录后继续暂停，只有明确选择才恢复。最小5项权限、无host权限、无远端服务。

修复包括只读状态重建关联并拒绝重复恢复、云模式跨重启本机基线与字段语义比较、未变化时保留远端标题和颜色、同UUID新本机ID目录返回等待确认、误删根目录Undo复用原ID、持续改title不延长成员删除等待、初始化失败可重试、重复URL重排不交换book身份、中断事务先修复再恢复、找回目录后原group重开防重复，以及冷worker删除事件颜色读取。未知新group可明确单独保存而不清除旧暂停身份。

验证：119/119项模拟测试及静态检查通过，35组隔离Chrome实际检查通过，扩展各文件源码SHA256一致。正常进程重启真实恢复原生groups；SIGKILL后本轮Chrome未重开groups，但原UUID、folder/bookmark ID和URL保留，弹窗手动恢复成功。即时强制退出前未落盘的标题与颜色回退到已有磁盘值，这一边界有原始证据。真实Google重新登录、跨设备云传输、电脑休眠及大规模实际Chrome未测试。

本地和云关联缓存均可升级原version=1数据。旧记录缺少独立本机基线时，云自动扫描首次只建立基线，不覆盖现存书签；需要立即用当前group保存时点击「立即同步」。多设备同时编辑和无法唯一识别的组仍需要用户注意或明确确认。

项目入口：README.md、docs/design.md、docs/user-behavior-audit-2026-10-13.md、docs/validation.md。原始记录在data，处理和测试脚本在scripts和tests；最新源码核对为data/source-verification.json，失败运行保留在data/browser-runs。

仓库：https://github.com/KafuuKion/chrome-tab-group-bookmarks-sync。2026-10-13用户重新登录后，认证状态恢复成功，实时仓库API确认private=true。代码提交8a2fd2d及此前状态留档已推送到codex/stability-popup-redesign分支，并读回远端提交319459e44329aea7b6a9bbd34334abf9d85c4a2a，与当时本地HEAD一致。main未由本轮修改。先前的HTTP401认证失败已解决；一次自动权限审核超时未执行，允许的一次重试推送成功。没有输出令牌或修改全局凭据设置。此段及推送回执作为后续文档提交同步到同一分支，最新分支提交以Git为准。没有主动重新加载日常Chrome的扩展；在chrome://extensions重新加载同一extension目录即可使用本地更新。没有发布Chrome Web Store版本。
