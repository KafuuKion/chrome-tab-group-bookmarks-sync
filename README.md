# Tab Group Bookmarks Sync

macOS Chrome的Manifest V3扩展。将当前打开的原生Tab Group单向持续同步到书签。无构建步骤、无运行时依赖。

## 安装

1. 使用Chrome120或更新版本，打开`chrome://extensions`。
2. 打开右上角「开发者模式」，点击「Load unpacked」（加载已解压的扩展程序）。
3. 选择本项目的`extension`目录，不是项目根目录。
4. 将扩展固定到工具栏，点击图标查看检测到的标签组。自动同步默认关闭，点击「立即同步」保存，或打开「自动同步」开关。

默认在本地书签栏创建`Tab Group Sync`目录，每个group在其下面拥有独立的folder。已有同名普通书签目录不会被接管。更新代码后在`chrome://extensions`点击扩展的重新加载按钮。

每个已关联group持续更新同一个folder。所谓「快照」是group关闭或ungroup后保留该folder的最后成功内容，不复制folder，不保存历史版本。重新加载扩展、Chrome恢复已关闭的group或手动重新分组时，能唯一识别就复用原folder。

## 面板设置和检测

「自动同步」默认关闭，升级旧版本后没有保存过开关设置时也默认关闭。关闭时，安装、打开面板、标签变化及后台alarm都不会自动修改bookmarks；仍可点击「立即同步」。开启后，标签变化通常约0.8秒触发同步，并按扫描周期补偿事件遗漏。扫描周期输入框默认60秒，允许30秒以上的整数，修改后离开输入框或按Enter自动保存。开关和周期保存在本地，Chrome重启和扩展重新加载后继续使用。

面板显示当前检测到的tab group数量、名称、tab数量和窗口序号，范围为所有普通Chrome窗口，包含折叠的groups，不包含无痕窗口和已关闭的groups。同名group分别显示。列表与同步关联记录数量独立，面板打开期间每1.5秒读取最新状态，不触发书签同步。检测失败会明确显示错误。

## 从书签恢复tab group

在面板的「从书签恢复tab group」中选择本扩展保存的书签folder，点击「恢复为tab group」。扩展读取该folder当前全部直接bookmarks的URL和顺序，逐条打开tabs并创建原生group，保留重复URL。关闭期间对这些bookmarks所做的修改会在恢复时读入。子folder不展开，其原结构保留在书签中。

恢复出的group继续关联原folder，使用原UUID和bookmark ID，不新建书签folder。自动同步关闭时，恢复只创建tabs/group和关联；开启后，group的后续增删、导航和改名继续同步到原folder。已打开的关联不能重复恢复。

原group颜色保存到扩展本地记录中，恢复时还原。升级后，对仍打开的groups先执行一次「立即同步」，记录颜色后再关闭或解除。旧版本已关闭且未保存颜色的folder无法从普通书签中找回原色，面板会提示，并使用灰色。持续同步方向为tab group到bookmarks；书签侧的内容在恢复操作时读入。

## 行为

| 操作 | 书签结果 |
|---|---|
| 创建group、新增tab | 创建folder或新增bookmark |
| group内tab的URL或title变化 | 更新对应bookmark；采用已提交的URL |
| tab移出group、转移到另一group或关闭 | 原group仍存在时删除对应bookmark |
| group改名 | folder同步改名 |
| tab重新排序 | bookmark顺序同步 |
| 颜色或折叠变化 | 颜色只保存到本地记录用于恢复，折叠忽略 |
| 整组关闭、ungroup、最后一个tab关闭、窗口关闭 | 保留最后一次成功同步的folder和内容 |
| 同URL的多个tab | 每个tab保留一条bookmark |
| 多个同名group | 各自使用独立folder，以UUID和folder ID映射 |
| service worker休眠后唤醒 | 从本次浏览器会话映射继续同步 |
| Chrome重启或扩展重新加载 | 按URL及重复次数恢复能唯一识别的关联 |
| 从Chrome恢复已关闭的group或解除后重新分组 | 唯一匹配原folder时继续更新原folder，不新增快照目录 |

开启自动同步后通常在变化后约0.8秒开始同步。删除成员先额外等待约1.4秒，确认group仍然存在。补偿扫描按用户设置的周期执行，默认60秒；Chrome可能延迟alarm，电脑休眠期间不保证时间间隔。popup提供「立即同步」，待删除成员仍须经过稳定等待，该次手动操作的后续处理无需开启自动同步。

该扩展管理专用group folder中的直接bookmark。手动修改、删除、添加直接bookmark会被下一次同步覆盖；其中的子folder不会递归删除。手动移动group folder后按ID继续同步；删除folder后，会为仍打开的group重建。保留的关闭快照不再持续修改。

## 重启恢复和限制

Chrome的group ID、tab ID只在浏览器会话内唯一，API没有稳定的跨重启group标识。扩展在`storage.local`保存UUID、folder ID及最后快照，在`storage.session`保存本次会话关联。重启后根据带重复次数的URL列表进行唯一匹配，匹配不依赖名称。自动恢复只针对Chrome实际重新打开的groups，扩展不负责自动打开关闭的group。

所有未关联的旧folder都参与恢复，包括明确关闭或ungroup后留下的folder。多个group内容完全相同，或恢复时内容变化导致无法唯一识别时，扩展会暂停这些组的同步，图标显示待恢复数量。重新加载后如果旧的打开group尚未找回关联，即使组名和全部URL都改变，也先提示选择，避免静默新建第二份。点击图标，在「恢复关联」中明确选择原folder，只有独立的新group才选择创建新folder。面板不会默认选中新建。选择旧folder后，它的直接bookmark会更新成该group的当前内容。相同组名不会成为自动关联的依据。

升级前已产生的多个folder不会自动合并或删除，因为它们也可能对应两个真实group。多个旧folder都匹配时，选择其中一个继续关联，不会自动创建第三份。重新加载现有扩展会保留映射；卸载、清除扩展数据或从另一目录安装属于新安装，旧folder仍保留，关联不会跨安装自动继承。

关闭快照是最后一次成功同步的内容，连续操作尚未完成同步时，最近变化可能未写入。关闭整个group只保留当时的最后快照，不是永久历史备份。Chrome本身没有区分「整组关闭」和「逐个关闭直到没有tab」的事件原因，因此最后一个tab关闭也保留最近快照。group跨窗口移动会通过仍存在的tab ID恢复folder关联。

没有已提交URL的加载中tab会暂缓该group同步。Chrome无法保存的特殊URL会显示同步错误，待后续页面变化或重试。无痕窗口不处理。卸载扩展会移除扩展存储，但保留普通bookmarks；重新安装会创建新的映射和目录。

## 权限和数据

| 权限 | 用途 |
|---|---|
| `tabGroups` | 读取原生group、名称和颜色、监听变化、恢复时设置group属性 |
| `tabs` | 读取group成员的URL和title，恢复时创建tabs及group |
| `bookmarks` | 创建、更新、排序和删除专用folder中的bookmarks |
| `storage` | 本地持久映射、事务快照及浏览器会话关联 |
| `alarms` | worker休眠后补偿事件遗漏及失败重试 |

不申请网站权限，不注入页面脚本，不调用远端服务，不使用`storage.sync`。URL、title和映射只在本地处理。Chrome自身的书签云同步由Chrome设置控制，扩展无法保证Chrome不上传普通书签。

## 验证和项目文件

执行`npm run check`检查manifest、权限、JavaScript语法和远端调用；执行`npm test`运行无依赖的Chrome API模拟测试。`npm run verify`同时执行两者，并将原始结果及源码SHA256保存到`data/static-tests.json`。真实浏览器测试脚本为`scripts/browser-test.mjs`，使用已有的Playwright和Chrome for Testing/Chromium，通过`PLAYWRIGHT_MODULE`和`CHROMIUM_EXECUTABLE`指定路径，运行`npm run test:browser`。测试使用独立profile和127.0.0.1页面，不操作日常Chrome profile。

[简要设计](docs/design.md)、[验证记录](docs/validation.md)、[项目状态](STATUS.md)。原始测试结果在`data/`，处理和测试脚本在`scripts/`及`tests/`。

参考：[Chrome Tab Groups API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)、[Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)、[Bookmarks API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks)、[Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)、[service worker生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)。
