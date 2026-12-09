CREATE TABLE projects (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
--> statement-breakpoint
CREATE TABLE documents (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
 title TEXT NOT NULL COLLATE NOCASE, version INTEGER NOT NULL CHECK(version > 0),
 digest TEXT NOT NULL, mime TEXT NOT NULL, pages INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(project_id,title,version), UNIQUE(project_id,digest)
);
--> statement-breakpoint
CREATE INDEX documents_listing ON documents(project_id,id);
--> statement-breakpoint
CREATE TABLE pages (
 id INTEGER PRIMARY KEY, doc_id TEXT NOT NULL REFERENCES documents(id),
 page INTEGER NOT NULL, body TEXT NOT NULL, scope TEXT NOT NULL, UNIQUE(doc_id,page)
);
--> statement-breakpoint
CREATE VIRTUAL TABLE page_search USING fts5(scope,body,content='pages',content_rowid='id');
--> statement-breakpoint
CREATE TRIGGER index_page AFTER INSERT ON pages BEGIN
 INSERT INTO page_search(rowid,scope,body) VALUES (new.id,new.scope,new.body);
END;
--> statement-breakpoint
CREATE TABLE claims (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
 statement TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX claims_listing ON claims(project_id,id);
--> statement-breakpoint
CREATE TABLE reviews (
 claim_id TEXT NOT NULL REFERENCES claims(id), revision INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','approved','flagged')),
 doc_id TEXT, page INTEGER, note TEXT NOT NULL, actor TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(claim_id,revision), FOREIGN KEY(doc_id,page) REFERENCES pages(doc_id,page),
 CHECK ((doc_id IS NULL) = (page IS NULL)), CHECK(status!='approved' OR doc_id IS NOT NULL)
);

