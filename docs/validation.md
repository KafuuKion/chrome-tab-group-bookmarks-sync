# 验证记录

日期：2026-10-08。运行环境：macOS、Node24.19.0、Chrome for Testing152.0.7977.8。真实浏览器测试使用隔离profile，页面由127.0.0.1的本地HTTP服务器提供。

## 静态与模拟测试

`npm run verify`通过。原始stdout、退出码和扩展文件SHA256在`data/static-tests.json`。

- Manifest V3、模块worker、最小权限集合、禁用无痕、不申请host permissions、不注入content scripts。
- JavaScript语法、无fetch/XMLHttpRequest/WebSocket/eval、无storage.sync、无innerHTML。
- 27项Chrome API模拟测试全部通过，覆盖成员新增、URL/title更新、删除稳定等待、组名更新、重复URL、同名组、多窗口、关闭/ungroup/最后tab关闭/窗口关闭保留。
- 覆盖同步过程中整组消失回滚、创建意图恢复、写入失败重试、存储读取失败重试、并发请求串行、worker重启、浏览器重启、同内容恢复冲突、跨窗口移动、无痕排除、加载中URL缺失、手动书签修改及folder重建。

## 真实浏览器

`scripts/browser-test.mjs`在隔离的Chrome for Testing中运行扩展，不使用API mock。测试通过书签API读取实际结果，并检查popup状态和按钮。启动浏览器及127.0.0.1服务器需在允许这些操作的执行环境中运行。

复现本机运行：

```bash
PLAYWRIGHT_MODULE=/Users/kion_ct/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright CHROMIUM_EXECUTABLE='/Users/kion_ct/Library/Caches/ms-playwright/chromium-1237/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing' npm run test:browser
```

自动化验证：原生groups读取；同名组独立目录；同URL多条；tabs事件自动新增；URL和单独title变化保留原bookmark ID；group改名；颜色/折叠忽略；移出tab和关闭tab后删除；最后tab关闭、整组关闭及ungroup保留；真实浏览器进程重启；原生会话恢复后重建folder映射；完全相同内容的两个group暂停自动恢复；popup选择旧folder后恢复；停止真实worker后由事件唤醒并继续使用session映射；popup立即同步。

10组真实浏览器检查全部通过，runtimeErrors为空。最后一轮测试中Chrome自动恢复了原生group，group ID从356598236变为1283754810，仍关联到原folder，bookmark ID保持。原始值记录在`data/browser-test.json`中的重启检查。

浏览器原始结果、前后groups/storage/bookmark tree、运行时间、版本、profile路径及源码SHA256在`data/browser-test.json`。扩展各文件SHA256与`data/static-tests.json`及交付代码逐一一致。每次新的运行还保存到`data/browser-runs/`。`data/popup.png`和`data/popup-recovery.png`分别是正常状态及恢复冲突界面截图。测试profile保留在`data/browser-profile/`，不纳入Git。

## 验证范围

已验证真实macOS浏览器扩展运行和恢复，尚未安装到用户日常Chrome profile。当前自动化使用Chrome for Testing152，不把它表述为日常Chrome154已验收。

分钟alarm的真实时间触发、电脑休眠后恢复、超大规模group和Chrome云书签同步环境没有单独做长时间验证。跨窗口移动、瞬间写入故障和事务中途关闭的边界由模拟测试验证。Chrome没有稳定的跨重启group标识，无法辨认的情况须由popup选择，详见README。
