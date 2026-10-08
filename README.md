# Tab Group Bookmarks Sync

macOS Chrome的Manifest V3扩展。将当前打开的原生Tab Group单向持续同步到书签。无构建步骤、无运行时依赖。

## 安装

1. 使用Chrome120或更新版本，打开`chrome://extensions`。
2. 打开右上角「开发者模式」，点击「Load unpacked」（加载已解压的扩展程序）。
3. 选择本项目的`extension`目录，不是项目根目录。
4. 当前打开的普通窗口标签组会自动同步。可将扩展固定到工具栏，点击图标查看状态。

默认在本地书签栏创建`Tab Group Sync`目录，每个group在其下面拥有独立的folder。已有同名普通书签目录不会被接管。更新代码后在`chrome://extensions`点击扩展的重新加载按钮。

## 行为

| 操作 | 书签结果 |
|---|---|
| 创建group、新增tab | 创建folder或新增bookmark |
| group内tab的URL或title变化 | 更新对应bookmark；采用已提交的URL |
| tab移出group、转移到另一group或关闭 | 原group仍存在时删除对应bookmark |
| group改名 | folder同步改名 |
| tab重新排序 | bookmark顺序同步 |
| 颜色或折叠变化 | 忽略 |
| 整组关闭、ungroup、最后一个tab关闭、窗口关闭 | 保留最后一次成功同步的folder和内容 |
| 同URL的多个tab | 每个tab保留一条bookmark |
| 多个同名group | 各自使用独立folder，以UUID和folder ID映射 |
| service worker休眠后唤醒 | 从本次浏览器会话映射继续同步 |
| Chrome重启或扩展重新加载 | 按URL及重复次数恢复能唯一识别的关联 |

通常在变化后约0.8秒开始同步。删除成员先额外等待约1.4秒，确认group仍然存在。事件遗漏或失败会由每分钟的alarm重新检查；电脑休眠期间不保证时间间隔。popup提供「立即同步」，待删除成员仍须经过稳定等待。

该扩展管理专用group folder中的直接bookmark。手动修改、删除、添加直接bookmark会被下一次同步覆盖；其中的子folder不会递归删除。手动移动group folder后按ID继续同步；删除folder后，会为仍打开的group重建。保留的关闭快照不再持续修改。

## 重启恢复和限制

Chrome的group ID、tab ID只在浏览器会话内唯一，API没有稳定的跨重启group标识。扩展在`storage.local`保存UUID、folder ID及最后快照，在`storage.session`保存本次会话关联。重启后根据带重复次数的URL列表进行唯一匹配，匹配不依赖名称。自动恢复只针对Chrome实际重新打开的groups，扩展不负责自动打开关闭的group。

多个group内容完全相同，或恢复时内容变化导致无法唯一识别时，扩展会暂停这些组的同步，图标显示待恢复数量。点击图标，在「恢复关联」中选择对应的旧folder或新建独立folder。选择旧folder后，它的直接bookmark会更新成该group的当前内容。相同组名不会成为自动关联的依据。

关闭快照是最后一次成功同步的内容，连续操作尚未完成同步时，最近变化可能未写入。关闭整个group只保留当时的最后快照，不是永久历史备份。Chrome本身没有区分「整组关闭」和「逐个关闭直到没有tab」的事件原因，因此最后一个tab关闭也保留最近快照。group跨窗口移动会通过仍存在的tab ID恢复folder关联。

没有已提交URL的加载中tab会暂缓该group同步。Chrome无法保存的特殊URL会显示同步错误，待后续页面变化或重试。无痕窗口不处理。卸载扩展会移除扩展存储，但保留普通bookmarks；重新安装会创建新的映射和目录。

## 权限和数据

| 权限 | 用途 |
|---|---|
| `tabGroups` | 读取原生group及名称、监听变化 |
| `tabs` | 读取全部group成员的URL和title |
| `bookmarks` | 创建、更新、排序和删除专用folder中的bookmarks |
| `storage` | 本地持久映射、事务快照及浏览器会话关联 |
| `alarms` | worker休眠后补偿事件遗漏及失败重试 |

不申请网站权限，不注入页面脚本，不调用远端服务，不使用`storage.sync`。URL、title和映射只在本地处理。Chrome自身的书签云同步由Chrome设置控制，扩展无法保证Chrome不上传普通书签。

## 验证和项目文件

执行`npm run check`检查manifest、权限、JavaScript语法和远端调用；执行`npm test`运行无依赖的Chrome API模拟测试。`npm run verify`同时执行两者，并将原始结果及源码SHA256保存到`data/static-tests.json`。真实浏览器测试脚本为`scripts/browser-test.mjs`，使用已有的Playwright和Chrome for Testing/Chromium，通过`PLAYWRIGHT_MODULE`和`CHROMIUM_EXECUTABLE`指定路径，运行`npm run test:browser`。测试使用独立profile和127.0.0.1页面，不操作日常Chrome profile。

[简要设计](docs/design.md)、[验证记录](docs/validation.md)、[项目状态](STATUS.md)。原始测试结果在`data/`，处理和测试脚本在`scripts/`及`tests/`。

参考：[Chrome Tab Groups API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)、[Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)、[Bookmarks API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks)、[Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)、[service worker生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)。
