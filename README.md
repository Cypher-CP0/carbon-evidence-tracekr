# Carbon Evidence

Carbon Evidence is a single-owner web app for reviewing claims against field reports. Each decision records the exact report version, page and review note. The sample project follows a fictional rice pilot and includes a corrected field reading and a claim that lacks supporting evidence.

![Reviewing the original observation and its decision history](docs/review.png)

## Run locally

Use Node.js 24. After cloning the repository, run these commands from its root.

```sh
npm ci
npm start
```

Open [the local workspace](http://127.0.0.1:8000). The first launch loads four synthetic reports into **Delta Rice Pilot**. Open the A03 claim and follow its citation to page 2. Search the library for **footbridge** to find the record explaining a missing reading. To try versioning, upload a changed copy of the field report under its original title. Existing citations still open the edition used for the decision.

The local server binds to loopback. Set `DATA_DIR` to choose the storage directory and `PORT` to change the port. Reports and review decisions persist across restarts. Uploads accept UTF-8 text or text-based PDFs up to 2 MiB and 40 pages. A form feed separates text pages. Image-only documents require OCR before upload.

## System design

```mermaid
flowchart LR
  UI[Browser] --> API[Stateless request handler]
  API --> Parser[Bounded page extraction]
  Parser --> Objects[Content-addressed original files]
  Parser --> DB[Metadata and review database]
  DB --> FTS[FTS5 page index]
  API --> DB
  API --> Objects
```

- **Storage.** The local implementation uses SQLite in WAL mode and filesystem objects. The Worker implementation uses D1 and R2 bindings. Both run the same request handler and SQL schema. Original bytes are keyed by SHA-256. A database uniqueness constraint prevents duplicate submissions within a project.
- **Ingestion.** The handler checks size and version, extracts text by page, durably writes the original, and commits the report and all indexed pages in one transaction. Repeated writes of identical bytes use the same object key. A failed metadata transaction can leave an unreferenced object. It cannot expose a partially indexed report. Long-lived deployments should reclaim unreferenced objects after a grace period.
- **Search.** Project-scoped FTS5 queries rank pages with BM25 and return versioned citations. Search covers historical versions. Claim, document and decision-history lists use keyset pagination.
- **Review integrity.** A composite foreign key pins citations to a specific document and page. Approvals require a citation. Each decision inserts a new revision. Concurrent writes based on the same prior revision yield one success and one conflict. Application routes provide no history-overwrite operation.
- **Capacity limits.** The hosted request layer can scale independently of file storage. A single metadata database serializes writes, and PDF extraction runs in the upload request. For sustained concurrent ingestion or larger PDFs, the next design step is an upload queue with isolated extraction workers. The single-owner edition uses an owner-private hosting boundary. A shared deployment needs authenticated users, project access controls and reviewer identities.

## Verification

```sh
npm test
npm run build
node tests/scale.mjs
# With the local application running in another terminal
python tests/benchmark.py --repeats 3
```

The API tests cover PDF extraction, original-byte recovery, duplicate and racing uploads, stale reviews, project-scoped citations and pagination. The build bundles the private Worker and its frontend. The local application runs directly from source.

| Measurement | Local result | Scope |
| --- | --- | --- |
| Correct citation among first three results | 20 of 20 | Labeled searches over 12 synthetic pages |
| Empty results for out-of-corpus controls | 4 of 4 | Four keyword queries with absent terms |
| Indexed-corpus check | 200 of 200 exact-page lookups | 10 projects, 1,000 reports, 10,000 synthetic pages |

The larger test uses sequential, warm-cache exact-term requests through the local handler. It excludes HTTP, PDF parsing and object writes. These measurements describe the included fixtures. See the [evaluation protocol](examples/README.md) and [scale test](tests/scale.mjs) to reproduce them.

## Source layout

- `public/` contains the browser interface.
- `server/app.mjs` implements ingestion, retrieval and review routes. `server/local.mjs` and `server/worker.mjs` provide the two runtime adapters.
- `drizzle/` contains the ordered SQL migrations.
- `examples/` and `tests/` contain the demo corpus, relevance labels and executable checks.
