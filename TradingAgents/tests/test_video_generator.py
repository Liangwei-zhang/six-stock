import json
import tempfile
import unittest
from pathlib import Path

from tradingagents.video.generator import build_report_video_package, write_report_video_package


SAMPLE_REPORT = """# TSLA 分析报告

- Request ID: req:tsla:1
- 股票代码: TSLA
- 最终动作: BUY

## 执行决策

**评级：HOLD（持有）**

**仓位策略：** 保持现有仓位，当前价位不新增资金。

**建仓方式：** 等待价格放量确认突破 $360 后再跟进，或者回测 $280-300 支撑区间时再考虑分批吸纳。

**关键风险位：**
- **止损：** $295（约比当前价低 15%）
- **目标上行：** $420-450（若 robotaxi 或 FSD 相关消息成为催化剂）

## 市场报告

| 指标 | 当前数值 | 信号 | 解读 |
|-----------|--------------|--------|----------------|
| 价格 | $352.82 | — | 接近两个月低位 |
| 50 SMA | 403.48 | 空头 | 价格低于均线约 50 点 |
| 200 SMA | 396.92 | 空头 | 低于长期基准 |
| MACD | -11.10 | 空头 | 动能明显为负 |
| RSI | 38.91 | 弱势 / 接近超卖 | 低于 50，接近超卖阈值 |
| 即时支撑 | 350.00 | 支撑 | 心理关口 |
| 强支撑 | 340.00 | 支撑 | 前期波段低点 |
| 主要支撑 | 320.00 | 支撑 | 重要区域 |
| 即时阻力 | 370.00 | 阻力 | 最近跌破的平台 |
| 中级阻力 | 383.86 | 阻力 | 布林中轨 |
| 强阻力 | 396.92 | 阻力 | 200 SMA |

最终交易建议：**SELL（卖出）**

## 情绪报告

摩根大通目标价：$145

EPS 下调至 $0.30，市场对自由现金流持续性存在担忧。

## 新闻报告

特斯拉连续 7 周下跌。EMJ Capital 认为历史技术信号再次触发。

## 基本面报告

| 类别 | 指标 | 数值 |
|----------|--------|-------|
| 市场数据 | 市值 | $1.32T |
| 市场数据 | PE Ratio（TTM） | 326.69 |
| 市场数据 | Forward PE | 125.54 |
| 资产负债表 | Cash Position | $44.1B |
| 现金流 | Free Cash Flow | $3.73B |
| 资产负债表 | Debt/Equity | 17.76% |

毛利率维持在 18.0%。

## 投资计划与辩论整合

Q1 收入同比下降 9%，Q1 净利润环比下降 82%。

交易员初始版本给出的明确信号是 BUY（买入），但最终被投资组合经理的 HOLD（持有） 所覆盖。
"""


SAMPLE_SERVICE_STYLE_REPORT = """# MSFT 分析报告

- Request ID: req:msft:service
- Job ID: job-msft-service
- Status: succeeded
- Ticker: MSFT
- Analysis date: 2026-04-08
- Provider: minimax
- Deep model: MiniMax-M2.5
- Quick model: MiniMax-M2.5
- Final action: BUY

## 执行决策

这份报告最终给出的执行层结论更接近持有，而不是继续在当前区间主动加仓。
建议等待更清晰的价格确认后再行动。

## 市场报告

**当前价格：**372.29美元（截至2026年4月7日）

| 指标 | 值（2026年4月7日） | 状态 |
|-----------|-----------------|--------|
| **RSI (14)** | 38.80 | 接近超卖 |
| **MACD** | -10.10 | 看跌 |

| 水平 | 类型 | 价格 | 备注 |
|-------|------|-------|-------|
| **阻力 1** | 动态 | $399.84 (50 SMA) | 即时阻力 |
| **阻力 2** | 动态 | $381.84 (布林中轨) | 中期阻力 |
| **阻力 3** | 动态 | $413.01 (布林上轨) | 上边界 |
| **支撑 1** | 动态 | $350.66 (布林下轨) | 即时支撑 |
| **支撑 2** | 静态 | $356.77 (2月低点) | 关键支撑 |
| **支撑 3** | 心理 | $350.00 | 整数支撑 |

## 情绪报告

微软加入了 Project Glasswing 网络安全联盟，分析师情绪整体仍然偏强。

## 新闻报告

市场重点关注 Azure 人工智能进展，以及下一次财报对增长预期的验证。

## 基本面报告

| 类别 | 指标 | 数值 |
|----------|--------|-------|
| 市场数据 | 市值 | $2.78T |
| 市场数据 | PE Ratio（TTM） | 19.85 |
| 市场数据 | Forward PE | 17.20 |
| 资产负债表 | Cash Position | $79.6B |
| 现金流 | Free Cash Flow | $58.8B |
| 资产负债表 | Debt/Equity | 29.4% |

## 投资计划

保持现有仓位，不在趋势尚未修复时加仓。若价格重新站上关键阻力并放量，再重新评估。
"""


SAMPLE_SUBSECTION_RICH_REPORT = """# IVN 分析报告

- Request ID: req:ivn:rich
- Ticker: IVN
- Final action: BUY

## 执行决策

### 执行摘要

当前不追高，等待更清晰的趋势确认。

### 风险水平

止损放在 9.50 美元下方。

## 市场报告

### 1. 价格走势与趋势分析

价格仍处于明显下降通道。

### 2. 均线分析（200日与50日均线）

50 日均线和 200 日均线均压制价格。

### 4. MACD分析（动能）

MACD 仍位于负值区。

### 5. 可操作洞察

若跌破支撑，需要进一步控制风险。

## 情绪报告

市场情绪仍偏谨慎。

## 新闻报告

关键事件仍是产量恢复与机构评级变化。

## 基本面报告

### 估值概览

PE Ratio 偏高。

### 现金流

Free Cash Flow 仍然承压。

## 投资计划与辩论整合

### 综合判断

执行上先观望，等待催化剂兑现。
"""


class VideoGeneratorTests(unittest.TestCase):
    def test_build_report_video_package_accepts_report_bundle_directory(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            bundle_dir = Path(temp_dir) / "report_bundle"
            bundle_dir.mkdir(parents=True, exist_ok=True)
            report_path = bundle_dir / "report-zh.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")
            (bundle_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "kind": "tradingagents.report.bundle",
                        "requestId": "req:tsla:1",
                        "jobId": "job-tsla-1",
                        "status": "succeeded",
                        "ticker": "TSLA",
                        "analysisDate": "2026-04-08",
                        "finalAction": "BUY",
                        "documents": {
                            "translatedMarkdown": {
                                "path": "report-zh.md",
                                "mediaType": "text/markdown; charset=utf-8",
                                "language": "zh-CN",
                            }
                        },
                        "artifacts": {
                            "analysisResult": {
                                "path": "analysis-result.json",
                                "mediaType": "application/json",
                            }
                        },
                    },
                    ensure_ascii=False,
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )

            package = build_report_video_package(
                bundle_dir,
                service_base_url="http://127.0.0.1:8020",
                shot_density="standard",
                render_template="presentation_v2",
            )

        self.assertEqual(package.ticker, "TSLA")
        self.assertEqual(package.request_id, "req:tsla:1")
        self.assertEqual(package.source_report_path, str(report_path.resolve()))
        self.assertEqual(
            package.html_report_url,
            "http://127.0.0.1:8020/jobs/by-request/req%3Atsla%3A1/report?lang=zh&format=html",
        )

    def test_build_report_video_package_prefers_refined_bundle_report(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            bundle_dir = Path(temp_dir) / "report_bundle"
            bundle_dir.mkdir(parents=True, exist_ok=True)
            raw_report_path = bundle_dir / "report.md"
            refined_report_path = bundle_dir / "report-refined.md"
            raw_report_path.write_text(
                SAMPLE_REPORT.replace("特斯拉连续 7 周下跌。EMJ Capital 认为历史技术信号再次触发。", "Raw bundle content."),
                encoding="utf-8",
            )
            refined_report_path.write_text(
                SAMPLE_REPORT.replace("特斯拉连续 7 周下跌。EMJ Capital 认为历史技术信号再次触发。", "Refined bundle content."),
                encoding="utf-8",
            )
            (bundle_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "kind": "tradingagents.report.bundle",
                        "requestId": "req:tsla:1",
                        "jobId": "job-tsla-1",
                        "status": "succeeded",
                        "ticker": "TSLA",
                        "analysisDate": "2026-04-08",
                        "finalAction": "BUY",
                        "documents": {
                            "reportMarkdown": {
                                "path": "report.md",
                                "mediaType": "text/markdown; charset=utf-8",
                                "language": "en",
                            },
                            "refinedReportMarkdown": {
                                "path": "report-refined.md",
                                "mediaType": "text/markdown; charset=utf-8",
                                "language": "en",
                            },
                        },
                    },
                    ensure_ascii=False,
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )

            package = build_report_video_package(
                bundle_dir,
                service_base_url="http://127.0.0.1:8020",
                shot_density="standard",
                render_template="presentation_v2",
            )

        self.assertEqual(package.source_report_path, str(refined_report_path.resolve()))
        self.assertEqual(package.request_id, "req:tsla:1")

    def test_build_report_video_package_extracts_core_fields(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report_path = Path(temp_dir) / "report-zh.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(
                report_path,
                service_base_url="http://127.0.0.1:8020",
                shot_density="standard",
                render_template="presentation_v2",
            )

        self.assertEqual(package.ticker, "TSLA")
        self.assertEqual(package.request_id, "req:tsla:1")
        self.assertEqual(len(package.scenes), 8)
        self.assertEqual(package.shot_density, "standard")
        self.assertEqual(package.render_template, "presentation_v2")
        self.assertIn("BUY", package.youtube_title)
        self.assertIn("HOLD", package.youtube_title)
        self.assertIn("SELL", package.youtube_title)
        self.assertIn("不构成任何投资建议", package.youtube_description)
        self.assertIn("AI 辅助生成", package.youtube_description)
        self.assertEqual(
            package.html_report_url,
            "http://127.0.0.1:8020/jobs/by-request/req%3Atsla%3A1/report?lang=zh&format=html",
        )
        self.assertIn("$295", package.scenes[1].narration)
        self.assertIn("TSLA", package.scenes[0].narration)
        self.assertEqual(package.scenes[0].capture_anchor, "TOP")
        self.assertEqual(package.scenes[1].capture_anchor, "评级")
        self.assertEqual([shot.shot_index for shot in package.scenes[0].shots], [1, 2])
        self.assertTrue(all(scene.shots for scene in package.scenes))

    def test_build_report_video_package_prefers_subsection_anchors_for_long_sections(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report_path = Path(temp_dir) / "report-zh.md"
            report_path.write_text(SAMPLE_SUBSECTION_RICH_REPORT, encoding="utf-8")

            package = build_report_video_package(
                report_path,
                service_base_url="http://127.0.0.1:8020",
                shot_density="detailed",
                render_template="editorial_v2",
            )

        self.assertEqual(package.scenes[1].capture_anchor, "执行摘要")
        self.assertEqual(package.scenes[2].capture_anchor, "价格走势与趋势分析")
        self.assertEqual(
            [shot.capture_anchor for shot in package.scenes[2].shots],
            ["价格走势与趋势分析", "均线分析", "可操作洞察"],
        )
        self.assertEqual(package.scenes[4].capture_anchor, "估值")
        self.assertEqual(package.scenes[5].capture_anchor, "综合判断")

    def test_build_report_video_package_handles_service_style_report_without_tsla_leakage(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report_path = Path(temp_dir) / "report-zh.md"
            report_path.write_text(SAMPLE_SERVICE_STYLE_REPORT, encoding="utf-8")

            package = build_report_video_package(
                report_path,
                service_base_url="http://127.0.0.1:8020",
                shot_density="standard",
                render_template="editorial_v2",
            )

        self.assertEqual(package.ticker, "MSFT")
        self.assertIn("MSFT", package.youtube_title)
        self.assertEqual(package.scenes[5].capture_anchor, "投资计划")
        self.assertTrue(all("TSLA" not in scene.narration for scene in package.scenes))
        self.assertTrue(all("特斯拉" not in scene.narration for scene in package.scenes))
        self.assertIn("Project Glasswing", package.scenes[3].narration)
        self.assertIn("$399.84", package.scenes[2].narration)

    def test_write_report_video_package_outputs_all_files(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report_path = Path(temp_dir) / "report-zh.md"
            report_path.write_text(SAMPLE_REPORT, encoding="utf-8")

            package = build_report_video_package(
                report_path,
                service_base_url="http://127.0.0.1:8020",
                shot_density="detailed",
                render_template="editorial_v2",
            )
            output_dir = Path(temp_dir) / "video_package"
            files = write_report_video_package(package, output_dir)

            self.assertEqual(
                set(files),
                {
                    "storyboard",
                    "narration",
                    "manifest",
                    "captions",
                    "youtube",
                    "production_plan",
                    "html_snapshot",
                    "presenter_overlay",
                },
            )
            for path in files.values():
                self.assertTrue(path.is_file())

            manifest = json.loads(files["manifest"].read_text(encoding="utf-8"))
            self.assertEqual(manifest["ticker"], "TSLA")
            self.assertEqual(manifest["shotDensity"], "detailed")
            self.assertEqual(manifest["renderTemplate"], "editorial_v2")
            self.assertEqual(len(manifest["scenes"]), 8)
            self.assertEqual(manifest["scenes"][0]["capture_anchor"], "TOP")
            self.assertGreaterEqual(len(manifest["scenes"][0]["shots"]), 2)
            self.assertEqual(manifest["scenes"][0]["shots"][0]["shot_index"], 1)
            self.assertIn("Scene 1", files["narration"].read_text(encoding="utf-8"))
            youtube_metadata = files["youtube"].read_text(encoding="utf-8")
            self.assertIn("00:00", youtube_metadata)
            self.assertIn("## 备注", youtube_metadata)
            self.assertIn("不构成任何投资建议", youtube_metadata)
            self.assertIn("动态镜头拆分", files["storyboard"].read_text(encoding="utf-8"))
            self.assertIn("<html", files["html_snapshot"].read_text(encoding="utf-8"))
            presenter_overlay = json.loads(files["presenter_overlay"].read_text(encoding="utf-8"))
            self.assertEqual(presenter_overlay["mode"], "auto")
            self.assertEqual(presenter_overlay["relativePath"], "presenter/presenter.png")


if __name__ == "__main__":
    unittest.main()