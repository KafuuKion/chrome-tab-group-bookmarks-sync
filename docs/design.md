# 简要设计

日期：2026-10-08。目标：macOS Chrome的Manifest V3本地扩展，将当前打开的原生Tab Group单向持续同步到书签。

## 数据和身份

- 在本地书签栏创建专用的「Tab Group Sync」目录，每组对应一个子目录。未命名group使用「未命名标签组」。已有同名普通书签目录不自动接管。
- `chrome.storage.local`持久保存组UUID、folder ID、最后成功快照及恢复所需信息。`chrome.storage.session`保存本次浏览器会话的group ID到UUID关联，避免service worker休眠后丢失身份。
- 每个tab对应一条bookmark，不按URL去重。会话内优先用tab ID定位；恢复后按URL及出现次数匹配原有bookmark。
- Chrome的group ID和tab ID只在会话内唯一。跨重启通过包含重复次数的URL列表做唯一匹配；内容变化或完全相同的多个候选无法可靠判定时暂停该组，通过popup明确选择旧folder或新建。禁止仅靠组名匹配，也禁止宣称API能提供绝对可靠的跨重启身份。

## 同步和快照

- 顶层同步注册tabs、tabGroups及bookmarks事件；约800ms合并连续变化。查询所有原生groups和tabs，排除无痕窗口。
- 只处理URL、title、成员、顺序和组名。颜色和折叠状态不写书签。
- 所有同步操作串行。缩减成员先等待稳定，再确认group仍存在；整组消失则保持最后成功快照。书签修改前保存事务快照；整组在同步中消失时恢复上一次成功快照。
- 专用folder中的直接bookmark以group为准，手动改动会被覆盖。子folder不递归删除。folder移动后继续按ID识别；folder删除后为仍打开的group重建。
- 使用alarms每分钟补偿事件遗漏、同步失败或worker中止，不维持常驻worker。每次启动重新检查alarm。
- popup显示同步状态、错误、恢复冲突，提供立即同步和明确的恢复选择。

## 权限和交付

- 仅使用`tabGroups`、`tabs`、`bookmarks`、`storage`、`alarms`。不使用host permissions、content scripts、远端服务或`storage.sync`。
- 扩展自身只在本地处理数据。Chrome自身的书签同步设置仍由Chrome控制。
- 无构建步骤，Load unpacked选择`extension/`。README说明安装、行为、权限及限制。
- Node内置test runner模拟Chrome API，验证成员增删、导航、同名组、重复URL、关闭快照、恢复、worker重启、事件及失败重试。尽可能用隔离的真实浏览器profile做端到端验证，不操作日常profile。

## 参考

- [Tab Groups API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)：group ID会话内唯一；group跨窗口移动可能出现removed/created事件。
- [Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)：tab ID会话内唯一；`tabs`权限提供URL和title。
- [Bookmarks API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks)：bookmark ID在同一profile内跨重启保持；Chrome134+可能有多个书签栏。
- [Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)：local持久保存，session用于worker之间的会话数据。
- [Service worker生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)：worker可能在空闲后终止，不能只依赖全局变量。
- [Alarms API](https://developer.chrome.com/docs/extensions/reference/api/alarms)：定时补偿和重试。
