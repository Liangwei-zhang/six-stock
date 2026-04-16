from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

try:
    from tradingagents.reports.artifacts import (
        JobReportArtifactManager,
        ReportTranslationContext,
        render_markdown_document_html,
    )
    from tradingagents.service.schemas import AnalyzeResponse, AnalysisJob

    REPORT_ARTIFACT_TESTS_AVAILABLE = True
    REPORT_ARTIFACT_TESTS_IMPORT_ERROR = None
except ModuleNotFoundError as exc:
    REPORT_ARTIFACT_TESTS_AVAILABLE = False
    REPORT_ARTIFACT_TESTS_IMPORT_ERROR = str(exc)


@unittest.skipUnless(
    REPORT_ARTIFACT_TESTS_AVAILABLE,
    f"report artifact tests require service dependencies: {REPORT_ARTIFACT_TESTS_IMPORT_ERROR}",
)
class JobReportArtifactManagerTests(unittest.TestCase):
    def _job(self) -> AnalysisJob:
        return AnalysisJob(
            job_id="job-report-1",
            request_id="req-report-1",
            status="succeeded",
            ticker="TSLA",
            analysis_date="2026-04-07",
            selected_analysts=["market", "social", "news", "fundamentals"],
            attempt_count=1,
            created_at="2026-04-07T04:20:00+00:00",
            started_at="2026-04-07T04:23:00+00:00",
            finished_at="2026-04-07T04:29:43+00:00",
            duration_ms=344026,
            error=None,
        )

    def _result(self) -> AnalyzeResponse:
        return AnalyzeResponse(
            request_id="req-report-1",
            status="succeeded",
            ticker="TSLA",
            analysis_date="2026-04-07",
            selected_analysts=["market", "social", "news", "fundamentals"],
            llm_provider="minimax",
            deep_model="MiniMax-M2.5",
            quick_model="MiniMax-M2.5",
            output_language="English",
            final_action="HOLD",
            final_decision_text="Hold current positions.",
            market_summary="Market summary.",
            sentiment_summary="Sentiment summary.",
            news_summary="News summary.",
            fundamentals_summary="Fundamentals summary.",
            investment_debate_summary="Investment debate summary.",
            risk_debate_summary="Risk debate summary.",
            reports={
                "market": "Market report.",
                "sentiment": "Sentiment report.",
                "news": "News report.",
                "fundamentals": "Fundamentals report.",
                "investment_plan": "Investment plan.",
                "trader_plan": "Trader plan.",
                "final_decision": "Final decision.",
            },
            investment_debate={
                "bull_history": "Bull history.",
                "bear_history": "Bear history.",
                "history": "Combined history.",
                "current_response": "Current response.",
                "judge_decision": "Judge decision.",
            },
            risk_debate={
                "aggressive_history": "Aggressive history.",
                "conservative_history": "Conservative history.",
                "neutral_history": "Neutral history.",
                "history": "Risk history.",
                "judge_decision": "Risk judge decision.",
            },
            duration_ms=344026,
            token_usage={
                "llm_calls": 1,
                "tool_calls": 0,
                "tokens_in": 100,
                "tokens_out": 200,
            },
        )

    def _detailed_result(self) -> AnalyzeResponse:
        result = self._result()
        result.final_action = "BUY"
        result.final_decision_text = (
            "My decision: BUY\n"
            "Entry: $121-$123\n"
            "Scaling: add on pullbacks toward $118\n"
            "Stop-loss: $114 close\n"
            "Take-profit: $132 then $138\n"
            "Time horizon: 2-6 weeks\n"
            "Position sizing: 4-6% starter\n\n"
            "## Key Decision Factors\n"
            "- Cloud backlog is supporting durable revenue acceleration.\n"
            "- Technical buyers are defending the medium-term trend.\n\n"
            "## Strategic Execution Plan\n"
            "- Build initial exposure only while price stays above $121.\n"
            "- Add aggressively only after a confirmed breakout through $128.\n"
        )
        result.market_summary = (
            "Momentum remains constructive while support at $121 holds and the breakout path toward $132 stays open."
        )
        result.sentiment_summary = (
            "Sentiment is supportive because institutional commentary remains positive, but expectations are elevated."
        )
        result.news_summary = (
            "Recent Oracle-specific developments reinforce the AI and cloud narrative, while macro data still drives rate sensitivity."
        )
        result.fundamentals_summary = (
            "Fundamentals remain strong because cash generation and margin discipline offset valuation pressure."
        )
        result.investment_debate_summary = (
            "The bull case is durable cloud growth, while the bear case centers on valuation and execution risk."
        )
        result.risk_debate_summary = (
            "Risk control depends on respecting the $118-$121 support band and monitoring sentiment deterioration."
        )
        result.reports.market = (
            "## Detailed Trend Analysis\n"
            "Oracle remains in a constructive uptrend with higher lows and stable participation from trend followers.\n\n"
            "## Critical Support & Resistance Levels\n"
            "| Level | Price | Note |\n"
            "| --- | --- | --- |\n"
            "| Support 1 | $121 | 20-day EMA |\n"
            "| Support 2 | $118 | breakout retest |\n"
            "| Resistance 1 | $128 | near-term pivot |\n"
            "| Resistance 2 | $132 | measured move |\n\n"
            "| Metric | Value |\n"
            "| --- | --- |\n"
            "| Current Price | $124.80 |\n"
            "| 50 SMA | $120.10 |\n"
            "| 200 SMA | $109.40 |\n"
            "| RSI | 61.4 |\n"
            "| MACD | 1.8 |\n"
            "| Support 1 | $121 |\n"
            "| Support 2 | $118 |\n"
            "| Resistance 1 | $128 |\n"
            "| Resistance 2 | $132 |\n\n"
            "## Technical Scenarios\n"
            "- Bullish scenario stays active while price holds above $121.\n"
            "- Bearish scenario activates on a daily close below $118.\n\n"
            "## Actionable Recommendations\n"
            "- Favor entries on orderly pullbacks instead of chasing extensions.\n"
            "- Use $128 as the confirmation level for momentum expansion.\n"
        )
        result.reports.sentiment = (
            "## Current Stock Performance\n"
            "| Metric | Value |\n"
            "| --- | --- |\n"
            "| 1D | +1.2% |\n"
            "| 1W | +3.6% |\n\n"
            "## Bullish Arguments\n"
            "- Buy-side commentary increasingly frames Oracle as an AI infrastructure beneficiary.\n"
            "- Earnings follow-through has improved management credibility.\n\n"
            "## Bearish Arguments\n"
            "- Expectations are high enough that even solid execution could feel fully priced.\n"
        )
        result.reports.news = (
            "## Oracle-Specific Developments\n"
            "- Management highlighted continued cloud demand and backlog strength.\n"
            "- Partner announcements reinforced the enterprise AI positioning.\n\n"
            "## Macroeconomic Headlines\n"
            "- Treasury volatility still matters because higher yields can compress software multiples.\n"
        )
        result.reports.fundamentals = (
            "## Valuation Metrics\n"
            "| Metric | Value |\n"
            "| --- | --- |\n"
            "| PE Ratio | 31.2x |\n"
            "| Forward PE | 26.4x |\n"
            "| Cash Position | $17.8B |\n"
            "| Free Cash Flow | $11.3B |\n"
            "| Debt/Equity | 5.1x |\n"
            "| Market Cap | $345B |\n\n"
            "## Financial Health\n"
            "- Cash generation remains strong enough to fund capex and buybacks simultaneously.\n"
            "- Leverage is manageable because recurring revenue supports debt service capacity.\n"
        )
        result.reports.investment_plan = (
            "## Trading Plan\n"
            "- Enter a starter position near the $121-$123 zone.\n"
            "- Scale only if trend confirmation remains intact.\n"
        )
        result.reports.trader_plan = (
            "## Key Monitoring\n"
            "- Watch whether RSI holds above 55 during pullbacks.\n"
            "- Track breakout behavior around $128.\n"
        )
        result.reports.final_decision = result.final_decision_text
        result.investment_debate.judge_decision = (
            "## Bull Case\n"
            "- Cloud growth and backlog durability justify further upside.\n\n"
            "## Bear Case\n"
            "- Valuation leaves less room for execution misses.\n"
        )
        result.risk_debate.judge_decision = (
            "## Risk Scenarios\n"
            "- A close below $118 would invalidate the preferred setup.\n"
            "- Macro multiple compression remains the main non-company-specific risk.\n"
        )
        return result

    @staticmethod
    def _fake_refiner(raw_markdown: str, context: ReportTranslationContext) -> str:
        """Minimal fake LLM refiner: returns a fixed v3-marked document without hitting real LLM."""
        return (
            "# TSLA Analysis Report\n\n"
            "[//]: # (refined-report:v3)\n\n"
            "## Executive Decision\n\n"
            "- Hold current positions.\n\n"
            "## Technical Analysis\n\n"
            "- Market remains neutral.\n\n"
        )

    def test_writes_simplified_chinese_variant_when_translation_context_is_provided(self):
        translated_calls: list[tuple[str, ReportTranslationContext]] = []

        def fake_translate(markdown: str, context: ReportTranslationContext) -> str:
            translated_calls.append((markdown, context))
            return "# TSLA 中文研报\n\n## 执行决策\n\n继续持有。\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            manager = JobReportArtifactManager(
                temp_dir,
                markdown_translator=fake_translate,
                markdown_refiner=self._fake_refiner,
            )
            artifact = manager.ensure_markdown_report(
                job=self._job(),
                result=self._result(),
                translation_context=ReportTranslationContext(
                    provider="minimax",
                    model="MiniMax-M2.5",
                ),
            )

            zh_path = artifact.markdown_path.with_name("report-zh.md")
            self.assertTrue(artifact.markdown_path.is_file())
            self.assertTrue(artifact.html_path.is_file())
            self.assertTrue(artifact.raw_markdown_path.is_file())
            self.assertTrue(artifact.raw_html_path.is_file())
            self.assertEqual(artifact.markdown_path.name, "report-refined.md")
            self.assertEqual(artifact.html_path.name, "report-refined.html")
            self.assertIsNotNone(artifact.analysis_result_path)
            self.assertTrue(artifact.analysis_result_path is not None and artifact.analysis_result_path.is_file())
            self.assertTrue(artifact.manifest_path.is_file())
            self.assertTrue(zh_path.is_file())
            self.assertIn("# TSLA 中文研报", zh_path.read_text(encoding="utf-8"))
            manifest = json.loads(artifact.manifest_path.read_text(encoding="utf-8"))
            self.assertEqual(manifest["requestId"], "req-report-1")
            self.assertEqual(manifest["ticker"], "TSLA")
            self.assertIn("analysisResult", manifest["artifacts"])
            self.assertIn("refinedReportMarkdown", manifest["documents"])
            self.assertIn("refinedReportHtml", manifest["documents"])
            self.assertIn("translatedMarkdown", manifest["documents"])
            self.assertIn("translatedHtml", manifest["documents"])
            self.assertIn("## Executive Decision", artifact.markdown_path.read_text(encoding="utf-8"))
            self.assertEqual(len(translated_calls), 1)

    def test_skips_retranslation_when_english_report_is_unchanged(self):
        translate_count = 0

        def fake_translate(markdown: str, context: ReportTranslationContext) -> str:
            nonlocal translate_count
            translate_count += 1
            return "# TSLA 中文研报\n\n## 执行决策\n\n继续持有。\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            manager = JobReportArtifactManager(
                temp_dir,
                markdown_translator=fake_translate,
                markdown_refiner=self._fake_refiner,
            )
            translation_context = ReportTranslationContext(
                provider="minimax",
                model="MiniMax-M2.5",
            )

            manager.ensure_markdown_report(
                job=self._job(),
                result=self._result(),
                translation_context=translation_context,
            )
            manager.ensure_markdown_report(
                job=self._job(),
                result=self._result(),
                translation_context=translation_context,
            )

        self.assertEqual(translate_count, 1)

    def test_find_report_by_request_id_backfills_refined_artifacts_from_saved_result(self):
        def fake_translate(markdown: str, context: ReportTranslationContext) -> str:
            return "# TSLA 中文研报\n\n## 执行决策\n\n继续持有。\n"

        with tempfile.TemporaryDirectory() as temp_dir:
            bundle_dir = Path(temp_dir) / "jobs" / self._job().job_id
            bundle_dir.mkdir(parents=True, exist_ok=True)
            (bundle_dir / "report.md").write_text(
                "# TSLA Analysis Report\n\n- Request ID: req-report-1\n- Job ID: job-report-1\n",
                encoding="utf-8",
            )
            (bundle_dir / "analysis-result.json").write_text(
                json.dumps(self._result().model_dump(mode="json"), ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

            manager = JobReportArtifactManager(
                temp_dir,
                markdown_translator=fake_translate,
                markdown_refiner=self._fake_refiner,
            )
            artifact = manager.find_report_by_request_id("req-report-1")

            self.assertIsNotNone(artifact)
            self.assertEqual(artifact.markdown_path.name, "report-refined.md")
            self.assertTrue(artifact.markdown_path.is_file())
            self.assertTrue((artifact.bundle_dir / "report-zh.md").is_file())

    def test_raw_report_strips_think_blocks_before_llm_refinement(self):
        result = self._result()
        result.market_summary = "<think>Internal note\nShould not leak\n</think>\n\nConstructive market setup."
        result.reports.market = "<think>Internal note\nShould not leak\n</think>\n\nConstructive market setup."

        refiner_inputs: list[str] = []

        def capturing_refiner(raw_markdown: str, context: ReportTranslationContext) -> str:
            refiner_inputs.append(raw_markdown)
            return self._fake_refiner(raw_markdown, context)

        with tempfile.TemporaryDirectory() as temp_dir:
            manager = JobReportArtifactManager(temp_dir, markdown_refiner=capturing_refiner)
            artifact = manager.ensure_markdown_report(job=self._job(), result=result)
            raw_markdown = artifact.raw_markdown_path.read_text(encoding="utf-8")

        # Raw artifact strips think blocks but preserves the content after them
        self.assertNotIn("<think>", raw_markdown)
        self.assertNotIn("Should not leak", raw_markdown)
        self.assertIn("Constructive market setup.", raw_markdown)
        # The content passed to the LLM refiner is also think-clean
        self.assertEqual(len(refiner_inputs), 1)
        self.assertNotIn("<think>", refiner_inputs[0])
        self.assertNotIn("Should not leak", refiner_inputs[0])
        self.assertIn("Constructive market setup.", refiner_inputs[0])

    def test_llm_refiner_receives_complete_raw_content_with_tables_and_execution_plan(self):
        result = self._detailed_result()
        refiner_inputs: list[str] = []

        def capturing_refiner(raw_markdown: str, context: ReportTranslationContext) -> str:
            refiner_inputs.append(raw_markdown)
            return (
                "# TSLA Analysis Report\n\n"
                "[//]: # (refined-report:v3)\n\n"
                "## Executive Decision\n\n"
                "- Final action: BUY.\n\n"
                "## Technical Analysis\n\n"
                "| Level | Price | Note |\n"
                "| --- | --- | --- |\n"
                "| Support 1 | $121 | 20-day EMA |\n\n"
            )

        with tempfile.TemporaryDirectory() as temp_dir:
            manager = JobReportArtifactManager(temp_dir, markdown_refiner=capturing_refiner)
            artifact = manager.ensure_markdown_report(job=self._job(), result=result)
            refined_markdown = artifact.markdown_path.read_text(encoding="utf-8")

        # Refiner was called exactly once
        self.assertEqual(len(refiner_inputs), 1)
        # Raw content sent to the LLM contains all key tables, execution plan data, and sections
        raw_input = refiner_inputs[0]
        self.assertIn("| Level | Price | Note |", raw_input)  # support/resistance table
        self.assertIn("$124.80", raw_input)  # current price from metrics table
        self.assertIn("Entry: $121-$123", raw_input)  # execution plan
        self.assertIn("Oracle-Specific Developments", raw_input)  # news section heading
        self.assertIn("PE Ratio | 31.2x", raw_input)  # fundamentals table
        # Output has v3 marker and the refiner-generated content
        self.assertIn("[//]: # (refined-report:v3)", refined_markdown)
        self.assertIn("| Support 1 | $121 |", refined_markdown)

    def test_find_report_by_request_id_refreshes_stale_refined_artifact(self):
        def fake_translate(markdown: str, context: ReportTranslationContext) -> str:
            return "# TSLA 中文研报\n\n## 执行决策\n\n继续持有。\n"

        def fake_refine(raw_markdown: str, context: ReportTranslationContext) -> str:
            return (
                "# TSLA Analysis Report\n\n"
                "[//]: # (refined-report:v3)\n\n"
                "## Executive Decision\n\n"
                "- Stale artifact was successfully refreshed.\n"
            )

        with tempfile.TemporaryDirectory() as temp_dir:
            bundle_dir = Path(temp_dir) / "jobs" / self._job().job_id
            bundle_dir.mkdir(parents=True, exist_ok=True)
            (bundle_dir / "report.md").write_text(
                "# TSLA Analysis Report\n\n- Request ID: req-report-1\n- Job ID: job-report-1\n",
                encoding="utf-8",
            )
            (bundle_dir / "report-refined.md").write_text(
                "# TSLA Analysis Report\n\n## Market Report\n\n- <think>stale internal note\n",
                encoding="utf-8",
            )
            (bundle_dir / "analysis-result.json").write_text(
                json.dumps(self._result().model_dump(mode="json"), ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

            manager = JobReportArtifactManager(
                temp_dir,
                markdown_translator=fake_translate,
                markdown_refiner=fake_refine,
            )
            artifact = manager.find_report_by_request_id("req-report-1")
            refreshed_markdown = artifact.markdown_path.read_text(encoding="utf-8") if artifact is not None else ""

        self.assertIsNotNone(artifact)
        self.assertNotIn("<think>", refreshed_markdown)
        self.assertIn("[//]: # (refined-report:v3)", refreshed_markdown)
        self.assertIn("Stale artifact was successfully refreshed.", refreshed_markdown)

    def test_find_report_by_request_id_upgrades_v2_artifact_to_v3_llm_refinement(self):
        refine_count = 0

        def fake_refine(raw_markdown: str, context: ReportTranslationContext) -> str:
            nonlocal refine_count
            refine_count += 1
            return (
                "# TSLA Analysis Report\n\n"
                "[//]: # (refined-report:v3)\n\n"
                "## Executive Decision\n\n"
                "- Upgraded from v2 rule-based to v3 LLM refinement.\n"
            )

        result = self._detailed_result()
        with tempfile.TemporaryDirectory() as temp_dir:
            bundle_dir = Path(temp_dir) / "jobs" / self._job().job_id
            bundle_dir.mkdir(parents=True, exist_ok=True)
            (bundle_dir / "report.md").write_text(
                "# TSLA Analysis Report\n\n- Request ID: req-report-1\n- Job ID: job-report-1\n",
                encoding="utf-8",
            )
            # File has v2 (rule-based) marker but not v3 (LLM) — should trigger upgrade
            (bundle_dir / "report-refined.md").write_text(
                "# TSLA Analysis Report\n\n[//]: # (refined-report:v2)\n\n## Executive Decision\n\n- Old rule-based summary.\n",
                encoding="utf-8",
            )
            (bundle_dir / "analysis-result.json").write_text(
                json.dumps(result.model_dump(mode="json"), ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

            manager = JobReportArtifactManager(temp_dir, markdown_refiner=fake_refine)
            artifact = manager.find_report_by_request_id("req-report-1")
            refreshed_markdown = artifact.markdown_path.read_text(encoding="utf-8") if artifact is not None else ""

        self.assertIsNotNone(artifact)
        self.assertEqual(refine_count, 1)  # LLM refinement was triggered for upgrade
        self.assertIn("[//]: # (refined-report:v3)", refreshed_markdown)
        self.assertIn("Upgraded from v2 rule-based to v3 LLM refinement.", refreshed_markdown)
        self.assertNotIn("Old rule-based summary.", refreshed_markdown)

    def test_falls_back_to_rule_based_when_llm_refiner_raises(self):
        def broken_refiner(raw_markdown: str, context: ReportTranslationContext) -> str:
            raise RuntimeError("LLM quota exceeded")

        with tempfile.TemporaryDirectory() as temp_dir:
            manager = JobReportArtifactManager(temp_dir, markdown_refiner=broken_refiner)
            artifact = manager.ensure_markdown_report(job=self._job(), result=self._result())
            refined_markdown = artifact.markdown_path.read_text(encoding="utf-8")
            self.assertTrue(artifact.markdown_path.is_file())

        # Falls back to rule-based renderer with v2 marker
        self.assertIn("[//]: # (refined-report:v2)", refined_markdown)
        self.assertIn("## Executive Decision", refined_markdown)

    def test_render_markdown_document_html_uses_cjk_lang_and_fonts(self):
        html = render_markdown_document_html(
            title="TSLA 中文研报",
            markdown="# 执行决策\n\n继续观察。\n",
            raw_markdown_uri="/jobs/by-request/req-report-1/report?format=markdown",
            lead="用于视频截图和离线查阅。",
        )

        self.assertIn('lang="zh-CN"', html)
        self.assertIn("fonts.googleapis.com", html)
        self.assertIn("Noto Sans SC", html)