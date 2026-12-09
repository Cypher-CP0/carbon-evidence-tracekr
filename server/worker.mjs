import { handle } from "./app.mjs";
import { seed } from "./seed.mjs";
import { assets, reports } from "tracker:content";

let initialized;
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      // The deployment is owner-private. Each isolate shares the same durable workspace.
      initialized ??= seed(env, reports).catch((e) => {
        initialized = undefined;
        throw e;
      });
      await initialized;
      return handle(request, env);
    }
    const asset = assets[url.pathname === "/" ? "/index.html" : url.pathname];
    if (!asset || !Array.isArray(asset))
      return new Response("Not found", { status: 404 });
    return new Response(asset[1], {
      headers: {
        "Content-Type": asset[0],
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=0, must-revalidate",
      },
    });
  },
};
