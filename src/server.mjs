import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DomainError, RequirementStore } from "./store.mjs";
import { REQUIREMENT_ID_SOURCE } from "./requirement-id.mjs";
import { availableActions } from "./lifecycle.mjs";

const requirementRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})$`);
const eventsRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/events$`);
const transitionRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/transitions$`);
const archiveRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/archive$`);

/** @type {Record<string, [string, string]>} */
const publicFiles = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
};

/**
 * @param {{cwd?: string, port?: number}} [options]
 */
export async function startHttpServer(options = {}) {
  const cwd = options.cwd || process.cwd();
  const store = new RequirementStore(cwd);

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url || "/", "http://127.0.0.1");
      const publicFile = publicFiles[url.pathname];
      if (request.method === "GET" && publicFile) {
        return sendFile(response, publicFile[0], publicFile[1]);
      }
      if (request.method === "GET" && url.pathname === "/favicon.ico") {
        response.writeHead(204);
        return response.end();
      }
      if (request.method === "GET" && url.pathname === "/api/health") {
        return send(response, 200, { status: "ok" });
      }
      if (request.method === "GET" && url.pathname === "/api/requirements") {
        return send(response, 200, { requirements: await store.list({ includeArchived: url.searchParams.get("includeArchived") === "true" }) });
      }
      if (request.method === "POST" && url.pathname === "/api/requirements") {
        const input = await readJson(request);
        return send(response, 201, { requirement: await store.create(input) });
      }
      const match = url.pathname.match(requirementRoute);
      if (request.method === "GET" && match) {
        const requirement = await store.get(match[1]);
        return send(response, 200, { requirement, actions: availableActions(requirement) });
      }
      if (request.method === "PATCH" && match) {
        const input = await readJson(request);
        return send(response, 200, { requirement: await store.update(match[1], input) });
      }
      const eventsMatch = url.pathname.match(eventsRoute);
      if (request.method === "GET" && eventsMatch) {
        return send(response, 200, { events: await store.events(eventsMatch[1]) });
      }
      const transitionMatch = url.pathname.match(transitionRoute);
      if (request.method === "POST" && transitionMatch) {
        const input = await readJson(request);
        return send(response, 200, { requirement: await store.transition(transitionMatch[1], input) });
      }
      const archiveMatch = url.pathname.match(archiveRoute);
      if (request.method === "POST" && archiveMatch) {
        const input = await readJson(request);
        return send(response, 200, { requirement: await store.archive(archiveMatch[1], input) });
      }
      return send(response, 404, { error: { code: "NOT_FOUND", message: "Route not found" } });
    } catch (error) {
      if (error instanceof DomainError) {
        return send(response, error.status, { error: { code: error.code, message: error.message, ...error.details } });
      }
      console.error(error);
      return send(response, 500, { error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
    }
  });

  /** @type {Promise<void>} */
  const listening = new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  await listening;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Server has no TCP address");
  return { server, store, url: `http://127.0.0.1:${address.port}` };
}

/** @param {http.IncomingMessage} request */
async function readJson(request) {
  let source = "";
  for await (const chunk of request) {
    source += chunk;
    if (source.length > 1_000_000) throw new DomainError("PAYLOAD_TOO_LARGE", "Request body is too large", 413);
  }
  let parsed;
  try {
    parsed = JSON.parse(source || "{}");
  } catch {
    throw new DomainError("INVALID_JSON", "Request body must be valid JSON", 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new DomainError("INVALID_JSON", "Request body must be a JSON object", 400);
  }
  return parsed;
}

/**
 * @param {http.ServerResponse} response
 * @param {string} name
 * @param {string} contentType
 */
async function sendFile(response, name, contentType) {
  const content = await readFile(fileURLToPath(new URL(`./public/${name}`, import.meta.url)));
  response.writeHead(200, {
    "content-type": contentType,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'",
  });
  response.end(content);
}

/**
 * @param {http.ServerResponse} response
 * @param {number} status
 * @param {object} body
 */
function send(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}
