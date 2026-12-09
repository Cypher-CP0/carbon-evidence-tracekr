import { build } from "esbuild";
import { readFile, readdir, mkdir, copyFile, cp } from "node:fs/promises";
import { extname, join } from "node:path";
import { root, mimeTypes, loadReports } from "./local.mjs";

const dist = join(root, "dist");
for (const folder of ["server", ".openai"])
  await mkdir(join(dist, folder), { recursive: true });
const assets = {};
for (const file of await readdir(join(root, "public"))) {
  const mime = mimeTypes[extname(file)];
  if (!mime) throw new Error("Unknown asset type " + file);
  assets["/" + file] = [
    mime,
    await readFile(join(root, "public", file), "utf8"),
  ];
}
const reports = await loadReports();
await build({
  entryPoints: [join(root, "server", "worker.mjs")],
  outfile: join(dist, "server", "index.js"),
  format: "esm",
  platform: "browser",
  conditions: ["workerd", "browser"],
  target: "es2022",
  bundle: true,
  minify: true,
  plugins: [
    {
      name: "content",
      setup(builder) {
        builder.onResolve({ filter: /^tracker:content$/ }, () => ({
          path: "content",
          namespace: "embedded",
        }));
        builder.onLoad({ filter: /.*/, namespace: "embedded" }, () => ({
          contents:
            "export const assets=" +
            JSON.stringify(assets) +
            ";export const reports=" +
            JSON.stringify(reports),
          loader: "js",
        }));
      },
    },
  ],
});
await copyFile(
  join(root, ".openai", "hosting.json"),
  join(dist, ".openai", "hosting.json"),
);
await cp(join(root, "drizzle"), join(dist, "drizzle"), { recursive: true });
