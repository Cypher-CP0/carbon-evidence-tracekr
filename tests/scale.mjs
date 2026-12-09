/** Deterministic synthetic corpus. Measures the local handler and SQLite, excluding HTTP and uploads. */
import { performance } from "node:perf_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { localEnv } from "../server/local.mjs";
import { documentRows, handle } from "../server/app.mjs";

const dir = await mkdtemp(join(tmpdir(), "carbon-scale-"));
const env = await localEnv(dir);
try {
  const projects = 10,
    reports = 100,
    pages = 10,
    samples = [];
  for (let i = 0; i < projects; i++) {
    const project = "scale-" + i;
    env.DB.prepare("INSERT INTO projects VALUES(?,?)")
      .bind(project, "Project " + i)
      .run();
    for (let j = 0; j < reports; j++) {
      const key = project + "-report-" + j;
      const d = {
        id: key,
        project_id: project,
        title: "Report " + j,
        version: 1,
        digest: key,
        mime: "text/plain",
      };
      const bodies = Array.from(
        { length: pages },
        (_, p) =>
          "Field monitoring station " +
          j +
          " page " +
          p +
          " observation tag" +
          j +
          "p" +
          p,
      );
      env.DB.batch(documentRows(env.DB, d, bodies));
    }
  }
  for (let i = 0; i < 200; i++) {
    const project = "scale-" + (i % projects),
      number = i % reports,
      page = i % pages;
    const req = new Request(
      "http://localhost/api/projects/" +
        project +
        "/search?q=tag" +
        number +
        "p" +
        page,
    );
    const start = performance.now();
    const res = await handle(req, env),
      result = await res.json();
    assert.equal(res.status, 200);
    assert.equal(result.items[0]?.doc_id, project + "-report-" + number);
    assert.equal(result.items[0].page, page + 1);
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        projects,
        reports: projects * reports,
        indexed_pages: projects * reports * pages,
        exact_queries: samples.length,
        median_ms: +samples[99].toFixed(2),
        p95_ms: +samples[189].toFixed(2),
      },
      null,
      2,
    ),
  );
} finally {
  env.close();
  await rm(dir, { recursive: true, force: true });
}
