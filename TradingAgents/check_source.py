import inspect
from tradingagents.reports import runtime

lines = [l for l in inspect.getsource(runtime.JobReportArtifactManager.ensure_markdown_report).split("\n") if "refinement failed" in l]
print("SOURCE LINES:", lines)
print("MODULE FILE:", runtime.__file__)
