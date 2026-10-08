# 简要设计

日期：2026-10-08。目标：macOS Chrome的Manifest V3本地扩展，将当前打开的原生Tab Group单向持续同步到书签。此文件在实现前创建并提交，下面的补充记录最终实现决策。

## 数据和身份

- 在本地书签栏创建专用的「Tab Group Sync」目录，每组对应一个子目录。未命名group使用「未命名标签组」。已有同名普通书签目录不自动接管。
- `chrome.storage.local`持久保存组UUID、folder ID、最后成功快照及恢复所需信息。`chrome.storage.session`保存本次浏览器会话的group ID到UUID关联，避免service worker休眠后丢失身份。
- 每个tab对应一条bookmark，不按URL去重。会话内优先用tab ID定位；恢复后按URL及出现次数匹配原有bookmark。
- Chrome的group ID和tab ID只在会话内唯一。跨重启通过包含重复次数的URL列表做唯一匹配；列表排序后比较，顺序变化不影响恢复身份，重复次数影响恢复身份。内容变化或完全相同的多个候选无法可靠判定时暂停该组，通过popup明确选择旧folder或新建。组名和部分URL重叠仅用于提示可能需要人工恢复，不会直接建立关联。
- 恢复候选包括上次打开的组及所有已关闭或ungroup后保留的folder。安装或重新加载时，从本地持久映射恢复候选；同一会话的跨窗口移动、解除后重新分组通过完整tab ID集合恢复关联。

## 同步和快照

- 顶层同步注册tabs、tabGroups及bookmarks事件；约800ms合并连续变化。查询所有原生groups和tabs，排除无痕窗口。
- 只处理URL、title、成员、顺序和组名。颜色和折叠状态不写书签。
- 所有同步操作串行。缩减成员先等待1.4秒稳定，再确认group仍存在；整组消失则保持最后成功快照。书签修改前保存事务快照；整组在同步中消失时恢复上一次成功快照。下一次worker启动也会先恢复未完成的事务。
- 创建目录前持久保存创建标识，临时目录名包含创建标识。中途终止后继续使用对应临时目录，避免新建同名目录。完成后用户只看到正式目录名。
- 专用folder中的直接bookmark以group为准，手动改动会被覆盖。子folder不递归删除。folder移动后继续按ID识别；folder删除后为仍打开的group重建。
- 开启自动同步时使用alarms按设置的扫描周期补偿事件遗漏、同步失败或worker中止，默认60秒，不维持常驻worker。每次启动重新检查开关和alarm。
- popup显示同步状态、错误、恢复冲突，提供立即同步和明确的恢复选择。

## 权限和交付

- 仅使用`tabGroups`、`tabs`、`bookmarks`、`storage`、`alarms`。不使用host permissions、content scripts、远端服务或`storage.sync`。
- 扩展自身只在本地处理数据。Chrome自身的书签同步设置仍由Chrome控制。
- 无构建步骤，Load unpacked选择`extension/`。README说明安装、行为、权限及限制。
- Node内置test runner模拟Chrome API，验证成员增删、导航、同名组、重复URL、关闭快照、恢复、worker重启、事件及失败重试。尽可能用隔离的真实浏览器profile做端到端验证，不操作日常profile。

## v1.1自动同步设置与检测列表

- 新增本地设置：自动同步默认关闭，补偿扫描周期默认60秒，使用直接数值输入框修改。Chrome常规alarms最短周期为30秒，因此输入要求30秒以上的整数。
- 自动同步关闭时，安装、worker启动、浏览器事件、alarm及popup读状态均不会主动修改bookmarks。仍记录浏览器变化信息以保护关闭快照；用户点击「立即同步」可完成一次同步及同一次操作需要的删除稳定等待。
- 开启后继续按事件合并同步，并用用户设置的周期扫描补偿遗漏；修改周期后重建alarm；关闭后清除alarm和已排队的自动任务。已开始的同步串行完成后再返回关闭成功，避免留下半次写入。
- 设置独立保存在`storage.local`，升级旧版本时没有设置的用户默认关闭自动同步，原UUID、folder ID及快照保持。
- popup独立读取`tabGroups.query({})`和`tabs.query({})`，显示所有普通窗口的原生group数量、名称、tab数量及窗口序号。重复名称保留各自一行，未命名group显示「未命名标签组」。检测列表与旧的同步关联数量分开。
- 面板显示期间定时只读刷新列表和状态，不能触发书签写入，也不能重置正在输入的设置或恢复选择。检测失败明确显示错误，不把失败当成零个group。

## 从书签恢复tab group

- 用户确认「双向连接」指从书签恢复后继续关联原folder。持续同步方向仍为tab group到bookmarks，离线快照在恢复时由bookmarks读入。
- popup列出扩展管理的书签folder，选择已经关闭或解除的组，读取folder内全部直接bookmarks的当前URL、title和顺序，逐条创建tabs并组成原生group，保留重复URL。
- 恢复后复用原UUID和folder ID，绑定新group ID、新tab ID到原bookmark ID。自动同步关闭时，恢复只创建tabs/group和关联，不修改现有bookmarks。
- 颜色作为本地元数据保存，在同步和已关联group的颜色事件中记录。旧版本未记录颜色的folder提示后使用灰色。颜色不写普通bookmark节点。
- 已打开的folder关联不能重复恢复，判断采用实时group检测。恢复失败时只关闭本次创建的tabs，保留原folder。子folder保持原结构，不展开进group。

## v1.1.1单个group只保留一个folder

用户明确不需要为同一个group保留多份快照。当前快照仍是原folder的最后成功内容，不创建历史版本。已复现旧规则的问题：明确关闭或ungroup后，旧record被排除在恢复候选之外，再次通过Chrome或手动打开同样的group会被当成新group并创建第二个folder。

- 所有未关联的旧record，包括旧版标记为不可恢复的关闭快照，参与后续关联恢复；无需用户清空本地数据。
- 同一会话内完整tab ID集合能够唯一对应时，复用原UUID和folder，即使解除后先完成了一次同步，或URL和名称随后变化。
- 其余情况按包含重复次数的完整URL列表唯一匹配，仍同时检查所有打开group对同一folder的竞争。每个folder最多关联一个打开group；实际同时存在的两个同名group继续分别保存。
- 旧folder的名称相同或URL部分重叠，但完整内容无法唯一对应时，暂停关联，要求用户明确选择旧folder或确认这是独立的新group。不能默认选中「新建独立目录」。
- 重新加载扩展后，旧的打开group尚未找回关联时，即使它改名且全部URL改变，也先要求选择关联，不能静默创建第二个folder。纯粹重复同步或重新加载、内容不变时应自动复用原UUID、folder ID和bookmark ID。
- 已产生的两个folder可能来自同一group，也可能是两个真实group。未读取用户的实际书签内容前，不能自动合并或删除。存在多个候选时可选择其中一个继续同步，不再自动创建第三份。

验证重点：重复同步、关闭/解除后重新打开、旧版本关闭record的恢复、扩展重新加载及浏览器重启均复用同一folder；保留同URL多tab和同时存在的同名独立groups；冲突不创建新folder。

## 参考

- [Tab Groups API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)：group ID会话内唯一；group跨窗口移动可能出现removed/created事件。
- [Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)：tab ID会话内唯一；`tabs`权限提供URL和title。
- [Bookmarks API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks)：bookmark ID在同一profile内跨重启保持；Chrome134+可能有多个书签栏。
- [Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)：local持久保存，session用于worker之间的会话数据。
- [Service worker生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)：worker可能在空闲后终止，不能只依赖全局变量。
- [Alarms API](https://developer.chrome.com/docs/extensions/reference/api/alarms)：定时补偿和重试。
- [Playwright扩展测试](https://playwright.dev/docs/chrome-extensions)：使用持久profile和Chrome for Testing/Chromium运行真实Manifest V3扩展测试。
