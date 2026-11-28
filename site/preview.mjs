// Serves site/dist/ on http://localhost:4321 with amplify-rules.json applied the way Amplify does:
// the first matching rule wins; 404-200 only fires when no file matches.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DIST = resolve(here, "dist");
const rules = JSON.parse(readFileSync(join(here, "amplify-rules.json"), "utf8"));
const TYPES = { ".html": "text/html; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".xml": "application/xml", ".txt": "text/plain" };
const PORT = Number(process.env.PORT ?? 4321);

const isFile = (p) => existsSync(p) && statSync(p).isFile();
const send = (res, status, file) => {
  res.writeHead(status, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
  res.end(readFileSync(file));
};

createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  for (const rule of rules) {
    const wild = rule.source.endsWith("/<*>");
    const hit = wild ? path.startsWith(rule.source.slice(0, -3)) : path === rule.source;
    if (!hit) continue;
    if (rule.status === "301") {
      res.writeHead(301, { location: rule.target });
      return res.end();
    }
    if (rule.status === "200") return send(res, 200, join(DIST, rule.target));
    if (rule.status === "404-200") {
      const direct = join(DIST, path);
      if (isFile(direct)) return send(res, 200, direct);
      if (path === "/") return send(res, 200, join(DIST, "index.html"));
      return send(res, 404, join(DIST, rule.target));
    }
  }
  const direct = join(DIST, path === "/" ? "index.html" : path);
  if (isFile(direct)) return send(res, 200, direct);
  res.writeHead(404).end();
}).listen(PORT, () => console.log(`preview on http://localhost:${PORT}`));
