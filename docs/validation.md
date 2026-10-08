# 验证记录

日期：2026-10-08。运行环境：macOS、Node24.19.0、Chrome for Testing152.0.7977.8。真实浏览器测试使用隔离profile，页面由127.0.0.1的本地HTTP服务器提供。

## 静态与模拟测试

`npm run verify`通过。原始stdout、退出码和扩展文件SHA256在`data/static-tests.json`。

- Manifest V3、模块worker、最小权限集合、禁用无痕、不申请host permissions、不注入content scripts。
- JavaScript语法、无fetch/XMLHttpRequest/WebSocket/eval、无storage.sync、无innerHTML。
- 40项Chrome API模拟测试全部通过，覆盖成员新增、URL/title更新、删除稳定等待、组名更新、重复URL、同名组、多窗口、关闭/ungroup/最后tab关闭/窗口关闭保留。
- 覆盖同步过程中整组消失回滚、创建意图恢复、写入失败重试、存储读取失败重试、并发请求串行、worker重启、浏览器重启、同内容恢复冲突、跨窗口移动、无痕排除、加载中URL缺失、手动书签修改及folder重建。
- 新增自动同步默认关闭、旧alarm清理、关闭状态不写书签、手动同步完成删除等待、开关及周期保存、无效数值拒绝、检测错误不当成零组、从当前bookmarks恢复颜色/重复URL/原关联、旧颜色缺失默认灰色、恢复失败只关闭本次创建的tabs。

## 真实浏览器

`scripts/browser-test.mjs`在隔离的Chrome for Testing中运行扩展，不使用API mock。测试通过书签API读取实际结果，并检查popup状态和按钮。启动浏览器及127.0.0.1服务器需在允许这些操作的执行环境中运行。

复现本机运行：

```bash
PLAYWRIGHT_MODULE=/Users/kion_ct/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright CHROMIUM_EXECUTABLE='/Users/kion_ct/Library/Caches/ms-playwright/chromium-1237/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' npm run test:browser
```

自动化验证：原生groups读取；同名组独立目录；同URL多条；tabs事件自动新增；URL和单独title变化保留原bookmark ID；group改名；颜色/折叠忽略；移出tab和关闭tab后删除；最后tab关闭、整组关闭及ungroup保留；真实浏览器进程重启；原生会话恢复后重建folder映射；完全相同内容的两个group暂停自动恢复；popup选择旧folder后恢复；停止真实worker后由事件唤醒并继续使用session映射；popup立即同步。

v1.1的17组真实浏览器检查全部通过，runtimeErrors为空。新增验证：默认关闭与60秒输入框；两个实际Chrome窗口里的3个groups及其名称和折叠组；打开面板与列表刷新不写bookmarks；关闭时手动新增和删除；45秒输入值保存及alarm重建；暂停后导航不写bookmarks但名称列表更新；实际30秒周期alarm到时扫描；paused状态下从所选folder读取离线修改并恢复重复URL、顺序和紫色；复用原folder和原bookmark ID；恢复后启用自动同步继续更新；浏览器重启后开关与30秒周期保持。

Chrome自动恢复原生group并改变group ID后，仍关联到原folder，bookmark ID保持。原始ID、alarm的scheduledTime与实际同步时间均记录在`data/browser-test.json`。第一次新增测试发现Chrome原生定时器调用的receiver问题，已修正，失败和重试记录保存在`data/browser-runs/`。

浏览器原始结果、前后groups/storage/bookmark tree、运行时间、版本、profile路径及源码SHA256在`data/browser-test.json`。扩展各文件SHA256与`data/static-tests.json`及交付代码逐一一致。每次新的运行还保存到`data/browser-runs/`。`data/popup.png`、`data/popup-recovery.png`、`data/popup-settings-off.png`和`data/popup-restore.png`分别记录正常状态、恢复冲突、默认关闭与跨窗口检测、从书签恢复的界面。测试profile保留在`data/browser-profile/`，不纳入Git。

## 验证范围

用户已确认v1.0在日常Chrome可用。v1.1的自动化使用隔离的macOS Chrome for Testing152，尚未替用户重新加载日常Chrome中的扩展。

电脑休眠后恢复、超大规模group和Chrome云书签同步环境没有单独做长时间验证。group跨窗口移动、瞬间写入故障和事务中途关闭的边界由模拟测试验证。Chrome没有稳定的跨重启group标识，无法辨认的情况须由popup选择。旧版未记录的颜色无法找回，恢复列表限于本扩展保存的folder，子folder不展开。
