# 简要设计

日期：2026-10-08。目标：macOS Chrome的Manifest V3本地扩展，将当前打开的原生Tab Group单向持续同步到书签。此文件在实现前创建并提交，下面的补充记录最终实现决策。

v1.4.0的日期命名和映射恢复补充见[同步日期与重复目录保护](sync-date-design-2026-10-22.md)，复现证据见[重复目录审查](duplicate-audit-2026-10-22.md)。日期仅用于展示；未知旧目录需明确确认，不作为名称自动关联的依据。

2026-10-13的v1.3.0设计和审查补充见[用户操作与恢复设计](recovery-design-2026-10-13.md)、[稳定性设计](stability-design-2026-10-13.md)、[弹窗设计](ui-design-2026-10-13.md)和[最终行为审查](user-behavior-audit-2026-10-13.md)。管理功能全部保留在工具栏弹窗内；状态读取可恢复本机关联但不写普通书签，云同步独立保存本机内容基线。用户确认从书签恢复时，若上次写入未完成，先恢复事务开始前的完整内容，再创建group，不读取半成品。读取、书签修复或持久化失败时保留事务供重试。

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
- 专用folder中的直接bookmark以group为准，手动改动会被覆盖。子folder不递归删除。folder移动后继续按ID识别；folder删除后移入「已删除」列表，暂停对应group同步，不自动重建。
- 开启自动同步时使用alarms按设置的扫描周期补偿事件遗漏、同步失败或worker中止，默认60秒，不维持常驻worker。每次启动重新检查开关和alarm。
- popup显示同步状态、错误、恢复冲突，提供立即同步和明确的恢复选择。

## 权限和交付

- 仅使用`tabGroups`、`tabs`、`bookmarks`、`storage`、`alarms`。不使用host permissions、content scripts、远端服务或`storage.sync`。
- 扩展自身只在本地处理数据。Chrome自身的书签同步设置仍由Chrome控制。
- 无构建步骤，Load unpacked选择`extension/`。README说明安装、行为、权限及限制。
- Node内置test runner模拟Chrome API，验证成员增删、导航、同名组、重复URL、关闭快照、恢复、worker重启、事件及失败重试。尽可能用隔离的真实浏览器profile做端到端验证，不操作日常profile。

## v1.1自动同步设置与检测列表

- 新增本地设置：自动同步默认关闭，补偿扫描周期默认60秒，使用直接数值输入框修改。Chrome常规alarms最短周期为30秒，因此输入要求30秒以上的整数。
- 自动同步关闭时，安装、worker启动、浏览器事件、alarm及popup读状态均不会主动修改普通tab书签。云关联开启时可发布专用身份和颜色标记。仍记录浏览器变化信息以保护关闭快照；用户点击「立即同步」可完成一次同步及同一次操作需要的删除稳定等待。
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

## v1.2已删除folder与确认清除

- 通过bookmark ID核对实际folder是否存在。打开面板、同步和书签删除事件都会检查；自动同步关闭时也检查，仅修改扩展本地记录，不写bookmarks。临时读取失败不能当成folder已删除。
- 确认folder已删除后，记录持久标记为deleted，从恢复folder选项、正常快照计数和恢复候选中移除，单独显示名称、原folder ID、条数及检测删除时间。删除根目录会使其下所有已关联folder分别进入列表。
- 不自动重建已删除folder，未完成的同步事务也不能回滚生成新folder。仍打开的对应group暂停同步。手动恢复书签且原ID重新存在时，可重新纳入正常列表。
- 「清除记录」与「全部清除」都先显示确认内容，可取消。确认仅清除本次列明的已删除folder缓存和关联，不删除其他书签或关闭tabs；后端再次核验，已恢复的folder不能被清除。
- 用户已明确选择：清除记录后继续暂停对应group，直到用户明确恢复同步。旧folder记录完整移除；暂停控制单独保存在本地，保留当前group的识别信息，不保留已删除folder ID或bookmark ID。worker休眠、扩展重新加载和浏览器重启后仍恢复能唯一识别的暂停关联；不唯一时暂停写入并让用户选择对应group。
- 「暂停同步的tab groups」提供「恢复同步」入口。先选择要关联的现有folder或明确创建新folder，再恢复写入。已删除folder不出现在候选中。关闭的暂停group重新打开时，按既有身份恢复规则识别。仍有未确认暂停身份且新的group全部线索改变时，暂停未能唯一识别的新group并要求选择，避免静默重建；原生group ID被复用时不覆盖原暂停身份。

验证重点：已关闭和仍打开的folder删除、父目录删除、自动同步关闭、事务中途删除、临时读取失败、移动folder不误判、逐个/全部确认与取消、重启后暂停、明确恢复同步，以及已删除目录不会自动再生。

## v1.2可选云关联

- 新增「云同步关联」开关，默认关闭并独立于自动同步。通过Chrome自身的书签同步传输关联，不使用扩展服务器，也不依赖不同设备上Load unpacked扩展ID相同。
- 开启后，每个受管理folder包含一条「标签组同步关联信息（请保留）」书签，其about:blank片段仅保存版本、固定UUID和颜色。恢复tabs和普通书签同步始终跳过该标记；重复URL仍逐条保存。开关关闭后保留已有标记，但停止发布和导入关联。
- 另一设备也需要安装扩展并主动开启此开关，在Chrome开启书签同步。扫描书签树中严格合法的标记，按UUID重新关联本机folder ID和bookmark ID，颜色随标记恢复。不跨设备复制group ID和tab ID。
- 同UUID出现在多个folder或一个folder含多个不同UUID时，列出云关联冲突，不导入冲突folder并暂停普通书签同步，用户在书签中清理重复标记或folder后重新检查。不能仅按名称选择其中一个。已删除并清除的本地记录不会因为迟到的云标记自动重新纳入；暂停偏好仍由本机明确恢复。
- 云关联开启后优先在Chrome标识为syncing的可写书签栏新建根目录。已有目录不自动迁移或复制，面板显示实际folder的syncing状态；本地书签需要由用户在Chrome迁入账号书签。扩展不能替用户开启Chrome账号同步，也不能验证Google服务器实际接收状态。
- 云关联开启时，自动扫描仅在本机group内容或名称发生变化时更新普通书签，避免另一设备更新folder后被本机未变化的group周期性覆盖；「立即同步」仍明确以本机group为准。不同设备同时修改同一group时没有事务锁，最后书签写入可能覆盖前一次，因此自动同步建议仅在正在使用该group的设备开启。
- 自动同步设置、暂停控制和已删除缓存留在本地。关闭云关联不能停止Chrome本身已有的书签同步，也不会删除其他设备需要的标记。

验证重点：默认关闭、开关持久化、标记不进入tabs或普通同步、不同本机ID导入、同名不同UUID、颜色/重复URL、冲突暂停、云删除不复活、本机无变化不覆盖远端书签，以及实际Chrome接受标记URL。真实账号之间的Google云端传输需要用户两台已登录设备验收，不能用模拟传输代替实测结论。

## 参考

- [Tab Groups API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)：group ID会话内唯一；group跨窗口移动可能出现removed/created事件。
- [Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)：tab ID会话内唯一；`tabs`权限提供URL和title。
- [Bookmarks API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks)：bookmark ID在同一profile内跨重启保持；Chrome134+可能有多个书签栏。
- [Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)：local持久保存，session用于worker之间的会话数据。
- [Service worker生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)：worker可能在空闲后终止，不能只依赖全局变量。
- [Alarms API](https://developer.chrome.com/docs/extensions/reference/api/alarms)：定时补偿和重试。
- [Playwright扩展测试](https://playwright.dev/docs/chrome-extensions)：使用持久profile和Chrome for Testing/Chromium运行真实Manifest V3扩展测试。
