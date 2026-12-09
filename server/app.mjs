import { extractText, getDocumentProxy } from "unpdf";

const MAX_FILE = 2 * 1024 * 1024;
const PAGE_SIZE = 25;
export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const reject = (status, message) => {
  throw new Problem(status, message);
};
const json = (value, status = 200) =>
  Response.json(value, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const stmt = (db, sql, ...args) => db.prepare(sql).bind(...args);
const first = (db, sql, ...args) => stmt(db, sql, ...args).first();
const list = async (db, sql, ...args) =>
  (await stmt(db, sql, ...args).all()).results;
const id = () => crypto.randomUUID();
const scope = (project) => "project" + project.replace(/[^a-zA-Z0-9]/g, "");
function field(value, name, max) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max)
    reject(400, name + " must contain 1–" + max + " characters.");
  return value.trim();
}
async function boundedBody(request, max) {
  if (Number(request.headers.get("Content-Length")) > max)
    reject(413, "Upload exceeds the size limit.");
  const reader = request.body?.getReader();
  if (!reader) reject(400, "Request body is required.");
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      reject(413, "Upload exceeds the size limit.");
    }
    chunks.push(value);
  }
  return new Blob(chunks, { type: request.headers.get("Content-Type") || "" });
}
async function payload(request) {
  const blob = await boundedBody(request, 16384);
  try {
    const obj = JSON.parse(await blob.text());
    if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
  } catch {}
  reject(400, "Expected a JSON object.");
}
export async function digest(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}
export function documentRows(db, d, pages) {
  return [
    stmt(
      db,
      "INSERT INTO documents(id,project_id,title,version,digest,mime,pages) VALUES(?,?,?,?,?,?,?)",
      d.id,
      d.project_id,
      d.title,
      d.version,
      d.digest,
      d.mime,
      pages.length,
    ),
    ...pages.map((body, i) =>
      stmt(
        db,
        "INSERT INTO pages(doc_id,page,body,scope) VALUES(?,?,?,?)",
        d.id,
        i + 1,
        body,
        scope(d.project_id),
      ),
    ),
  ];
}
async function parsePages(bytes, mime) {
  let result;
  if (mime === "text/plain") {
    try {
      result = new TextDecoder("utf-8", { fatal: true })
        .decode(bytes)
        .split("\f");
    } catch {
      reject(422, "Text reports must use UTF-8 encoding.");
    }
  } else {
    let pdf;
    try {
      pdf = await getDocumentProxy(bytes.slice(), {
        isEvalSupported: false,
        maxImageSize: 2097152,
        useSystemFonts: false,
      });
      if (pdf.numPages > 40)
        reject(413, "A report may contain up to 40 pages.");
      result = [];
      for (let page = 1; page <= pdf.numPages; page++) {
        const { text } = await extractText(pdf, { pages: [page] });
        result.push(text[0] || "");
      }
    } catch (e) {
      if (e instanceof Problem) throw e;
      reject(
        422,
        "Could not read this PDF. Upload an unlocked, text-based PDF.",
      );
    } finally {
      if (pdf) await pdf.loadingTask.destroy();
    }
  }
  if (result.length > 40 || result.some((p) => p.length > 40000))
    reject(413, "Use at most 40 pages and 40,000 characters per page.");
  if (result.some((p) => p.includes("\0")))
    reject(422, "Upload a text report or a text-based PDF.");
  if (!result.some((p) => p.trim()))
    reject(
      422,
      "No searchable text found. Apply OCR before uploading a scanned report.",
    );
  return result.map((p) => p.trim());
}
async function upload(request, env, project) {
  const blob = await boundedBody(request, MAX_FILE + 16384);
  let form;
  try {
    // Blob normalizes its MIME type to lowercase, but multipart boundaries are case-sensitive.
    form = await new Response(blob, {
      headers: { "Content-Type": request.headers.get("Content-Type") || "" },
    }).formData();
  } catch {
    reject(400, "Expected a multipart file upload.");
  }
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function")
    reject(400, "Choose a report file.");
  if (file.size > MAX_FILE) reject(413, "The file must be at most 2 MiB.");
  const mime = /\.pdf$/i.test(file.name)
    ? "application/pdf"
    : /\.txt$/i.test(file.name)
      ? "text/plain"
      : null;
  if (!mime) reject(415, "Choose a .pdf or .txt report.");
  const title = field(form.get("title"), "Report title", 120);
  const expected = Number(form.get("expected_version") || 0);
  if (!Number.isSafeInteger(expected) || expected < 0)
    reject(400, "Invalid expected version.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = await digest(bytes);
  const duplicate = await first(
    env.DB,
    "SELECT id,title,version FROM documents WHERE project_id=? AND digest=?",
    project,
    hash,
  );
  if (duplicate)
    reject(
      409,
      "These bytes already exist in " +
        duplicate.title +
        " v" +
        duplicate.version +
        ".",
    );
  const latest = await first(
    env.DB,
    "SELECT MAX(version) AS v FROM documents WHERE project_id=? AND title=?",
    project,
    title,
  );
  if (expected !== (latest.v || 0))
    reject(409, "Report version changed. Refresh before uploading.");
  const pages = await parsePages(bytes, mime);
  const d = {
    id: id(),
    project_id: project,
    title,
    version: expected + 1,
    digest: hash,
    mime,
  };
  await env.BUCKET.put("reports/" + hash, bytes);
  await env.DB.batch(documentRows(env.DB, d, pages));
  return json(
    { id: d.id, title, version: d.version, pages: pages.length },
    201,
  );
}
async function citation(db, project, doc, page) {
  if (!doc && (page === null || page === undefined || page === ""))
    return [null, null];
  if (typeof doc !== "string" || !Number.isInteger(page) || page < 1)
    reject(400, "Choose a document and valid page.");
  if (
    !(await first(
      db,
      "SELECT id FROM documents WHERE id=? AND project_id=? AND pages>=?",
      doc,
      project,
      page,
    ))
  )
    reject(400, "The cited page must belong to this project.");
  return [doc, page];
}
const revisionJoin =
  " JOIN reviews r ON r.claim_id=c.id AND r.revision=(SELECT MAX(x.revision) FROM reviews x WHERE x.claim_id=c.id) ";
function pageOf(rows, key = "id") {
  return {
    items: rows.slice(0, PAGE_SIZE),
    next: rows.length > PAGE_SIZE ? String(rows[PAGE_SIZE - 1][key]) : null,
  };
}
async function route(request, env, url) {
  const db = env.DB,
    method = request.method,
    parts = url.pathname.split("/").filter(Boolean);
  const [, resource, key, action, pageParam] = parts;
  const cursor = url.searchParams.get("cursor") || "";
  if (cursor.length > 120) reject(400, "Invalid cursor.");
  if (
    method === "POST" &&
    request.headers.get("Origin") &&
    request.headers.get("Origin") !== url.origin
  )
    reject(403, "Cross-origin changes are disabled.");
  if (resource === "projects" && !key) {
    if (method === "GET")
      return json({
        items: await list(db, "SELECT id,name FROM projects ORDER BY name"),
      });
    if (method === "POST") {
      const name = field((await payload(request)).name, "Project name", 100),
        project = id();
      await stmt(
        db,
        "INSERT INTO projects(id,name) VALUES (?,?)",
        project,
        name,
      ).run();
      return json({ id: project, name }, 201);
    }
  }
  if (resource === "projects" && key) {
    if (!(await first(db, "SELECT id FROM projects WHERE id=?", key)))
      reject(404, "Project not found.");
    if (action === "documents") {
      if (method === "POST") return upload(request, env, key);
      if (method === "GET")
        return json(
          pageOf(
            await list(
              db,
              "SELECT id,title,version,pages,created_at FROM documents WHERE project_id=? AND id>? ORDER BY id LIMIT ?",
              key,
              cursor,
              PAGE_SIZE + 1,
            ),
          ),
        );
    }
    if (action === "search" && method === "GET") {
      const query = field(url.searchParams.get("q"), "Search query", 240);
      const terms = [...new Set(query.match(/[\p{L}\p{N}]+/gu) || [])].slice(
        0,
        16,
      );
      if (!terms.length) return json({ items: [] });
      const expression =
        'scope:"' +
        scope(key) +
        '" AND body:(' +
        terms.map((t) => '"' + t + '"').join(" OR ") +
        ")";
      const rows = await list(
        db,
        "SELECT d.id AS doc_id,d.title,d.version,p.page,snippet(page_search,1,'','',' … ',36) AS excerpt FROM page_search JOIN pages p ON p.id=page_search.rowid JOIN documents d ON d.id=p.doc_id WHERE page_search MATCH ? AND d.project_id=? ORDER BY rank,p.id LIMIT 15",
        expression,
        key,
      );
      return json({ items: rows });
    }
    if (action === "claims") {
      if (method === "GET")
        return json(
          pageOf(
            await list(
              db,
              "SELECT c.id,c.statement,c.created_at,r.status,r.revision,r.doc_id,r.page,r.note FROM claims c" +
                revisionJoin +
                " WHERE c.project_id=? AND c.id>? ORDER BY c.id LIMIT ?",
              key,
              cursor,
              PAGE_SIZE + 1,
            ),
          ),
        );
      if (method === "POST") {
        const data = await payload(request),
          statement = field(data.statement, "Claim", 1500),
          claim = id();
        const [doc, page] = await citation(db, key, data.doc_id, data.page);
        await db.batch([
          stmt(
            db,
            "INSERT INTO claims(id,project_id,statement) VALUES(?,?,?)",
            claim,
            key,
            statement,
          ),
          stmt(
            db,
            "INSERT INTO reviews(claim_id,revision,status,doc_id,page,note,actor) VALUES(?,1,'pending',?,?,'','Workspace owner')",
            claim,
            doc,
            page,
          ),
        ]);
        return json({ id: claim, revision: 1 }, 201);
      }
    }
  }
  if (resource === "claims" && key) {
    const c = await first(
      db,
      "SELECT c.project_id,r.* FROM claims c" + revisionJoin + " WHERE c.id=?",
      key,
    );
    if (!c) reject(404, "Claim not found.");
    if (!action && method === "GET")
      return json(
        await first(
          db,
          "SELECT c.id,c.statement,c.created_at,r.status,r.revision,r.doc_id,r.page,r.note FROM claims c" +
            revisionJoin +
            " WHERE c.id=?",
          key,
        ),
      );
    if (action === "history" && method === "GET") {
      const after = cursor ? Number(cursor) : Number.MAX_SAFE_INTEGER;
      return json(
        pageOf(
          await list(
            db,
            "SELECT revision,status,doc_id,page,note,actor,created_at FROM reviews WHERE claim_id=? AND revision<? ORDER BY revision DESC LIMIT ?",
            key,
            after,
            PAGE_SIZE + 1,
          ),
          "revision",
        ),
      );
    }
    if (action === "reviews" && method === "POST") {
      const data = await payload(request);
      if (data.revision !== c.revision)
        reject(
          409,
          "Another review was saved. Refresh to see the latest decision.",
        );
      if (!["approved", "flagged"].includes(data.status))
        reject(400, "Choose approved or flagged.");
      const note = field(data.note, "Review note", 2000);
      const [doc, page] = await citation(
        db,
        c.project_id,
        data.doc_id,
        data.page,
      );
      if (data.status === "approved" && !doc)
        reject(400, "Approval requires a source page.");
      await stmt(
        db,
        "INSERT INTO reviews(claim_id,revision,status,doc_id,page,note,actor) VALUES(?,?,?,?,?,?,?)",
        key,
        c.revision + 1,
        data.status,
        doc,
        page,
        note,
        "Workspace owner",
      ).run();
      return json({ id: key, revision: c.revision + 1 }, 201);
    }
  }
  if (resource === "documents" && key && method === "GET") {
    if (!action) {
      const doc = await first(
        db,
        "SELECT id,title,version,pages,created_at FROM documents WHERE id=?",
        key,
      );
      if (!doc) reject(404, "Document not found.");
      return json(doc);
    }
    if (action === "pages") {
      const row = await first(
        db,
        "SELECT body,page FROM pages WHERE doc_id=? AND page=?",
        key,
        Number(pageParam),
      );
      if (!row) reject(404, "Page not found.");
      return json(row);
    }
    if (action === "file") {
      const d = await first(
        db,
        "SELECT title,mime,digest FROM documents WHERE id=?",
        key,
      );
      if (!d) reject(404, "Document not found.");
      const obj = await env.BUCKET.get("reports/" + d.digest);
      if (!obj) reject(503, "Original temporarily unavailable.");
      return new Response(obj.body, {
        headers: {
          "Content-Type": d.mime,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, no-store",
          "Content-Disposition":
            "attachment; filename*=UTF-8''" +
            encodeURIComponent(
              d.title + (d.mime === "text/plain" ? ".txt" : ".pdf"),
            ),
        },
      });
    }
  }
  reject(404, "Route not found.");
}
export async function handle(request, env) {
  try {
    return await route(request, env, new URL(request.url));
  } catch (e) {
    if (e instanceof Problem) return json({ error: e.message }, e.status);
    if (
      /unique constraint|constraint_unique|constraint_primarykey/i.test(
        String(e) + " " + String(e.cause),
      )
    )
      return json(
        {
          error:
            "A matching record or newer revision exists. Refresh and try again.",
        },
        409,
      );
    console.error("Request failed", e.message);
    return json({ error: "Could not complete the request." }, 500);
  }
}
