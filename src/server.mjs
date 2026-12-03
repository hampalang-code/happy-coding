import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DomainError, RequirementStore } from "./store.mjs";
import { REQUIREMENT_ID_SOURCE } from "./requirement-id.mjs";
import { availableActions } from "./lifecycle.mjs";
import { RequirementWatcher } from "./change-watcher.mjs";
import { diagnoseWorkspace } from "./diagnostics.mjs";
import { RequirementIndex } from "./index.mjs";
import { GithubImporter } from "./github.mjs";
import { followUpSignals, nextRequirements } from "./follow-up.mjs";
import { TASK_STATES } from "./task-rules.mjs";
import { redactText } from "./redact.mjs";
import { criterionIds } from "./verification-rules.mjs";

const requirementRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})$`);
const eventsRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/events$`);
const transitionRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/transitions$`);
const archiveRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/archive$`);
const acceptRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/accept$`);
const materializeRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/tasks/materialize$`);
const tasksRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/tasks$`);
const taskRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/tasks/(T-\\d{3})$`);
const blockRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/block$`);
const verificationRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/verification$`);
const testRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/tests$`);
const gitEvidenceRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/evidence/git$`);
const manualEvidenceRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/evidence/manual$`);
const agentSummaryRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/evidence/agent-summary$`);
const prEvidenceRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/evidence/pr$`);
const evidenceRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/evidence$`);
const feedbackRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/feedback$`);
const feedbackConfirmRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/feedback/(FB-\\d{3,})/confirm$`);
const githubPreviewRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/github/preview$`);
const githubPublishRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/github/publish$`);
const githubCommentsSyncRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/github/comments/sync$`);
const collabDocRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/collab/doc$`);
const collabStatusRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/collab/status$`);
const collabReplyRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/collab/reply$`);
const collabConsumeRoute = new RegExp(`^/api/requirements/(${REQUIREMENT_ID_SOURCE})/collab/consume$`);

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
  const index = new RequirementIndex(cwd);
  const github = new GithubImporter(cwd, store);
  /** @param {(id: string, input: any) => Promise<any>} method @param {string} id @param {any} input @param {http.ServerResponse} response */
  const respondEvidence = async (method, id, input, response) => {
    const result = await method(id, input);
    if (result.preview) return send(response, 200, result);
    if (!result.duplicate) await index.invalidate();
    return send(response, result.duplicate ? 200 : 201, result);
  };
  /** @type {Set<http.ServerResponse>} */
  const liveClients = new Set();
  let changeId = 0;
  const watcher = new RequirementWatcher(cwd, async () => {
    let ok = false;
    try {
      const report = await diagnoseWorkspace(cwd);
      ok = report.ok;
      await index.invalidate();
    } catch (error) {
      console.error(error);
    }
    changeId += 1;
    for (const client of liveClients) {
      client.write(`event: requirements.changed\ndata: ${JSON.stringify({ changeId, ok })}\n\n`);
    }
  });
  watcher.start();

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
      if (request.method === "GET" && url.pathname === "/api/events") {
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        response.flushHeaders();
        response.write(": connected\n\n");
        liveClients.add(response);
        request.on("close", () => liveClients.delete(response));
        return;
      }
      if (request.method === "GET" && url.pathname === "/api/health") {
        return send(response, 200, { status: "ok" });
      }
      if (request.method === "GET" && url.pathname === "/api/github/issues") {
        return send(response, 200, { issues: await github.list() });
      }
      if (request.method === "POST" && url.pathname === "/api/github/import") {
        const input = await readJson(request);
        const result = await github.import(input.number);
        if (!result.duplicate) await index.invalidate();
        return send(response, result.duplicate ? 200 : 201, result);
      }
      if (request.method === "GET" && url.pathname === "/api/task-states") {
        return send(response, 200, { states: TASK_STATES });
      }
      if (request.method === "POST" && url.pathname === "/api/redact") {
        const input = await readJson(request);
        const redacted = Object.fromEntries(Object.entries(input).map(([key, value]) => [
          key,
          Array.isArray(value) ? value.map((item) => redactText(String(item))) : redactText(String(value)),
        ]));
        return send(response, 200, { redacted });
      }
      if (request.method === "GET" && url.pathname === "/api/diagnostics") {
        const report = await diagnoseWorkspace(cwd);
        return send(response, 200, { ok: report.ok, diagnostics: report.diagnostics });
      }
      if (request.method === "GET" && url.pathname === "/api/requirements") {
        const requirements = await index.search({
          query: url.searchParams.get("q") || "",
          state: url.searchParams.get("state") || "",
          includeArchived: url.searchParams.get("includeArchived") === "true",
          label: url.searchParams.get("label") || "",
          blocked: url.searchParams.get("blocked") === "true",
          followUp: url.searchParams.get("followUp") || "",
        });
        return send(response, 200, {
          requirements,
          followUps: Object.fromEntries(requirements.map((requirement) => [requirement.id, followUpSignals(requirement)])),
        });
      }
      if (request.method === "GET" && url.pathname === "/api/next") {
        const requirements = await index.search({
          query: url.searchParams.get("q") || "",
          state: url.searchParams.get("state") || "",
          includeArchived: false,
          label: url.searchParams.get("label") || "",
          blocked: url.searchParams.get("blocked") === "true",
          followUp: url.searchParams.get("followUp") || "",
        });
        return send(response, 200, {
          items: nextRequirements(requirements),
          rules: { staleMs: Number(process.env.NEXT_STALE_MS ?? 7 * 24 * 60 * 60 * 1000) },
        });
      }
      if (request.method === "POST" && url.pathname === "/api/reindex") {
        const result = await index.rebuild();
        return send(response, result.rebuilt ? 200 : 422, result);
      }
      if (request.method === "POST" && url.pathname === "/api/requirements") {
        const input = await readJson(request);
        const requirement = await store.create(input);
        await index.invalidate();
        return send(response, 201, { requirement });
      }
      const match = url.pathname.match(requirementRoute);
      if (request.method === "GET" && match) {
        const requirement = await store.get(match[1]);
        return send(response, 200, {
          requirement,
          actions: availableActions(requirement),
          criteria: criterionIds(requirement).map((id, index) => ({ id, text: requirement.acceptanceCriteria[index] })),
        });
      }
      if (request.method === "PATCH" && match) {
        const input = await readJson(request);
        const requirement = await store.update(match[1], input);
        await index.invalidate();
        return send(response, 200, { requirement });
      }
      const eventsMatch = url.pathname.match(eventsRoute);
      if (request.method === "GET" && eventsMatch) {
        return send(response, 200, { events: await store.events(eventsMatch[1]) });
      }
      const transitionMatch = url.pathname.match(transitionRoute);
      if (request.method === "POST" && transitionMatch) {
        const input = await readJson(request);
        const requirement = await store.transition(transitionMatch[1], input);
        await index.invalidate();
        return send(response, 200, { requirement });
      }
      const archiveMatch = url.pathname.match(archiveRoute);
      if (request.method === "POST" && archiveMatch) {
        const input = await readJson(request);
        const requirement = await store.archive(archiveMatch[1], input);
        await index.invalidate();
        return send(response, 200, { requirement });
      }
      const acceptMatch = url.pathname.match(acceptRoute);
      if (request.method === "POST" && acceptMatch) {
        const input = await readJson(request);
        const requirement = await store.acknowledge(acceptMatch[1], input);
        await index.invalidate();
        return send(response, 200, { requirement });
      }
      const materializeMatch = url.pathname.match(materializeRoute);
      if (request.method === "POST" && materializeMatch) {
        const input = await readJson(request);
        const result = await store.materializeTasks(materializeMatch[1], input);
        if (!result.duplicate) await index.invalidate();
        return send(response, result.duplicate ? 200 : 201, result);
      }
      const tasksMatch = url.pathname.match(tasksRoute);
      if (request.method === "POST" && tasksMatch) {
        const input = await readJson(request);
        const requirement = await store.createTask(tasksMatch[1], input);
        await index.invalidate();
        return send(response, 201, { requirement });
      }
      const taskMatch = url.pathname.match(taskRoute);
      if (request.method === "PATCH" && taskMatch) {
        const input = await readJson(request);
        const requirement = await store.updateTask(taskMatch[1], taskMatch[2], input);
        await index.invalidate();
        return send(response, 200, { requirement });
      }
      const blockMatch = url.pathname.match(blockRoute);
      if (request.method === "POST" && blockMatch) {
        const input = await readJson(request);
        const requirement = await store.setBlocked(blockMatch[1], input);
        await index.invalidate();
        return send(response, 200, { requirement });
      }
      const verificationMatch = url.pathname.match(verificationRoute);
      if (request.method === "POST" && verificationMatch) {
        const input = await readJson(request);
        const requirement = await store.recordVerification(verificationMatch[1], input);
        await index.invalidate();
        return send(response, 200, { requirement });
      }
      const gitEvidenceMatch = url.pathname.match(gitEvidenceRoute);
      if (request.method === "POST" && gitEvidenceMatch) {
        return await respondEvidence(store.addGitEvidence.bind(store), gitEvidenceMatch[1], await readJson(request), response);
      }
      const manualEvidenceMatch = url.pathname.match(manualEvidenceRoute);
      if (request.method === "POST" && manualEvidenceMatch) {
        return await respondEvidence(store.addManualEvidence.bind(store), manualEvidenceMatch[1], await readJson(request), response);
      }
      const agentSummaryMatch = url.pathname.match(agentSummaryRoute);
      if (request.method === "POST" && agentSummaryMatch) {
        return await respondEvidence(store.addAgentSummaryEvidence.bind(store), agentSummaryMatch[1], await readJson(request), response);
      }
      const prEvidenceMatch = url.pathname.match(prEvidenceRoute);
      if (request.method === "POST" && prEvidenceMatch) {
        const input = await readJson(request);
        const result = await github.syncPrEvidence(prEvidenceMatch[1], input);
        await index.invalidate();
        return send(response, result.updated ? 200 : 201, result);
      }
      const evidenceMatch = url.pathname.match(evidenceRoute);
      if (request.method === "GET" && evidenceMatch) {
        const requirement = await store.get(evidenceMatch[1]);
        return send(response, 200, { evidence: requirement.evidence });
      }
      const testMatch = url.pathname.match(testRoute);
      if (request.method === "POST" && testMatch) {
        const input = await readJson(request);
        const result = await store.addTestEvidence(testMatch[1], input);
        if (!result.duplicate) await index.invalidate();
        return send(response, result.duplicate ? 200 : 201, result);
      }
      const feedbackMatch = url.pathname.match(feedbackRoute);
      if (request.method === "POST" && feedbackMatch) {
        const input = await readJson(request);
        const result = await store.addFeedback(feedbackMatch[1], input);
        await index.invalidate();
        return send(response, 201, result);
      }
      const feedbackConfirmMatch = url.pathname.match(feedbackConfirmRoute);
      if (request.method === "POST" && feedbackConfirmMatch) {
        const input = await readJson(request);
        const result = await store.confirmFeedback(feedbackConfirmMatch[1], feedbackConfirmMatch[2], input);
        await index.invalidate();
        return send(response, result.createdRequirement ? 201 : 200, result);
      }
      const githubPreviewMatch = url.pathname.match(githubPreviewRoute);
      if (request.method === "GET" && githubPreviewMatch) {
        return send(response, 200, await github.previewPublish(githubPreviewMatch[1]));
      }
      const githubPublishMatch = url.pathname.match(githubPublishRoute);
      if (request.method === "POST" && githubPublishMatch) {
        const input = await readJson(request);
        const result = await github.publish(githubPublishMatch[1], input);
        await index.invalidate();
        return send(response, result.action === "create" ? 201 : 200, result);
      }
      const githubCommentsSyncMatch = url.pathname.match(githubCommentsSyncRoute);
      if (request.method === "POST" && githubCommentsSyncMatch) {
        const result = await github.syncComments(githubCommentsSyncMatch[1]);
        if (result.imported.length > 0) await index.invalidate();
        return send(response, 200, result);
      }
      const collabDocMatch = url.pathname.match(collabDocRoute);
      if (request.method === "PUT" && collabDocMatch) {
        const input = await readJson(request);
        const requirement = await store.saveStageDoc(collabDocMatch[1], input);
        await index.invalidate();
        return send(response, 200, { requirement });
      }
      const collabStatusMatch = url.pathname.match(collabStatusRoute);
      if (request.method === "POST" && collabStatusMatch) {
        const input = await readJson(request);
        const requirement = await store.setAgentStatus(collabStatusMatch[1], input);
        return send(response, 200, { requirement });
      }
      const collabReplyMatch = url.pathname.match(collabReplyRoute);
      if (request.method === "POST" && collabReplyMatch) {
        const input = await readJson(request);
        const result = await store.submitCollabReply(collabReplyMatch[1], input);
        await index.invalidate();
        return send(response, 201, result);
      }
      const collabConsumeMatch = url.pathname.match(collabConsumeRoute);
      if (request.method === "POST" && collabConsumeMatch) {
        const result = await store.consumeCollabMessages(collabConsumeMatch[1]);
        return send(response, 200, result);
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
  return {
    server,
    store,
    url: `http://127.0.0.1:${address.port}`,
    close: () => {
      watcher.close();
      for (const client of liveClients) client.end();
      liveClients.clear();
    },
  };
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
