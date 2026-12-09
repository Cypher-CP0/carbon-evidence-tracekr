import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import {
  mkdir,
  readFile,
  writeFile,
  readdir,
  rename,
  unlink,
} from "node:fs/promises";
import { join, resolve, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "./app.mjs";
import { seed } from "./seed.mjs";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};
export async function localEnv(directory) {
  await mkdir(join(directory, "reports"), { recursive: true });
  const database = new DatabaseSync(join(directory, "metadata.sqlite"));
  database.exec(
    "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
  );
  database.exec("CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)");
  for (const name of (await readdir(join(root, "drizzle"))).sort()) {
    const migration = await readFile(join(root, "drizzle", name), "utf8");
    database.exec("BEGIN IMMEDIATE");
    try {
      if (
        !database.prepare("SELECT 1 FROM migrations WHERE name=?").get(name)
      ) {
        database.exec(migration);
        database.prepare("INSERT INTO migrations VALUES(?)").run(name);
      }
      database.exec("COMMIT");
    } catch (e) {
      database.exec("ROLLBACK");
      throw e;
    }
  }
  const DB = {
    prepare(sql) {
      const bound = (args = []) => ({
        bind: (...values) => bound(values),
        first: () => database.prepare(sql).get(...args),
        all: () => ({ results: database.prepare(sql).all(...args) }),
        run: () => database.prepare(sql).run(...args),
      });
      return bound();
    },
    batch(statements) {
      database.exec("BEGIN IMMEDIATE");
      try {
        const rows = statements.map((s) => s.run());
        database.exec("COMMIT");
        return rows;
      } catch (e) {
        database.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const BUCKET = {
    async put(key, bytes) {
      const path = join(directory, key),
        tmp = path + "." + crypto.randomUUID() + ".tmp";
      await writeFile(tmp, bytes);
      try {
        await rename(tmp, path);
      } catch (e) {
        await unlink(tmp).catch(() => {});
        throw e;
      }
    },
    async get(key) {
      try {
        return { body: await readFile(join(directory, key)) };
      } catch (e) {
        if (e.code === "ENOENT") return null;
        throw e;
      }
    },
  };
  return { DB, BUCKET, close: () => database.close() };
}
export async function loadReports() {
  const base = join(root, "examples", "reports"),
    reports = {};
  for (const f of await readdir(base))
    reports[basename(f, ".txt")] = await readFile(join(base, f), "utf8");
  return reports;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const env = await localEnv(process.env.DATA_DIR || join(root, ".data"));
  await seed(env, await loadReports());
  const server = createServer(async (req, res) => {
    try {
      const origin = "http://" + req.headers.host,
        url = new URL(req.url, origin);
      if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
        res.writeHead(403);
        res.end();
        return;
      }
      let response;
      if (url.pathname.startsWith("/api/")) {
        const init = { method: req.method, headers: req.headers };
        if (!["GET", "HEAD"].includes(req.method)) {
          init.body = Readable.toWeb(req);
          init.duplex = "half";
        }
        response = await handle(new Request(url, init), env);
      } else {
        const name =
          url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        if (!/^[\w.-]+$/.test(name) || !mimeTypes[extname(name)]) {
          res.writeHead(404);
          res.end();
          return;
        }
        try {
          response = new Response(await readFile(join(root, "public", name)), {
            headers: { "Content-Type": mimeTypes[extname(name)] },
          });
        } catch {
          response = new Response("Not found", { status: 404 });
        }
      }
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body).pipe(res);
      else res.end();
    } catch (e) {
      console.error(e.message);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  server.listen(Number(process.env.PORT || 8000), "127.0.0.1", () =>
    console.log("Carbon Evidence at http://127.0.0.1:" + server.address().port),
  );
}
