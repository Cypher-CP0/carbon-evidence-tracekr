"""Evaluate lexical page retrieval against the synthetic Delta Rice Pilot workspace."""

import argparse
import json
import math
import statistics
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import urlopen


FIXTURE = Path(__file__).resolve().parents[1] / "examples" / "queries.json"


def read_json(url):
    with urlopen(url, timeout=15) as response:
        return json.load(response)


def evaluate(base, project, cases, repeats):
    projects = read_json(base + "/api/projects")["items"]
    matches = [item for item in projects if item["name"] == project]
    if len(matches) != 1:
        raise ValueError(f"Expected one project named {project!r}, found {len(matches)}.")
    project_id = quote(str(matches[0]["id"]), safe="")
    endpoint = f"{base}/api/projects/{project_id}/search?"
    hits = empty = 0
    latencies = []
    failures = []
    answerable = sum(case["title"] is not None for case in cases)
    for run in range(repeats):
        for case in cases:
            started = time.perf_counter()
            results = read_json(endpoint + urlencode({"q": case["query"]}))["items"]
            latencies.append((time.perf_counter() - started) * 1000)
            if run:
                continue
            if case["title"] is None:
                correct = not results
                empty += int(correct)
            else:
                correct = any(
                    row["title"] == case["title"] and row["page"] == case["page"]
                    for row in results[:3]
                )
                hits += int(correct)
            if not correct:
                failures.append({
                    **case,
                    "returned_top_3": [[r["title"], r["page"]] for r in results[:3]],
                })
    ordered = sorted(latencies)
    return {
        "project": project,
        "answerable_queries": answerable,
        "hit_at_3_count": hits,
        "hit_at_3": round(hits / answerable, 4),
        "unanswerable_queries": len(cases) - answerable,
        "no_result_count": empty,
        "no_result_rate": round(empty / (len(cases) - answerable), 4),
        "timed_requests": len(latencies),
        "median_ms": round(statistics.median(latencies), 2),
        "p95_ms": round(ordered[math.ceil(0.95 * len(ordered)) - 1], 2),
        "failures": failures,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--project", default="Delta Rice Pilot")
    parser.add_argument("--repeats", type=int, default=1,
                        help="Include additional sequential runs in latency measurements.")
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("--repeats must be positive")
    cases = json.loads(FIXTURE.read_text(encoding="utf-8"))
    try:
        report = evaluate(args.base_url.rstrip("/"), args.project, cases, args.repeats)
    except (HTTPError, URLError, OSError, ValueError, KeyError) as error:
        parser.exit(2, f"Benchmark could not complete: {error}\n")
    print(json.dumps(report, indent=2))
    return int(bool(report["failures"]))


if __name__ == "__main__":
    raise SystemExit(main())
