# Tab Group Bookmarks Sync

macOS Chrome的Manifest V3扩展。将当前打开的原生Tab Group单向持续同步到书签。无构建步骤、无运行时依赖。

## 安装

1. 使用Chrome120或更新版本，打开`chrome://extensions`。
2. 打开右上角「开发者模式」，点击「Load unpacked」（加载已解压的扩展程序）。
3. 选择本项目的`extension`目录，不是项目根目录。
4. 将扩展固定到工具栏，点击图标查看「当前标签组」。自动同步默认关闭，点击底部「立即同步」保存，或在「设置」中开启「自动同步」。

默认在本地书签栏创建`Tab Group Sync`目录，每个group在其下面拥有独立的folder。已有同名普通书签目录不会被接管。更新代码后在`chrome://extensions`点击扩展的重新加载按钮。

每个已关联group持续更新同一个folder。所谓「快照」是group关闭或ungroup后保留该folder的最后成功内容，不复制folder，不保存历史版本。重新加载扩展、Chrome恢复已关闭的group或手动重新分组时，能唯一识别就复用原folder。

## 弹窗管理与设置

所有管理都在扩展弹窗的四个页签中完成。底部固定提供「立即同步」和「打开书签目录」。

| 页签 | 用途 |
|---|---|
| 当前标签组 | 查看所有普通窗口中的组、颜色、tab数量、关联状态和对应目录，可切换到组或打开书签 |
| 已保存 | 按名称或网址搜索目录，打开书签，或确认后恢复标签组；已打开或待确认关联的目录不能重复恢复 |
| 需要处理 | 确认原目录关联，处理暂停记录、已删除目录、账号书签暂不可用及云关联冲突 |
| 设置 | 修改自动同步、补充扫描周期及云同步关联开关 |

「设置」中的「自动同步」默认关闭，升级旧版本后没有保存过开关设置时也默认关闭。关闭时，安装、打开弹窗、标签变化及后台alarm都不会自动改动普通tab书签；仍可点击「立即同步」。云关联开关独立控制专用关联标记。开启后，标签变化通常约0.8秒触发同步，并按扫描周期补偿事件遗漏。扫描周期输入框默认60秒，允许30秒以上的整数，修改后离开输入框或按Enter自动保存。开关和周期保存在本地，Chrome重启和扩展重新加载后继续使用。

「当前标签组」显示当前检测到的数量、名称、tab数量、颜色和窗口序号，范围为所有普通Chrome窗口，包含折叠的groups，不包含无痕窗口和已关闭的groups。同名group分别显示，关联以持久记录为准。检测列表与同步关联记录数量独立。弹窗打开期间每1.5秒读取最新状态，唯一匹配时可只读重建关联，不触发普通书签同步；检测失败会明确显示错误。页签、搜索和正在选择的关联在只读刷新期间保留。

## 从书签恢复tab group

进入「已保存」，在目录卡片点击「恢复标签组」，或使用上方选择器选择目录并点击「恢复」。确认提示后，扩展读取该folder当前全部直接bookmarks的URL和顺序，逐条打开tabs并创建原生group，保留重复URL。取消确认不会打开tabs。关闭期间对这些bookmarks所做的修改会在恢复时读入。子folder不展开，其原结构保留在书签中。

恢复出的group继续关联原folder，使用原UUID和bookmark ID，不新建书签folder。自动同步关闭时，恢复只创建tabs/group和关联；开启后，group的后续增删、导航和改名继续同步到原folder。已打开的关联不能重复恢复。若目录显示「待确认关联」，先到「需要处理」明确原关联，不能通过恢复再次打开。

如果上次书签写入被中断，确认框会提示先修复完整内容，再恢复标签组。读取或修复失败时保留事务以供重试，不将半写入内容当成完整快照。

原group颜色保存到扩展本地记录中，恢复时还原。开启「云同步关联」时，颜色也保存在专用书签标记中，另一台设备导入后可还原。升级后，对仍打开的groups先执行一次「立即同步」，记录颜色后再关闭或解除。旧版本已关闭且未保存颜色的folder无法从普通书签中找回原色，面板会提示，并使用灰色。持续同步方向为tab group到bookmarks；书签侧的内容在恢复操作时读入。

## 行为

| 操作 | 书签结果 |
|---|---|
| 创建group、新增tab | 创建folder或新增bookmark |
| group内tab的URL或title变化 | 更新对应bookmark；采用已提交的URL |
| tab移出group、转移到另一group或关闭 | 原group仍存在时删除对应bookmark |
| group改名 | folder同步改名 |
| tab重新排序 | bookmark顺序同步 |
| 颜色或折叠变化 | 颜色保存用于恢复；云关联开启时更新关联标记，折叠忽略 |
| 整组关闭、ungroup、删除Chrome group、最后一个tab关闭、窗口关闭 | 保留最后一次成功同步的folder和内容 |
| 同URL的多个tab | 每个tab保留一条bookmark |
| 多个同名group | 各自使用独立folder，以UUID和folder ID映射 |
| service worker休眠后唤醒 | 从本次浏览器会话映射继续同步 |
| Chrome重启或扩展重新加载 | 按URL及重复次数恢复能唯一识别的关联 |
| 从Chrome恢复已关闭的group或解除后重新分组 | 唯一匹配原folder时继续更新原folder，不新增快照目录 |

开启自动同步后通常在变化后约0.8秒开始同步。删除成员先额外等待约1.4秒，确认group仍然存在。补偿扫描按用户设置的周期执行，默认60秒；Chrome可能延迟alarm，电脑休眠期间不保证时间间隔。popup提供「立即同步」，待删除成员仍须经过稳定等待，该次手动操作的后续处理无需开启自动同步。

该扩展管理专用group folder中的直接bookmark。手动修改、删除、添加直接bookmark会被下一次同步覆盖；其中的子folder不会递归删除。手动移动group folder后按ID继续同步。删除folder后，该记录移入「需要处理」中的已删除目录列表，暂停对应group，不重建folder；删除根目录时，其下所有受管理folder分别进入列表。保留的关闭快照不再持续修改。

## 已删除记录与暂停同步

「需要处理」会核对书签folder实际是否存在，自动同步关闭时也能检测。临时读取失败会报错，不会把读取失败当成删除。已删除folder从正常恢复选项中移除，显示原名称、书签条数和检测时间。内部目录编号不作为主要界面信息，正常目录可在「已保存」卡片的「保存详情」中查看。

Chrome退出登录后，账号书签根可能暂时不在本机。对已知账号书签，弹窗显示「账号书签暂不可用」，不把它断言为用户删除。请重新登录Chrome并等待书签返回。若原目录以新的本机ID返回，开启云同步关联后，合法标记能够确认原身份时会提供「找回原目录」；选择并确认后重新连接原关联，不额外创建目录。多个相同身份的候选仍需先处理云冲突，不能自动挑选。

「清除记录」逐个清除，「全部清除」清除本次列出的记录，两者均需确认并可取消。确认只清除扩展缓存和旧folder关联，不修改其他bookmarks或关闭tabs。账号书签暂不可用时，清除会丢弃原关联缓存，建议先等待账号书签返回。仍打开的对应group继续暂停，重新加载扩展和Chrome重启也不会自动重建该folder。用于识别暂停group的本地记录单独保留，不包含已删除folder ID和bookmark ID。

需要重新保存时，在「需要处理」的「同步已暂停」选择对应打开的组，点击「选择目录并恢复同步」，再明确选择现有folder或新建folder并确认。只有确认后才恢复书签写入。重启后无法唯一识别暂停group时，先明确选择对应的打开group。关闭的暂停group改名且全部URL变化后可能无法辨认，未能唯一识别的新group也会先暂停，避免重建原folder。

如果确认被保守暂停的组是独立新组，可在「当前标签组」点击「这是新组，单独保存」并确认。扩展为新组保存独立目录，保留旧暂停记录及其保护，不用新组操作解除旧组暂停。如果这是原group重新打开，应到「需要处理」恢复原关联。若要清理普通tab书签而继续同步，只删除folder内的书签；删除整个folder表示暂停该关联。

## 云同步关联

「设置」中的「云同步关联」默认关闭。开启后，每个受管理folder添加一条「标签组同步关联信息（请保留）」书签，使用about:blank地址的片段保存固定UUID和颜色。这条标记随Chrome书签同步，不会在恢复时打开成tab，也不会计入普通tab书签。扩展不发送网络请求。

另一台设备也安装本扩展并开启此开关，Chrome两端使用同一Google账号且开启书签同步。标记到达后，扩展按UUID导入对应folder和颜色，使用该设备的本机folder/bookmark ID建立关联。无需两端Load unpacked扩展ID相同。当前打开的原生group仍按完整URL及重复次数匹配，无法唯一识别时需明确选择；从扩展直接恢复folder时关联确定。

面板显示Chrome报告的账号书签状态。若提示folder仍是本地书签，请在Chrome开启书签同步，将对应folder移动到账号书签。扩展不会自动复制或迁移现有目录；开启云关联后新建目录优先放在账号书签栏。Chrome120至133未提供syncing状态时，面板提示无法确认。开关开启不等于Google服务器已完成上传，扩展不能验证服务端进度。

同UUID出现在多个folder、标记损坏或身份冲突时，同步暂停，「需要处理」列出相关目录并提供「打开书签检查」。请在Chrome书签管理器清理重复folder或错误标记后重试；不要按同名自动合并。用户已经删除并清除的身份不会因迟到的云副本重新出现，已删除缓存和暂停控制仍是本地数据。

云关联开启时，自动扫描只在本机group的内容或名称变化后写入普通书签，避免本机未变化的group周期性覆盖另一设备的修改。旧版本没有独立本机基线的记录在首次自动扫描时只建立基线，保留现存书签；需要立即完整保存当前group时，点击「立即同步」。重启后的未变化group也保留远端标题和颜色；本机后续变化继续更新原目录。「立即同步」仍以本机当前group为准。持续同步方向仍是tab group到bookmarks，书签侧修改不会直接改动已打开tabs。两台设备同时改变同一group可能互相覆盖，建议只在正在使用该group的设备开启自动同步。设置、扫描周期和暂停控制不在设备间同步。

关闭云关联会停止标记发布和导入，保留已有标记，不控制Chrome本身的书签同步。保留标记可供另一设备继续使用。真实Google账号之间的云端传输尚未实测，当前自动化验证了接收到书签后的导入、颜色、重复URL和恢复关联。

## Chrome解除与删除group

「グループを解除」取消分组，成员tabs继续打开；「グループを削除」删除已保存的group，并关闭当前打开的成员tabs。Chrome原生group同步开启时，两者都会移除同一账号其他设备上的该group。「グループを閉じる」则关闭当前group，Chrome仍保留它用于重新打开。[Chrome帮助](https://support.google.com/chrome/answer/2391819?co=GENIE.Platform%3DDesktop&hl=ja)、[Chromium删除实现](https://chromium.googlesource.com/chromium/src/%2B/815c5cff075fb58c5ec93d967479af57312a5894/chrome/browser/ui/tabs/saved_tab_groups/saved_tab_group_utils.cc)

本扩展对解除、删除和整组关闭均保留原folder的最后成功快照，不新增历史folder。它不会因为Chrome group被删除而删除普通书签folder；普通书签folder本身被删除后，才进入「需要处理」中的已删除目录列表。账号书签根暂时不可用时会单独提示等待账号书签返回。

## 重启恢复和限制

Chrome的group ID、tab ID只在浏览器会话内唯一，API没有稳定的跨重启group标识。扩展在`storage.local`保存UUID、folder ID及最后快照，在`storage.session`保存本次会话关联。重启后根据带重复次数的URL列表进行唯一匹配，匹配不依赖名称。自动恢复只针对Chrome实际重新打开的groups，扩展不负责自动打开关闭的group。

所有未关联的旧folder都参与恢复，包括明确关闭或ungroup后留下的folder。多个group内容完全相同，或恢复时内容变化导致无法唯一识别时，扩展会暂停这些组的同步，图标显示待恢复数量。重新加载后如果旧的打开group尚未找回关联，即使组名和全部URL都改变，也先提示选择，避免静默新建第二份。点击图标，在「需要处理」的「选择原书签目录」中明确选择原folder，再确认关联与同步；只有独立的新group才选择创建新folder。面板不会默认选中新建。选择旧folder后，它的直接bookmark会更新成该group的当前内容。相同组名不会成为自动关联的依据。

升级前已产生的多个folder不会自动合并或删除，因为它们也可能对应两个真实group。多个旧folder都匹配时，选择其中一个继续关联，不会自动创建第三份。重新加载现有扩展会保留映射；卸载、清除扩展数据或从另一目录安装属于新安装，旧folder仍保留，云关联关闭时，关联不会跨安装自动继承；保留云标记并开启云关联可以重新导入。

关闭快照是最后一次成功同步的内容，连续操作尚未完成同步时，最近变化可能未写入。关闭整个group只保留当时的最后快照，不是永久历史备份。Chrome本身没有区分「整组关闭」和「逐个关闭直到没有tab」的事件原因，因此最后一个tab关闭也保留最近快照。group跨窗口移动会通过仍存在的tab ID恢复folder关联。

强制结束Chrome进程时，Chrome尚未保存到磁盘的最近书签变化可能回退；扩展不能强制Chrome把书签写入磁盘，也不能保证崩溃瞬间的最后变化全部保留。普通重启、关闭group和误删Undo的验证范围见审查报告。

没有已提交URL的加载中tab会暂缓该group同步。Chrome无法保存的特殊URL会显示同步错误，待后续页面变化或重试。无痕窗口不处理。卸载扩展会移除扩展存储，但保留普通bookmarks；重新安装后，云关联关闭时会创建新的映射和目录；先开启云关联可导入仍存在的合法标记。

## 权限和数据

| 权限 | 用途 |
|---|---|
| `tabGroups` | 读取原生group、名称和颜色、监听变化、恢复时设置group属性 |
| `tabs` | 读取group成员的URL和title，恢复时创建tabs及group |
| `bookmarks` | 创建、更新、排序和删除专用folder中的bookmarks |
| `storage` | 本地持久映射、事务快照及浏览器会话关联 |
| `alarms` | worker休眠后补偿事件遗漏及失败重试 |

不申请网站权限，不注入页面脚本，不调用远端服务，不使用`storage.sync`。URL和title在本地处理；开启云关联时，UUID和颜色存入普通书签标记，由Chrome自身的书签云同步传输。Chrome书签同步也可能上传普通书签，是否开启由Chrome设置控制。

## 验证和项目文件

执行`npm run check`检查manifest、权限、JavaScript语法和远端调用；执行`npm test`运行无依赖的Chrome API模拟测试。`npm run verify`同时执行两者，并将原始结果及源码SHA256保存到`data/static-tests.json`。真实浏览器测试脚本为`scripts/browser-test.mjs`，使用已有的Playwright和Chrome for Testing/Chromium，通过`PLAYWRIGHT_MODULE`和`CHROMIUM_EXECUTABLE`指定路径，运行`npm run test:browser`。测试使用独立profile和127.0.0.1页面，不操作日常Chrome profile。

[简要设计](docs/design.md)、[验证记录](docs/validation.md)、[项目状态](STATUS.md)。原始测试结果在`data/`，处理和测试脚本在`scripts/`及`tests/`。

参考：[Chrome Tab Groups API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)、[Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)、[Bookmarks API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks)、[Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)、[service worker生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)。
