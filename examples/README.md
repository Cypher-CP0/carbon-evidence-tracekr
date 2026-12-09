# Delta Rice Pilot

The four reports in `reports/` describe a fictional rice monitoring pilot. All measurements, identifiers, people and dates are invented. The examples illustrate evidence review and contain no estimate of carbon savings or credit issuance.

Each UTF-8 text file contains three pages separated by a form feed (U+000C). The filename without its extension is its document title. For a manual review, open **Field monitoring log**, page 2, and compare the A03 depth claim with the original observation and unit correction.

## Reproduce the search evaluation

Start the application with its seeded demo project, then run the following from the repository root. Set `--base-url` to the address of your running server.

```sh
python tests/benchmark.py --base-url http://127.0.0.1:8000 --repeats 3
```

`queries.json` contains 20 answerable keyword searches and four out-of-corpus control queries. Each answerable query has one labeled report and page. A hit means that exact pair appeared among the first three results. For the four controls, the metric counts empty result lists. Misses include the returned citations for inspection.

The runner measures client-observed HTTP time, including JSON decoding. It reports the median and nearest-rank 95th percentile across sequential requests. The first pass supplies relevance scores, and repeats contribute latency samples. It exits with status 1 on a retrieval miss and status 2 if the evaluation cannot complete.

The fixtures were authored alongside the example reports. The scores describe lexical retrieval on this small synthetic corpus. Production capacity, natural-language answer quality and performance on independent field documents need separate evaluation. Use a fresh demo workspace for reproducible results because additional documents or revisions can change the ranking.
