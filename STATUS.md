# 项目状态

更新日期：2026-10-08。

已完成：需求整理、Chrome官方API核对、简要设计并先行Git提交、Manifest V3扩展、README、状态/恢复popup、27项模拟测试和静态检查。

真实浏览器：隔离的macOS Chrome for Testing152已完成10组端到端检查，全部通过，包括原生group/书签同步、真实浏览器重启恢复、冲突面板及worker唤醒。最终源码SHA256与静态测试、浏览器测试记录一致。结果在`data/browser-test.json`和`data/static-tests.json`。

确定的限制：Chrome没有跨重启稳定的group ID。内容完全相同或内容变化导致恢复不唯一时，由popup明确选择folder，避免错误覆盖。无痕窗口不处理；Chrome本身的书签同步由Chrome设置控制。

安装：打开`chrome://extensions`，启用开发者模式，Load unpacked选择`extension/`。扩展默认自动同步到书签栏的`Tab Group Sync`目录。

文件地图：`README.md`为安装和行为说明；`docs/design.md`为设计与实现决策；`docs/validation.md`为验证范围；`extension/`为可安装扩展；`tests/`为自动化测试；`scripts/`为验证脚本；`data/`为原始验证数据和截图。

接手验证：`npm run verify`无需安装依赖。真实浏览器测试的本机路径及复现命令在`docs/validation.md`。没有配置Git远端，也没有推送。

交付状态：代码、测试和文档完成，可Load unpacked安装。尚未在用户日常Chrome profile安装。
