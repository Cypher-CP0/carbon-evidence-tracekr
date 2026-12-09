const $ = (selector, root = document) => root.querySelector(selector);
const el = (tag, cls, content) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (content !== undefined) node.textContent = content;
  return node;
};
const id = encodeURIComponent;
const state = {
  projects: [],
  project: "",
  claims: [],
  docs: [],
  claimNext: null,
  docNext: null,
  selected: null,
  view: "claims",
  query: "",
  results: null,
  searching: false,
  epoch: 0,
};
const modal = $("#modal");
const workspace = $("#workspace");
let toastTimer;
let detailTicket = 0;
let searchTicket = 0;
let sourceTicket = 0;

async function api(path, method = "GET", data) {
  const options = { method, headers: { Accept: "application/json" } };
  if (data instanceof FormData) options.body = data;
  else if (data !== undefined) {
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }
  const response = await fetch("/api" + path, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(
      typeof body.error === "string"
        ? body.error
        : "Request failed (" + response.status + "). Try again.",
    );
    error.status = response.status;
    throw error;
  }
  return body;
}
const projectPath = (suffix = "") => "/projects/" + id(state.project) + suffix;
const reference = (doc, page) =>
  (doc?.title || "Source document") +
  (doc?.version ? " · v" + doc.version : "") +
  " · p. " +
  page;
const docCache = new Map();
const findDoc = (docId) =>
  state.docs.find((d) => String(d.id) === String(docId)) ||
  docCache.get(String(docId));
const selected = () =>
  state.claims.find((c) => String(c.id) === String(state.selected));
const dateText = (value) => {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? String(value)
    : new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      }).format(date);
};
function showError(error) {
  const box = $("#alert");
  box.hidden = false;
  box.textContent = error.message || String(error);
}
function clearError() {
  $("#alert").hidden = true;
}
function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 3800);
}
function button(label, action, cls = "button light") {
  const node = el("button", cls, label);
  node.type = "button";
  node.addEventListener("click", async () => {
    node.disabled = true;
    try {
      await action();
    } catch (error) {
      showError(error);
    } finally {
      node.disabled = false;
    }
  });
  return node;
}
function option(value, name) {
  const node = el("option", "", name);
  node.value = value;
  return node;
}
let fieldSequence = 0;
function field(label, control) {
  const node = el("div", "field");
  const caption = el("label", "", label);
  control.id = "field-" + ++fieldSequence;
  caption.htmlFor = control.id;
  node.append(caption, control);
  return node;
}
function input(type, props = {}) {
  return Object.assign(el("input", "input"), { type }, props);
}
function badge(status) {
  const names = {
    approved: "Approved",
    flagged: "Flagged",
    pending: "Awaiting review",
    open: "Awaiting review",
    submitted: "Submitted",
  };
  return el(
    "span",
    "badge " + (["approved", "flagged"].includes(status) ? status : "pending"),
    names[status] || String(status || "Awaiting review").replaceAll("_", " "),
  );
}
function openDialog(title, ...children) {
  $("#modal-title").textContent = title;
  $("#modal-body").replaceChildren(...children);
  if (!modal.open) modal.showModal();
}
$("#modal-close").addEventListener("click", () => modal.close());
modal.addEventListener("close", () => {
  sourceTicket++;
});

function formDialog(title, fields, submitLabel, submit, { warn = false } = {}) {
  const form = el("form");
  const errorBox = el("p", "form-error");
  errorBox.hidden = true;
  errorBox.setAttribute("role", "alert");
  const footer = el("div", "dialog-foot");
  const commit = el(
    "button",
    "button " + (warn ? "warn" : "primary"),
    submitLabel,
  );
  commit.type = "submit";
  footer.append(
    button("Cancel", () => modal.close()),
    commit,
  );
  form.append(...fields, errorBox, footer);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (commit.disabled) return;
    commit.disabled = true;
    const cancel = footer.querySelector("button");
    cancel.disabled = true;
    $("#modal-close").disabled = true;
    const stopEscape = (e) => e.preventDefault();
    modal.addEventListener("cancel", stopEscape);
    errorBox.hidden = true;
    try {
      await submit();
      if (form.isConnected && modal.open) modal.close();
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } finally {
      commit.disabled = false;
      cancel.disabled = false;
      $("#modal-close").disabled = false;
      modal.removeEventListener("cancel", stopEscape);
    }
  });
  openDialog(title, form);
}

function projectOptions() {
  $("#projects").replaceChildren(
    ...state.projects.map((p) => option(p.id, p.name)),
  );
  $("#projects").value = state.project;
  $("#project-name").textContent =
    state.projects.find((p) => String(p.id) === String(state.project))?.name ||
    "Project workspace";
  $("#upload").disabled = !state.project;
  $("#new-claim").disabled = !state.project;
}
async function loadProjects(wanted) {
  const response = await api("/projects");
  state.projects = response.items || [];
  const match = state.projects.find((p) => String(p.id) === String(wanted));
  await openProject(match?.id || state.projects[0]?.id || "");
}
async function openProject(project) {
  const epoch = ++state.epoch;
  searchTicket++;
  detailTicket++;
  Object.assign(state, {
    project,
    selected: null,
    claims: [],
    docs: [],
    claimNext: null,
    docNext: null,
    results: null,
    query: "",
    searching: false,
  });
  clearError();
  projectOptions();
  if (!project) {
    render();
    return;
  }
  workspace.replaceChildren(el("p", "empty", "Loading project…"));
  const [claims, docs] = await Promise.all([
    api(projectPath("/claims")),
    api(projectPath("/documents")),
  ]);
  if (epoch !== state.epoch) return;
  Object.assign(state, {
    claims: claims.items,
    docs: docs.items,
    claimNext: claims.next,
    docNext: docs.next,
    selected: claims.items[0]?.id ?? null,
  });
  render();
}
$("#projects").addEventListener("change", (e) =>
  openProject(e.target.value).catch(showError),
);
$("#new-project").addEventListener("click", () => {
  const name = input("text", { required: true, maxLength: 100 });
  formDialog(
    "Create project",
    [field("Project name", name)],
    "Create project",
    async () => {
      const value = name.value.trim();
      if (!value) throw new Error("Enter a project name.");
      const created = await api("/projects", "POST", { name: value });
      await loadProjects(created.id);
      toast("Project created.");
    },
  );
});
function switchView(view) {
  state.view = view;
  clearError();
  render();
}
for (const tab of document.querySelectorAll("[data-view]"))
  tab.addEventListener("click", () => switchView(tab.dataset.view));
async function more(kind) {
  const epoch = state.epoch;
  const isDocs = kind === "documents";
  const next = isDocs ? state.docNext : state.claimNext;
  if (next == null) return;
  const response = await api(projectPath("/" + kind + "?cursor=" + id(next)));
  if (epoch !== state.epoch) return;
  const list = isDocs ? state.docs : state.claims;
  for (const item of response.items)
    if (!list.some((existing) => String(existing.id) === String(item.id)))
      list.push(item);
  if (isDocs) state.docNext = response.next;
  else state.claimNext = response.next;
}
function render() {
  for (const tab of document.querySelectorAll("[data-view]")) {
    if (tab.dataset.view === state.view)
      tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  if (!state.project) {
    workspace.replaceChildren(
      el("p", "empty", "Create a project to begin reviewing evidence."),
    );
    return;
  }
  if (state.view === "claims") renderClaims();
  else renderLibrary();
}
function renderClaims() {
  const split = el("div", "split");
  const queue = el("section", "queue");
  const head = el("div", "queue-head");
  head.append(
    el("h2", "", "Review queue"),
    el(
      "span",
      "count",
      String(state.claims.length) +
        (state.claimNext != null ? "+" : "") +
        " claims",
    ),
  );
  const rows = el("div", "queue-list");
  for (const claim of state.claims) {
    const row = button(
      "",
      () => {
        state.selected = claim.id;
        render();
      },
      "claim-row",
    );
    row.setAttribute(
      "aria-pressed",
      String(String(claim.id) === String(state.selected)),
    );
    row.append(badge(claim.status), el("span", "row-title", claim.statement));
    rows.append(row);
  }
  if (state.claimNext != null)
    rows.append(
      button(
        "Load more claims",
        async () => {
          await more("claims");
          render();
        },
        "button light more",
      ),
    );
  if (!state.claims.length)
    rows.append(el("p", "empty", "No claims recorded."));
  queue.append(head, rows);
  const detail = el("section", "detail");
  split.append(queue, detail);
  workspace.replaceChildren(split);
  const claim = selected();
  if (!claim) {
    detail.append(
      el("h2", "detail-title", "Record the first claim"),
      el(
        "p",
        "empty",
        "Add a statement to review. You can attach a source page now or during review.",
      ),
      button("New claim", newClaim, "button primary"),
    );
    return;
  }
  const tags = el("div", "detail-head");
  tags.append(
    badge(claim.status),
    el("span", "meta", "Revision " + claim.revision),
  );
  const evidence = el("div", "evidence-card");
  evidence.append(el("h3", "field-title", "Supporting evidence"));
  if (claim.doc_id && claim.page) {
    const excerpt = el("blockquote", "evidence-excerpt");
    excerpt.hidden = true;
    evidence.append(excerpt, citationButton(claim.doc_id, claim.page));
    api("/documents/" + id(claim.doc_id) + "/pages/" + id(claim.page))
      .then((data) => {
        if (!excerpt.isConnected || !data.body) return;
        const paragraphs = data.body.trim().split(/\n\s*\n/);
        const passage = (
          paragraphs.find((part) => part.length > 100) || paragraphs[0]
        ).replace(/\s+/g, " ");
        excerpt.textContent =
          passage.length > 300
            ? passage.slice(0, 300).replace(/\s+\S*$/, "") + "…"
            : passage;
        excerpt.hidden = !passage;
      })
      .catch(() => {
        /* The source link remains available if the preview cannot be fetched. */
      });
  } else {
    evidence.append(
      el("p", "", "No source page attached."),
      button(
        "Search the evidence library",
        () => switchView("docs"),
        "text-link",
      ),
    );
  }
  const controls = el("div", "actions");
  controls.append(
    button("Approve claim", () => review(claim, "approved"), "button primary"),
    button(
      "Flag for follow-up",
      () => review(claim, "flagged"),
      "button light",
    ),
  );
  const history = el("section", "history");
  const historyTitle = el("h3", "field-title", "Decision history");
  const historyItems = el("div");
  historyItems.textContent = "Loading history…";
  history.append(historyTitle, historyItems);
  detail.append(
    tags,
    el("h2", "detail-title", claim.statement),
    evidence,
    controls,
    history,
  );
  const ticket = ++detailTicket;
  const list = el("ol");
  async function loadHistory(cursor) {
    const suffix = cursor == null ? "" : "?cursor=" + id(cursor);
    const { items, next } = await api(
      "/claims/" + id(claim.id) + "/history" + suffix,
    );
    if (ticket !== detailTicket) return;
    if (!items.length) {
      historyItems.replaceChildren(
        el("p", "help", "No decisions recorded yet."),
      );
      return;
    }
    for (const entry of [...items].sort((a, b) => b.revision - a.revision)) {
      const item = el("li");
      const title = el("div", "inline");
      title.append(
        badge(entry.status),
        el(
          "span",
          "meta",
          [
            "Revision " + entry.revision,
            entry.actor,
            dateText(entry.created_at),
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      item.append(title);
      if (entry.note) item.append(el("p", "note", entry.note));
      if (entry.doc_id && entry.page)
        item.append(citationButton(entry.doc_id, entry.page));
      list.append(item);
    }
    historyItems.replaceChildren(list);
    if (next != null)
      historyItems.append(
        button("Load earlier decisions", () => loadHistory(next), "text-link"),
      );
  }
  loadHistory().catch((error) => {
    if (ticket === detailTicket)
      historyItems.replaceChildren(el("p", "form-error", error.message));
  });
}
function citationButton(docId, page, doc = findDoc(docId)) {
  return button(
    reference(doc, page),
    () => sourcePage(docId, page, doc),
    "citation",
  );
}
async function sourcePage(docId, page, doc) {
  const ticket = ++sourceTicket;
  const content = el("div");
  content.append(el("p", "help", "Loading source page…"));
  openDialog(reference(doc, page), content);
  try {
    const [data, metadata] = await Promise.all([
      api("/documents/" + id(docId) + "/pages/" + id(page)),
      doc?.pages ? Promise.resolve(doc) : api("/documents/" + id(docId)),
    ]);
    if (ticket !== sourceTicket || !modal.open) return;
    doc = metadata;
    docCache.set(String(docId), doc);
    $("#modal-title").textContent = reference(doc, page);
    const original = el("a", "original", "Download original report");
    original.href = "/api/documents/" + id(docId) + "/file";
    original.target = "_blank";
    original.rel = "noopener noreferrer";
    const pager = el("div", "pager");
    if (page > 1)
      pager.append(
        button("Previous page", () => sourcePage(docId, Number(page) - 1, doc)),
      );
    if (doc?.pages && page < doc.pages)
      pager.append(
        button("Next page", () => sourcePage(docId, Number(page) + 1, doc)),
      );
    content.replaceChildren(
      el(
        "div",
        "source-text",
        data.body || "No extractable text on this page.",
      ),
      original,
      pager,
    );
  } catch (error) {
    if (ticket === sourceTicket)
      content.replaceChildren(el("p", "form-error", error.message));
  }
}
function renderLibrary() {
  const panel = el("section", "library");
  const searchForm = el("form", "searchbar");
  const term = input("search", {
    value: state.query,
    required: true,
    maxLength: 240,
    placeholder: "Search for a claim, practice, or measurement",
  });
  const submit = el(
    "button",
    "button primary",
    state.searching ? "Searching…" : "Search",
  );
  submit.type = "submit";
  submit.disabled = state.searching;
  searchForm.append(field("Search within report pages", term), submit);
  if (state.results !== null || state.searching)
    searchForm.append(
      button("Clear", () => {
        searchTicket++;
        Object.assign(state, { query: "", results: null, searching: false });
        render();
      }),
    );
  searchForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = term.value.trim();
    if (!q || state.searching) return;
    const ticket = ++searchTicket;
    clearError();
    Object.assign(state, { query: q, searching: true, results: null });
    render();
    try {
      const response = await api(projectPath("/search?q=" + id(q)));
      if (ticket === searchTicket) state.results = response.items;
    } catch (error) {
      if (ticket === searchTicket) showError(error);
    } finally {
      if (ticket === searchTicket) {
        state.searching = false;
        render();
      }
    }
  });
  panel.append(searchForm);
  if (state.results !== null) {
    panel.append(el("h2", "section-title", "Matching pages"));
    const list = el("ul", "results");
    for (const match of state.results) {
      const item = el("li", "result");
      item.append(
        citationButton(match.doc_id, match.page, {
          ...findDoc(match.doc_id),
          ...match,
        }),
        el("p", "excerpt", match.excerpt),
      );
      const target = selected();
      if (target)
        item.append(
          button(
            "Review selected claim with this page",
            () => review(target, "approved", match),
            "text-link",
          ),
        );
      list.append(item);
    }
    panel.append(
      state.results.length
        ? list
        : el("p", "empty", "No matching pages. Try a term used in the report."),
    );
  }
  const head = el("div", "lib-head");
  head.append(
    el("h2", "section-title", "Report versions"),
    el(
      "span",
      "meta",
      state.docs.length + (state.docNext != null ? "+" : "") + " versions",
    ),
  );
  panel.append(head);
  const list = el("ul", "docs");
  for (const doc of state.docs) {
    const row = el("li", "doc-row");
    const name = el("div");
    name.append(
      el("span", "doc-name", doc.title),
      el(
        "p",
        "doc-meta",
        [
          "v" + doc.version,
          doc.pages + (doc.pages === 1 ? " page" : " pages"),
          dateText(doc.created_at),
        ]
          .filter(Boolean)
          .join(" · "),
      ),
    );
    row.append(
      name,
      button("View pages", () => sourcePage(doc.id, 1, doc)),
    );
    list.append(row);
  }
  panel.append(list);
  if (!state.docs.length)
    panel.append(
      el("p", "empty", "Upload a report to make its pages searchable."),
    );
  if (state.docNext != null)
    panel.append(
      button(
        "Load earlier versions",
        async () => {
          await more("documents");
          render();
        },
        "button light more",
      ),
    );
  workspace.replaceChildren(panel);
}

function citationFields(docId, pageNumber, required) {
  const group = el("fieldset");
  const documents = el("select", "control");
  const page = input("number", { min: 1, step: 1, value: pageNumber || 1 });
  const update = () => {
    page.disabled = !documents.value;
    page.required = Boolean(documents.value);
    const doc = findDoc(documents.value);
    if (doc?.pages) page.max = doc.pages;
    else page.removeAttribute("max");
  };
  function fill(chosen) {
    documents.replaceChildren(
      option("", required ? "Choose a report version" : "No source attached"),
      ...state.docs.map((d) => option(d.id, d.title + " · v" + d.version)),
    );
    if (
      chosen &&
      !Array.from(documents.options).some((o) => o.value === String(chosen))
    ) {
      const doc = findDoc(chosen);
      documents.append(
        option(
          chosen,
          doc
            ? doc.title + " · v" + doc.version
            : "Attached document · " + chosen,
        ),
      );
    }
    documents.value = chosen || "";
    update();
  }
  documents.required = required;
  documents.addEventListener("change", () => {
    page.value = 1;
    update();
  });
  fill(docId);
  group.append(
    el("legend", "", "Source citation"),
    field("Report version", documents),
    field("Page number", page),
  );
  if (state.docNext != null) {
    const moreDocs = button(
      "Load earlier versions",
      async () => {
        await more("documents");
        fill(documents.value);
        moreDocs.hidden = state.docNext == null;
      },
      "text-link",
    );
    group.append(moreDocs);
  }
  return {
    group,
    value: () =>
      documents.value
        ? {
            doc_id: findDoc(documents.value)?.id ?? documents.value,
            page: Number(page.value),
          }
        : { doc_id: null, page: null },
  };
}
async function refreshClaims(keep) {
  const epoch = state.epoch;
  const current = await api("/claims/" + id(keep));
  if (epoch !== state.epoch) return;
  const position = state.claims.findIndex((c) => String(c.id) === String(keep));
  if (position === -1) state.claims.unshift(current);
  else state.claims[position] = current;
  state.selected = current.id;
  state.view = "claims";
  render();
}
function newClaim() {
  const statement = Object.assign(el("textarea"), {
    required: true,
    rows: 3,
    maxLength: 1500,
  });
  const source = citationFields(null, null, false);
  formDialog(
    "Record a claim",
    [field("Claim statement", statement), source.group],
    "Save claim",
    async () => {
      const text = statement.value.trim();
      if (!text) throw new Error("Enter the claim you want to review.");
      const result = await api(projectPath("/claims"), "POST", {
        statement: text,
        ...source.value(),
      });
      await refreshClaims(result.id);
      toast("Claim recorded.");
    },
  );
}
$("#new-claim").addEventListener("click", newClaim);
function review(claim, status, match) {
  const note = Object.assign(el("textarea"), {
    rows: 3,
    required: true,
    maxLength: 2000,
  });
  const source = citationFields(
    match?.doc_id ?? claim.doc_id,
    match?.page ?? claim.page,
    status === "approved",
  );
  const approval = status === "approved";
  formDialog(
    approval ? "Approve claim" : "Flag for follow-up",
    [
      el("p", "note", claim.statement),
      source.group,
      field("Decision note", note),
    ],
    approval ? "Record approval" : "Record flag",
    async () => {
      if (!note.value.trim())
        throw new Error("Describe the reason for your decision.");
      try {
        await api("/claims/" + id(claim.id) + "/reviews", "POST", {
          status,
          note: note.value.trim(),
          revision: claim.revision,
          ...source.value(),
        });
      } catch (error) {
        if (error.status === 409) {
          await refreshClaims(claim.id);
          modal.close();
          showError(
            new Error(
              "Another decision changed this claim. Read the latest revision and review it again.",
            ),
          );
          return;
        }
        throw error;
      }
      await refreshClaims(claim.id);
      toast(approval ? "Approval recorded." : "Claim flagged for follow-up.");
    },
    { warn: !approval },
  );
}
$("#upload").addEventListener("click", () => {
  const title = input("text", { required: true, maxLength: 120 });
  const file = input("file", {
    required: true,
    accept: ".pdf,.txt,application/pdf,text/plain",
  });
  const version = input("number", {
    required: true,
    min: 0,
    step: 1,
    value: 0,
  });
  title.addEventListener("input", () => {
    const matches = state.docs.filter(
      (doc) => doc.title === title.value.trim(),
    );
    version.value = matches.length
      ? Math.max(...matches.map((d) => Number(d.version)))
      : 0;
  });
  file.addEventListener("change", () => {
    if (!title.value.trim() && file.files[0]) {
      title.value = file.files[0].name.replace(/\.[^.]+$/, "");
      title.dispatchEvent(new Event("input"));
    }
  });
  formDialog(
    "Upload a report",
    [
      field("File", file),
      el(
        "p",
        "help",
        "Text-based PDF or UTF-8 text. Up to 2 MiB and 40 pages.",
      ),
      field("Report title", title),
      field("Current version", version),
      el(
        "p",
        "help",
        "Use 0 for a new report. To add a version, enter the existing title and latest version number.",
      ),
    ],
    "Upload report",
    async () => {
      if (file.files[0].size > 2 * 1024 * 1024)
        throw new Error("Choose a file no larger than 2 MiB.");
      if (!title.value.trim()) throw new Error("Enter a report title.");
      const data = new FormData();
      data.set("file", file.files[0]);
      data.set("title", title.value.trim());
      data.set("expected_version", version.value);
      await api(projectPath("/documents"), "POST", data);
      const list = await api(projectPath("/documents"));
      Object.assign(state, {
        docs: list.items,
        docNext: list.next,
        query: "",
        results: null,
        view: "docs",
      });
      render();
      toast("Report saved.");
    },
  );
});
loadProjects().catch((error) => {
  showError(error);
  workspace.replaceChildren(
    button("Retry loading workspace", () => loadProjects()),
  );
});
