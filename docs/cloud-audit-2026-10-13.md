# 云关联与Chrome账号变更审查

审查日期：2026-10-13。审查基线：Git提交`dfed51a5819f4b5c286f5fcf981973649ef8df69`，扩展v1.2.0。本文记录修复前行为。证据见[data/audit-2026-10-13/cloud-sources.json](../data/audit-2026-10-13/cloud-sources.json)。本次没有退出日常Chrome账号，没有修改Google云端数据，也没有实测Google账号间传输。

## Chrome当前规则

普通重启Chrome时，书签node ID按官方API约定保持有效，但原生group ID只能保证当前浏览器会话内唯一。书签API还明确允许浏览器添加或移除账号与本地的永久书签目录，同一种folderType可能有多个节点。`syncing`表示节点是否处于Chrome账号存储，可随用户动作变化。[Chrome书签API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks)、[Chrome标签组API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)

当前Chrome帮助说明，退出Chrome会从设备移除账号数据，同时保留Google账号中的数据。未登录时新建的书签可以只存在本地。重新登录后的账号数据不能假定始终沿用退出前的所有本机ID，具体ID变化未在真实账号中实测。[Chrome账号数据帮助](https://support.google.com/chrome/answer/165139?co=GENIE.Platform%3DDesktop&hl=en)

网页登录状态异常与退出Chrome账号不同。退出Gmail等Google服务后，Chrome可能要求重新验证身份才能继续保存新账号数据。当前帮助没有承诺每个版本都会显示「清除本机数据」复选框，应依当前Chrome界面及选择的保留/清除范围判断。[Chrome退出登录帮助](https://support.google.com/chrome/answer/9159867?co=GENIE.Platform%3DDesktop&hl=en)

## 确认的问题

### 账号folder回归后仍不可用

`refreshFolders()`先依本机folder ID检查节点，只要查不到就调用`markDeleted()`。`refreshCloud()`随后遇到相同UUID但记录状态为`deleted`时直接跳过。最小复现中，原folder ID为12，重新出现的folder ID为15，UUID均为`uuid-3`；扩展仍显示旧folder为已删除，打开的group暂停，新folder没有出现在恢复列表，面板也没有云冲突说明。这会让用户以为重新登录不能恢复同步。

建议分别表达「书签已删除」「账号书签暂不可用」「检测到原身份的书签回归」。对唯一且有效的原UUID提供明确的重新关联动作，用新本机node ID替换旧映射。若先前用户已经清除或暂停记录，需要保留该选择，重新关联后仍由用户明确恢复同步。

### 重启后首次关联会覆盖远端改动

`reconcile({repairBookmarks:false})`只有在`record.epoch===session.epoch`时才跳过没有变化的本地group。Chrome重启后产生新的epoch，重新关联进入普通写入路径。最小复现中，远端只将同URL书签的title更新为`Remote updated title`，本地没有编辑；首次自动扫描把title改回`Local title`，没有要求确认。group成员排序或title不同也可以触发同类覆盖。

建议持久保存「上次本地group内容」作为本地修改基准，与云folder读取的书签内容分开。首次重新关联先建立本机会话和tab对应，不自动发布本地旧内容。若双方内容已有差异，提供明确的比较与采用方向；手动要求「同步当前group」仍可作为用户明确选择本地内容的动作。

### 没有本地颜色变化也会覆盖云颜色

自动扫描的无变化分支仍调用`publishCloudRecord()`。最小复现中，云marker由blue改为orange，本地group仍是blue且未编辑，自动扫描将marker改回blue。`SyncController.initialize()`还会在每次worker启动时调用`setCloudEnabled(true)`，随后遍历重新发布全部marker，即使自动同步关闭也会发生颜色写入。

建议启动时只读取关联信息。只在用户启用云关联、创建新关联或发生本地颜色变化时发布marker。首次重新关联时需要明确采用书签保存颜色还是本地group颜色。

## 已有保护与局限

云marker只存UUID与颜色，不复制跨profile不可复用的group、tab或folder数值ID；这是正确的身份层次。同URL多书签按条保留，marker不会作为tab恢复。多个folder含相同UUID、一个folder含不同UUID或无效marker时，代码会拒绝关联与写入，避免静默覆盖错误身份。但目前任意一个云冲突会暂停所有group，需要在管理界面说明受影响范围，并考虑只暂停冲突身份。

关闭或解除group会保留原folder，随后按完整URL集合尝试关联。若多个group或folder的URL集合相同，代码要求选择；若用户通过Chrome恢复的group已改变URL而失去匹配线索，也可能需要选择。这是缺少Chrome持久group身份时的合理保守行为，界面应将其表达为「需要确认关联」，并提供书签预览。

账号数据尚未完整下载时，API不提供「所有云folder已经同步完成」的可靠信号。应对暂缺数据停止写入，不根据不完整的书签树创建同名备份或清除旧记录。真正的Google云端传输、账号数据清理后回归与不同设备同时改动，仍需要真实账号专项验收。
