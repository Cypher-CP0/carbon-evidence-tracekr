import { digest, documentRows } from "./app.mjs";

export async function seed(env, reports) {
  const db = env.DB,
    project = "delta-rice-pilot";
  if (
    await db.prepare("SELECT id FROM projects WHERE id=?").bind(project).first()
  )
    return;
  const rows = [
    db
      .prepare("INSERT INTO projects(id,name) VALUES(?,?)")
      .bind(project, "Delta Rice Pilot"),
  ];
  for (const [title, body] of Object.entries(reports)) {
    const bytes = new TextEncoder().encode(body),
      hash = await digest(bytes);
    const doc = {
      id: "demo-" + title.toLowerCase().replaceAll(" ", "-"),
      title,
      project_id: project,
      version: 1,
      digest: hash,
      mime: "text/plain",
    };
    await env.BUCKET.put("reports/" + hash, bytes);
    rows.push(
      ...documentRows(
        db,
        doc,
        body.split("\f").map((p) => p.trim()),
      ),
    );
  }
  for (const [id, statement, doc, page] of [
    [
      "demo-01",
      "Plot A03 reached 16 cm below the soil surface on 18 August.",
      "demo-field-monitoring-log",
      2,
    ],
    [
      "demo-02",
      "All enrolled plots passed independent verification.",
      null,
      null,
    ],
  ]) {
    rows.push(
      db
        .prepare("INSERT INTO claims(id,project_id,statement) VALUES(?,?,?)")
        .bind(id, project, statement),
    );
    rows.push(
      db
        .prepare(
          "INSERT INTO reviews VALUES(?,1,'pending',?,?,'','Demo import',CURRENT_TIMESTAMP)",
        )
        .bind(id, doc, page),
    );
  }
  try {
    await db.batch(rows);
  } catch (error) {
    if (
      !(await db
        .prepare("SELECT id FROM projects WHERE id=?")
        .bind(project)
        .first())
    )
      throw error;
  }
}
