# 自动通知旧断言迁移索引

仅用于追踪回归。旧 TS 实现和 IPC 在本次保留。下列编号按原文件中的测试顺序排列。

| 旧入口 | 保留的规则及生产入口 | 废弃的假设 |
|---|---|---|
| notificationReport.test.ts 1、2 | report.rs 的 final_statuses_and_cross_day_time_use_native_evidence 和 preview_examples_match_the_host_renderer 覆盖中英文、标题、时间和落款 | 浏览器自生成事件 ID、显示账号名及推测完成状态 |
| 3、12、13（#1149 合入的 scheduled failure report） | final_statuses_and_cross_day_time_use_native_evidence 验证拒绝的详细与精简文本，scheduled_failure_never_promotes_unknown_labels_or_changes_plain_for_qq 验证失败及敏感标签，delivery.rs 的 stopped_and_rejected_runs_use_distinct_preferences 验证开关 | 发送自定义实例、策略和时段，或由前端合并拒绝和执行失败 |
| 4、5 | delivery.rs 的 named_failures_send_once_per_run_in_both_layouts、named_successes_preserve_builtin_labels_and_fallback_positions 和新增未知标签测试 | 旧浏览器列表截断常数和不受信回调名 |
| 6、7、9、10 | report.rs 的 preview_examples_match_the_host_renderer、timed_fishing_stop_appears_only_in_detailed_final_reports 及 delivery.rs 的 bazaar_progress_and_final_share_owned_counts_across_local_receivers 验证 QQ、纯文本、统计缺失、落款及详细度 | 旧 TS 固定六项排版 |
| 8、11 | 新增跨年报告测试与 final_statuses_and_cross_day_time_use_native_evidence | 旧 TS 用结束日作标题，宿主按开始日标记标题、正文标结束日 |
| qqMarkdownDelivery.test.ts 1、5、6、9 | 保留真实手测的丢回复、无效字段、禁用草稿及微信去重。新增两种 QQ 草稿单次 IPC | 自动发送资格由宿主判断 |
| 2、3、4 | 新增宿主 QQ 隔离测试及 subscriptionNotification.test.ts 三个来源的原 token、多行、混合回执及一次结算测试 | 在前端组装自动批次和 QQ 正文 |
| 7、8 | subscriptionNotification.test.ts 撤权与换绑，automatic_targets.rs 的 queued_targets_keep_only_their_original_grants_at_submission、revocation_during_destination_lookup_wins_over_a_stale_snapshot | 浏览器把微信追加到宿主计划 |
| aggregatorItemSubscriptions.test.ts 渠道筛选、notificationConfig.test.ts 保留 ID | subscription_notifications.rs 的 legacy_and_reserved_ids_round_trip_through_plan_and_dispatch、desk_subscription_submits_the_batch_once_through_the_host 及 automatic_targets.rs 的 locked_header_and_disabled_channel_are_ineligible | 本地渠道列表决定能否投递。配置加载、保存和编辑器校验保留 |

改前：业务断言 → 浏览器旧构造器和分发器

改后：业务断言 → 宿主报告与授权检查、订阅计划、真实手测 IPC
