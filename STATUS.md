# 项目状态

更新日期：2026-10-08。

用户验收：用户已确认v1.0在日常Chrome可用。v1.1已实现：自动同步开关默认关闭、60秒可配置扫描周期、当前所有窗口的group数量及名称列表、从原书签folder恢复tab group并保留颜色和原folder关联。用户已确认持续同步方向仍是tab group到bookmarks。

已完成：v1.1的Manifest V3扩展、README、设置/检测/书签恢复popup、40项模拟测试和静态检查。

真实浏览器：隔离的macOS Chrome for Testing152已完成17组端到端检查，全部通过。包括默认关闭与手动同步、跨窗口检测、周期输入及实际30秒扫描、从书签恢复颜色/重复URL/顺序/原关联、恢复后更新原folder、真实浏览器重启及worker唤醒。最终源码SHA256与静态测试、浏览器测试记录一致。结果在`data/browser-test.json`和`data/static-tests.json`。

确定的限制：Chrome没有跨重启稳定的group ID。恢复不唯一时由popup选择folder。旧版未记录的颜色无法找回，使用灰色；升级后应先「立即同步」记录仍打开groups的颜色，再关闭/解除。书签恢复入口只列本扩展管理的folder，读取全部直接书签，子folder不展开。无痕窗口不处理；Chrome书签云同步由Chrome设置控制。

更新：在`chrome://extensions`重新加载本扩展。自动同步默认关闭，点击「立即同步」或启用开关。默认扫描60秒，可设置30秒以上的整数。

文件地图：`README.md`为安装和行为说明；`docs/design.md`为设计与实现决策；`docs/validation.md`为验证范围；`extension/`为可安装扩展；`tests/`为自动化测试；`scripts/`为验证脚本；`data/`为原始验证数据和截图。

接手验证：`npm run verify`无需安装依赖。真实浏览器测试的本机路径及复现命令在`docs/validation.md`。没有配置Git远端，也没有推送。

交付状态：v1.1代码、测试和文档完成。用户在`chrome://extensions`重新加载现有扩展即可使用；尚未替用户操作日常Chrome中的更新。
