# 项目状态

更新日期：2026-10-08。

用户验收：用户已确认v1.0在日常Chrome可用。当前版本v1.1.1：自动同步开关默认关闭、60秒可配置扫描周期、当前所有窗口的group数量及名称列表、从原书签folder恢复tab group并保留颜色和原folder关联，以及单个group复用同一folder的恢复修正。用户已确认持续同步方向仍是tab group到bookmarks。

当前修正：用户反馈一个group对应两个folder，并要求覆盖重复同步/扩展重新加载及从Chrome恢复已关闭group两种情况。v1.1.1已实现所有关闭folder参与恢复、同会话解除后重新分组复用、重新加载后丢失关联线索时先要求选择原folder、取消新建folder的默认选择。快照定义为原folder的最后成功内容，不保存多份历史目录。用户实际重复原因尚未确认，未操作日常Chrome的现有书签。

已完成：v1.1.1代码、README、47项模拟测试和静态检查通过。

真实浏览器：隔离的macOS Chrome for Testing152已完成21组端到端检查，全部通过，runtimeErrors为空。保留全部v1.1检查，新增重复同步及两次真实扩展reload、明确关闭后以新group/tab ID重建两次、解除后独立扫描再重新分组、暂停时名称和全部URL变化后reload并明确选择原folder。folder数量没有因这些操作增加；不变内容的UUID、folder ID和重复URL的bookmark ID保持。最终源码SHA256与静态测试、浏览器测试记录一致。结果在`data/browser-test.json`和`data/static-tests.json`。

确定的限制：Chrome没有跨重启稳定的group ID。恢复不唯一时由popup选择folder，不能仅凭同名合并。现有多个folder不会自动合并或删除；本次没有确认用户实际重复的具体原因。旧版未记录的颜色无法找回，使用灰色；升级后应先「立即同步」记录仍打开groups的颜色，再关闭/解除。书签恢复入口只列本扩展管理的folder，读取全部直接书签，子folder不展开。无痕窗口不处理；Chrome书签云同步由Chrome设置控制。

更新：在`chrome://extensions`重新加载本扩展。自动同步默认关闭，点击「立即同步」或启用开关。默认扫描60秒，可设置30秒以上的整数。

文件地图：`README.md`为安装和行为说明；`docs/design.md`为设计与实现决策；`docs/validation.md`为验证范围；`extension/`为可安装扩展；`tests/`为自动化测试；`scripts/`为验证脚本；`data/`为原始验证数据和截图。

接手验证：`npm run verify`无需安装依赖。真实浏览器测试的本机路径及复现命令在`docs/validation.md`。没有配置Git远端，也没有推送。

交付状态：v1.1.1代码、测试和文档完成。用户在`chrome://extensions`重新加载现有扩展后执行「立即同步」，如出现恢复关联提示则选择原folder。保持已有扩展安装和数据；尚未替用户操作日常Chrome中的更新或现有重复folder。
