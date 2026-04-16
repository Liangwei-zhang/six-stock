---
description: 从 TradingAgents 拉取分析报告并发布到微信公众号草稿箱。用法：/publish-report <request_id> [--theme grace|default|simple|modern] [--lang zh|en]
---

# 发布分析报告到微信公众号

## 输入参数

`$ARGUMENTS`

从 `$ARGUMENTS` 中提取：
- `request_id`：第一个非 `--` 开头的词（必填）
- `--theme <theme>`：HTML 主题，默认 `grace`
- `--lang <lang>`：报告语言，默认 `zh`

示例：`7f941e457ea748318576b73bc478c381`、`7f941e457ea748318576b73bc478c381 --theme default`

---

## Step 1：从 TradingAgents API 拉取报告

1. 读取变量：
   - `TRADINGAGENTS_URL` = `http://localhost:7070`
   - `BAOYU_SKILLS_DIR` = `/home/nico/.openclaw/workspace-main/baoyu-skills/skills`

2. 获取报告 Markdown：
   ```
   GET {TRADINGAGENTS_URL}/jobs/by-request/{request_id}/report?format=markdown&lang={lang}
   ```
   - 若返回 4xx/5xx，停止并告知用户（附响应体）
   - 若报告内容包含 `job not found`，尝试用 `lang=en` 重试

3. 从报告中提取元信息（解析 Markdown 开头的列表行）：
   - **ticker**：`- 股票代码: <value>` 或 `- Ticker: <value>`
   - **analysis_date**：`- 分析日期: <value>` 或 `- Analysis Date: <value>`
   - **final_action**：`- 最终操作: <value>` 或 `- Final Action: <value>`

---

## Step 2：保存为临时 Markdown 文件

1. 创建目录：
   ```bash
   mkdir -p /tmp/publish-{ticker}-{analysis_date}
   ```

2. 在 Markdown 开头插入 YAML Frontmatter（置于报告原内容之前）：
   ```
   ---
   title: {ticker} 投资分析报告 ({analysis_date})
   description: TradingAgents AI 对 {ticker} 的最新投资分析，最终评级：{final_action}。
   author: TradingAgents
   ---

   {原始报告内容}
   ```

3. 保存完整文件到：
   ```
   /tmp/publish-{ticker}-{analysis_date}/report.md
   ```

---

## Step 3：发布到微信公众号

按照 `{BAOYU_SKILLS_DIR}/baoyu-post-to-wechat/SKILL.md` 中的 **Article Posting Workflow** 执行，以下参数已确定，无需再询问用户：

- 输入文件：`/tmp/publish-{ticker}-{analysis_date}/report.md`（Markdown）
- 主题（`--theme`）：用户指定值，或默认 `grace`
- 外链底部引用（`--cite`）：**启用**（外部链接转底部引用，微信友好格式）

按 SKILL 的标准工作流执行：
1. 加载 EXTEND.md 偏好设置（`baoyu-post-to-wechat`）
2. 若存在多账号，按 SKILL 规则选择账号
3. 解析主题/颜色/元数据
4. 发布（API 或 Browser 方式，取决于 EXTEND.md 配置）

---

## Step 4：报告结果

完成后输出：

```
✓ 微信发布完成

报告来源：TradingAgents API — request_id: {request_id}
股票：{ticker}   日期：{analysis_date}   评级：{final_action}
临时文件：/tmp/publish-{ticker}-{analysis_date}/report.md

{baoyu-post-to-wechat 的标准完成摘要}
```
