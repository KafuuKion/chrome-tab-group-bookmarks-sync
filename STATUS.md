# 项目状态

更新日期：2026-10-08。

已完成：需求整理、Chrome官方API核对、简要设计。

进行中：扩展实现和自动化验证。

确定的限制：Chrome没有跨重启稳定的group ID。内容完全相同或内容变化导致恢复不唯一时，由popup明确选择folder，避免错误覆盖。

文件地图：`docs/design.md`为设计；`extension/`为可安装扩展；`tests/`为自动化测试；`scripts/`为验证脚本；`data/`为验证数据。
