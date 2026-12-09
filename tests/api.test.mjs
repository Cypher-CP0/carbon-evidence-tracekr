import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localEnv, loadReports } from "../server/local.mjs";
import { seed } from "../server/seed.mjs";
import { handle } from "../server/app.mjs";

let env, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "carbon-test-"));
  env = await localEnv(dir);
  await seed(env, await loadReports());
});
after(async () => {
  env.close();
  await rm(dir, { recursive: true, force: true });
});
const path = "/projects/delta-rice-pilot";
function request(url, data) {
  const options =
    data === undefined
      ? {}
      : data instanceof FormData
        ? { method: "POST", body: data }
        : {
            method: "POST",
            body: JSON.stringify(data),
            headers: { "Content-Type": "application/json" },
          };
  return handle(new Request("http://localhost/api" + url, options), env);
}
async function value(url, data, status = 200) {
  const res = await request(url, data),
    obj = await res.json();
  assert.equal(res.status, status, JSON.stringify(obj));
  return obj;
}
function upload(title, content, version = 0, name = "field.txt") {
  const form = new FormData();
  form.set("file", new Blob([content]), name);
  form.set("title", title);
  form.set("expected_version", String(version));
  return form;
}
test("seed retries preserve claims and exact field readings", async () => {
  await seed(env, await loadReports());
  const { items } = await value(path + "/claims");
  assert.equal(items.length, 2);
  assert.match(
    (await value("/documents/demo-field-monitoring-log/pages/2")).body,
    /16 cm/,
  );
});
test("mixed-case browser multipart boundaries survive body size checks", async () => {
  const boundary = "----WebKitFormBoundaryAbCdEf";
  const body = [
    "--" + boundary,
    'Content-Disposition: form-data; name="title"',
    "",
    "Browser upload",
    "--" + boundary,
    'Content-Disposition: form-data; name="file"; filename="report.txt"',
    "Content-Type: text/plain",
    "",
    "A browser report",
    "--" + boundary + "--",
    "",
  ].join("\r\n");
  const result = await handle(
    new Request("http://localhost/api" + path + "/documents", {
      method: "POST",
      body,
      headers: { "Content-Type": "multipart/form-data; boundary=" + boundary },
    }),
    env,
  );
  assert.equal(result.status, 201);
});
test("lexical search, empty search and strict project isolation", async () => {
  const hits = await value(path + "/search?q=footbridge");
  assert.equal(hits.items[0].page, 3);
  const project = await value("/projects", { name: "Isolation" }, 201);
  assert.equal(
    (await value("/projects/" + project.id + "/search?q=footbridge")).items
      .length,
    0,
  );
  assert.equal((await value(path + "/search?q=!!!")).items.length, 0);
  await value(
    "/projects/" + project.id + "/claims",
    {
      statement: "Cross-project citation",
      doc_id: "demo-field-monitoring-log",
      page: 1,
    },
    400,
  );
});
test("version pinning, binary originals and deduplication", async () => {
  const d = await value(
    path + "/documents",
    upload("Water logs", "first\fform two"),
    201,
  );
  const d2 = await value(
    path + "/documents",
    upload("Water logs", "second edition", 1),
    201,
  );
  assert.equal(d2.version, 2);
  assert.equal(
    (await value("/documents/" + d.id + "/pages/2")).body,
    "form two",
  );
  assert.equal(
    await (await request("/documents/" + d.id + "/file")).text(),
    "first\fform two",
  );
  await value(
    path + "/documents",
    upload("Different title", "second edition"),
    409,
  );
  await value(
    path + "/documents",
    upload("Water logs", "out of order", 0),
    409,
  );
});
test("simultaneous uploads cannot publish the same next version twice", async () => {
  const results = await Promise.all(
    ["alpha", "bravo"].map((x) =>
      request(path + "/documents", upload("Race test", x)),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
});
test("approvals require valid citations and preserve conflicting reviews", async () => {
  const claim = await value(
    path + "/claims",
    { statement: "Verify plot A03 reading" },
    201,
  );
  const body = {
    status: "approved",
    revision: 1,
    note: "Matched the signed field entry.",
  };
  await value("/claims/" + claim.id + "/reviews", body, 400);
  await value(
    "/claims/" + claim.id + "/reviews",
    { ...body, doc_id: "demo-field-monitoring-log", page: 45 },
    400,
  );
  const record = { ...body, doc_id: "demo-field-monitoring-log", page: 2 };
  const pair = await Promise.all([
    request("/claims/" + claim.id + "/reviews", record),
    request("/claims/" + claim.id + "/reviews", record),
  ]);
  assert.deepEqual(pair.map((r) => r.status).sort(), [201, 409]);
  const history = await value("/claims/" + claim.id + "/history");
  assert.equal(history.items.length, 2);
  assert.equal(history.items[0].page, 2);
  assert.equal(history.items[1].status, "pending");
  const latest = await value("/claims/" + claim.id);
  assert.equal(latest.revision, 2);
});
test("malformed, image-only equivalent, oversized and unsupported files", async () => {
  for (const [data, status] of [
    [upload("X", "junk", 0, "bad.pdf"), 422],
    [upload("X", " ", 0, "blank.txt"), 422],
    [upload("X", "xx", 0, "image.jpg"), 415],
    [upload("X", "p\f".repeat(41)), 413],
    [upload("X", new Uint8Array(2100000)), 413],
  ]) {
    await value(path + "/documents", data, status);
  }
});
function samplePdf() {
  const text = "BT /F1 14 Tf 40 100 Td (Delta water reading) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + text.length + " >>\nstream\n" + text + "\nendstream",
  ];
  let doc = "%PDF-1.4\n",
    offsets = [0];
  objects.forEach((o, i) => {
    offsets.push(doc.length);
    doc += i + 1 + " 0 obj\n" + o + "\nendobj\n";
  });
  const xref = doc.length;
  return (
    doc +
    "xref\n0 6\n0000000000 65535 f \n" +
    offsets
      .slice(1)
      .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
      .join("") +
    "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" +
    xref +
    "\n%%EOF"
  );
}
test("text PDF preserves a searchable page and original bytes", async () => {
  const pdf = samplePdf(),
    doc = await value(
      path + "/documents",
      upload("Survey PDF", pdf, 0, "survey.pdf"),
      201,
    );
  assert.match(
    (await value("/documents/" + doc.id + "/pages/1")).body,
    /Delta water reading/,
  );
  assert.equal(
    await (await request("/documents/" + doc.id + "/file")).text(),
    pdf,
  );
});
test("keyset pagination returns every claim once", async () => {
  const project = await value("/projects", { name: "Pagination" }, 201),
    url = "/projects/" + project.id + "/claims";
  for (let i = 0; i < 28; i++)
    await value(url, { statement: "Claim " + i }, 201);
  const a = await value(url),
    b = await value(url + "?cursor=" + a.next);
  assert.equal(new Set([...a.items, ...b.items].map((c) => c.id)).size, 28);
  assert.equal(b.next, null);
});
