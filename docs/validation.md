# 验证记录

## v1.4.0：2026-10-23

`npm run verify`通过169/169项模拟测试及静态检查，`npm run test:browser`最终通过38组真实Chrome检查。运行环境仍为macOS、Node24.19.0、Chrome for Testing152.0.7977.8。`node scripts/verify-source.mjs`确认所有扩展文件SHA256与两份验证记录一致，runtimeErrors为空。真实运行UTC时间为2026-10-22T16:18:09.510Z至16:19:36.895Z，对应本地2026-10-23。

新增模拟覆盖本地跨日、时区、日期后缀严格解析、未命名组、原生名称本身含相同日期文字、失败与关闭时日期回滚、日期改名期间关闭、云端内容不一致时不刷新日期，以及旧本机快照部分匹配、映射丢失、空旧根、云树迟到、失踪关闭快照与其他正常组共存、显式新建意图中断续建。与v1.3.0相比新增50项测试，保留旧功能断言。

真实Chrome保留原35组检查，新增实际目录日期与原生名称分离、新导入目录与未确认打开组之间的恢复保护，以及仅清除扩展映射后明确选择原目录。最后一项先关闭自动同步和云关联，在同一真实profile仅清除STATE_KEY/SESSION_KEY并重新加载，保留bookmarks和native groups；确认前立即同步不改写书签、不新增目录，弹窗选择原目录后根目录、UUID、folder与bookmark IDs保持。原始操作范围和结果在data/browser-test.json的mappingReset，明确标注realGoogleLoginTested=false。

正常进程重启实际恢复了原生group，关闭后新group/tab ID重建、worker唤醒、扩展reload、云标记返回、误删列表、真实书签管理器Delete与Meta+z、事务半写入修复继续通过。本轮SIGKILL后Chrome实际重开了原生group，UUID、folder/bookmark ID和URL保留，但尚未落盘的标题与颜色回退到退出前磁盘值；crashPersistence保留API、磁盘和退出后逐项对比。扩展无法强制Chrome书签落盘。

已实际查看data/popup-settings-off.png中的版本1.4.0、data/popup-restore.png、popup-current.png及popup-saved.png中的日期目录显示；全部四页签460×580布局、底部操作、无横向溢出及深色检查通过。界面仍全部在弹窗内。

两次调试失败保留在data/browser-runs/：首次旧脚本没有先确认重载后的两个同内容打开组，恢复按钮按新保护保持禁用；第二次脚本在第一个目录确认后，仍试图操作已通过唯一匹配恢复并消失的第二个选择控件。最终脚本明确断言禁用，再通过弹窗确认实际原关联，并核对自动恢复候选的原UUID；没有放宽产品保护。

最新证据为data/static-tests.json、data/browser-test.json、data/source-verification.json及同次browser-runs记录。v1.3.0的119/35原始JSON和截图已归档data/audit-2026-10-22/previous-v1.3.0，下面历史段落中的通用data路径指当时的记录。

当前用户加载版本不确定，本轮复现不能断言为其现场根因。真实Google退出、重新登录、两设备云传输、休眠及超大实际groups仍未执行。元数据、标记和旧树全部不可见时无法证明旧关联存在；无标记且元数据丢失时，原名称恰好采用日期后缀格式存在歧义。行为和限制见README及sync-date-design-2026-10-22.md。

## v1.3.0：2026-10-13

运行环境：macOS、Node24.19.0、Chrome for Testing152.0.7977.8。使用独立profile和127.0.0.1测试页面，不主动操作日常Chrome账号或书签。

`npm run verify`通过119/119项模拟测试及静态检查；`npm run test:browser`通过35组真实Chrome检查。`node scripts/verify-source.mjs`确认所有扩展文件SHA256与静态和实际浏览器记录一致。弹窗未捕获异常列表为空。结果在data/static-tests.json、data/browser-test.json及data/source-verification.json。

本轮覆盖正常进程重启与实际原生会话恢复、自动关闭状态的只读关联及拒绝重复恢复、worker停止后事件唤醒、反复扩展重载、原group关闭后新ID重开、解除后重新分组、云标记新本机ID返回的确认与取消、真实书签管理器Delete与Meta+z恢复原根和子目录ID、即时SIGKILL及从保留快照手动恢复、持久事务与实际半写入书签经冷启动后先修复再恢复。最后的半写入前提由测试注入，后续修复和group创建使用真实Chrome API。

四页签、搜索保持、恢复确认和取消、关联确认、已删除记录清除确认和取消、固定底部、460×580尺寸、无横向溢出、浅色与深色界面均已检查。截图为data/popup-current.png、popup-saved.png、popup-attention.png、popup-settings.png及popup-current-dark.png，已查看实际截图。

真实Chrome发现了模拟环境遗漏的字段顺序差异，现已按内容逐字段比较，冷启动保持远端标题和颜色。失败运行全部保留在data/browser-runs/，包括恢复页URL尚未提交、重设计后旧选择器命中隐藏卡片、首次远端编辑前基线未稳定、字段顺序误判、API删除无法通过原生Undo撤回，以及不应假设SIGKILL后Chrome必定恢复会话或保留尚未落盘值。最终通过结果不使用这些失败记录替代。

## 强制退出与登录边界

最终SIGKILL运行中，原UUID、folder/bookmark ID和普通URL保留，Chrome未自动重开groups，从弹窗显式恢复成功。最新标题和颜色没有保留：退出前API内容与磁盘内容不同，退出后内容逐项等于退出前磁盘值。原始内存、磁盘节点及重启结果在data/browser-test.json的crashPersistence。Chrome崩溃瞬间尚未保存的变化无法保证，扩展没有强制书签落盘的API。

真实Google退出、重新登录和两设备云端传输未执行。账号永久目录消失由模拟测试覆盖；新ID目录返回通过实际书签创建模拟到达，再在真实Chrome中确认接收与恢复。不能把这称为真实Google登录验收。

100组各3tabs无变化扫描的模拟计数从201次本地状态写入变为1次，bookmarks.getChildren从400次变为100次，无书签写入。前后原始数据在data/audit-2026-10-13，脚本scripts/scan-cost.mjs。模拟计时不代表真实Chrome耗时。

电脑休眠和大规模真实Chrome没有单独测试。native group缺少稳定跨重启身份，完全相同内容或线索不足时仍须用户确认；两个设备同时修改仍可能互相覆盖。详细行为和限制见docs/user-behavior-audit-2026-10-13.md。

## v1.2.0历史记录

以下保留原记录。原静态、浏览器和源码核对JSON已归档到data/audit-2026-10-13/previous-release-static.json、previous-release-browser.json及previous-release-source-verification.json。原文data下的通用路径是当时路径，现在指向v1.3.0结果。

日期：2026-10-08。运行环境：macOS、Node24.19.0、Chrome for Testing152.0.7977.8。真实浏览器测试使用隔离profile，页面由127.0.0.1的本地HTTP服务器提供。

### 静态与模拟测试

`npm run verify`通过。原始stdout、退出码和扩展文件SHA256在`data/static-tests.json`。

- Manifest V3、模块worker、最小权限集合、禁用无痕、不申请host permissions、不注入content scripts。
- JavaScript语法、无fetch/XMLHttpRequest/WebSocket/eval、无storage.sync、无innerHTML。
- 69项Chrome API模拟测试全部通过，覆盖成员新增、URL/title更新、删除稳定等待、组名更新、重复URL、同名组、多窗口、关闭/ungroup/最后tab关闭/窗口关闭保留。
- 覆盖同步过程中整组消失回滚、创建意图恢复、写入失败重试、存储读取失败重试、并发请求串行、worker重启、浏览器重启、同内容恢复冲突、跨窗口移动、无痕排除、加载中URL缺失、手动直接书签修改；删除folder改为暂停，不重建。
- 新增自动同步默认关闭、旧alarm清理、关闭状态不写书签、手动同步完成删除等待、开关及周期保存、无效数值拒绝、检测错误不当成零组、从当前bookmarks恢复颜色/重复URL/原关联、旧颜色缺失默认灰色、恢复失败只关闭本次创建的tabs。
- v1.1.1验证重复同步/重新加载保留唯一record和folder；同一会话多次关闭恢复；跨会话恢复明确关闭group；解除后独立扫描再分组且URL/名称变化；旧版不可恢复快照兼容；重新加载时全部URL和名称变化先选择旧folder；恢复已有组后为无关新组创建独立folder；两个相同旧快照不会自动产生第三份。

### 真实浏览器

`scripts/browser-test.mjs`在隔离的Chrome for Testing中运行扩展，不使用API mock。测试通过书签API读取实际结果，并检查popup状态和按钮。启动浏览器及127.0.0.1服务器需在允许这些操作的执行环境中运行。

复现本机运行：

```bash
PLAYWRIGHT_MODULE=/Users/kion_ct/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright CHROMIUM_EXECUTABLE='/Users/kion_ct/Library/Caches/ms-playwright/chromium-1237/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' npm run test:browser
```

自动化验证：原生groups读取；同名组独立目录；同URL多条；tabs事件自动新增；URL和单独title变化保留原bookmark ID；group改名；颜色/折叠忽略；移出tab和关闭tab后删除；最后tab关闭、整组关闭及ungroup保留；真实浏览器进程重启；原生会话恢复后重建folder映射；完全相同内容的两个group暂停自动恢复；popup选择旧folder后恢复；停止真实worker后由事件唤醒并继续使用session映射；popup立即同步。

v1.2.0的29组真实浏览器检查全部通过，runtimeErrors为空。保留此前v1.1.1的21组检查。保留v1.1的17组检查：默认关闭与60秒输入框；两个实际Chrome窗口里的3个groups及其名称和折叠组；打开面板与列表刷新不写bookmarks；关闭时手动新增和删除；45秒输入值保存及alarm重建；暂停后导航不写bookmarks但名称列表更新；实际30秒周期alarm到时扫描；paused状态下从所选folder读取离线修改并恢复重复URL、顺序和紫色；复用原folder和原bookmark ID；恢复后启用自动同步继续更新；浏览器重启后开关与30秒周期保持。

新增4组检查：重复同步及两次真实`chrome.runtime.reload()`后原UUID、folder和重复bookmark ID保持；明确关闭后用新的原生group/tab ID重建两次，folder数量不增加；解除后经过独立扫描，再对原tabs分组和改名，继续更新原folder；暂停时改变名称及全部URL后真实reload，先提示选择原folder，确认后继续更新原folder。最后一组同时检查面板未默认选择新建、确认按钮在未选择时禁用。普通同步和重新加载不会额外保留历史folder。

这些检查通过真实tabs/tabGroups/bookmarks API创建和移除group，覆盖Chrome恢复后返回新的group/tab ID的关联路径；没有操作用户日常Chrome的已保存标签组菜单，实际两个folder的产生原因尚未确认。现有相同旧快照的选择与防止创建第三份由模拟测试覆盖，未删除或合并日常书签。

Chrome自动恢复原生group并改变group ID后，仍关联到原folder，bookmark ID保持。原始ID、alarm的scheduledTime与实际同步时间均记录在`data/browser-test.json`。第一次新增测试发现Chrome原生定时器调用的receiver问题，已修正，失败和重试记录保存在`data/browser-runs/`。

新增reload检查初次失败的测试环境原因已确认：隔离profile没有开启开发者模式，reload后Chrome将扩展禁用，`disableReasons.unsupportedDeveloperExtension`为true。测试脚本已在隔离profile开启开发者模式，匹配README的Load unpacked安装步骤；reload关闭旧扩展页面后重新打开面板，再读取关联。原始禁用诊断在`data/browser-runs/reload-developer-mode-disabled.json`，调整后的诊断在`data/reload-diagnostic.json`，处理脚本为`scripts/reload-diagnostic.mjs`。v1.1.1的21组检查完整重跑通过；本次v1.2.0在同一交付源码上完成29组检查。

浏览器原始结果、前后groups/storage/bookmark tree、运行时间、版本、profile路径及源码SHA256在`data/browser-test.json`。扩展各文件SHA256与`data/static-tests.json`及交付代码逐一一致。执行`node scripts/verify-source.mjs`可复核，结果在`data/source-verification.json`。每次新的运行还保存到`data/browser-runs/`。`data/popup.png`、`data/popup-recovery.png`、`data/popup-settings-off.png`和`data/popup-restore.png`分别记录正常状态、恢复冲突、默认关闭与跨窗口检测、从书签恢复的界面。`data/popup-single-folder.png`记录重新加载后全部线索变化时要求选择原folder的界面。测试profile保留在`data/browser-profile/`，不纳入Git。

### v1.2已删除列表与云关联

新增22项模拟测试：folder删除、父目录删除、移动不误判、临时读取失败不当成删除、写入中途folder消失、逐个和全部清除、已恢复folder拒绝清除、清除后不保留folder/bookmark ID、worker及浏览器重启后暂停、身份不唯一时选择group、明确恢复已有folder或新folder、全部线索变化后保守暂停、原生group ID复用不覆盖暂停身份；另验证云关联开关、标记发布和颜色、不同profile本机ID导入、重复URL恢复、同名不同UUID、重复或无效标记冲突暂停、迟到的云副本不复活已清除身份、普通自动扫描不覆盖远端编辑、手动同步和实际本机变化继续更新、默认关闭及设置持久化，设置写入失败不会使实际云开关偏离已保存状态。

新增8组真实浏览器检查：云开关默认关闭和实际about:blank书签标记；颜色随原生事件更新而普通书签保持；模拟传输后的真实书签导入和恢复固定UUID、橙色及两个重复URL；未变化的本机group不覆盖远端书签编辑，本机tab导航继续更新；删除live folder后正常恢复列表移除、逐个确认和取消；清除后自动同步及真实reload不重建原folder、暂停身份保持；明确选择新folder后才恢复写入；两个已关闭快照的全部清除确认和取消；关闭云开关后标记保留、停止颜色发布、真实reload保持设置。相关检查按连续操作合并为8组，细节和实际ID记录在原始结果中。

本次完整测试首轮因旧测试遗漏cloudSync默认字段而中止；第二轮的批量清除场景尝试在仍有原生同内容恢复冲突时新建两个测试group，被既有恢复保护暂停，未取得测试所假设的record。测试现改为使用两个已经确认关闭的旧快照，匹配批量清除场景。失败原始记录保留在data/browser-runs，不用失败结果作为通过证据。最后一次完整29组检查通过。

界面截图data/popup-cloud.png和data/popup-deleted-confirmation.png分别记录云开关及本地书签提示、已删除记录的可取消确认界面。已查看实际截图，布局、文本和控件可读。Google云端传输未验证：测试profile未登录Google账号，没有改动用户日常Chrome的同步设置或书签。

### 验证范围

用户已确认v1.0在日常Chrome可用。v1.2.0的自动化使用隔离的macOS Chrome for Testing152，尚未替用户重新加载日常Chrome中的扩展。

电脑休眠后恢复、超大规模group和真实Google账号之间的书签传输没有单独验证。云关联测试验证到达本机后的书签标记导入、当前profile的ID重建、颜色及恢复；不能据此声称两台登录设备已完成实际云端同步。Chrome134+的账号书签与本地书签字段来自官方Bookmarks API，本次无登录profile实际显示本地书签，账号书签优先选择由模拟测试覆盖。

group跨窗口移动、瞬间写入故障和事务中途关闭由模拟测试验证。Chrome没有稳定的跨重启group标识，无法辨认的情况须由popup选择。未确认的暂停身份可能使新group也先暂停，须明确选择避免误重建。旧版未记录的颜色无法找回，恢复列表限于本扩展管理或从合法云标记导入的folder，子folder不展开。
