import { randomUUID } from "node:crypto";
import { PATHS, blobRead, blobWrite, json, listPrivate, methodNotAllowed, readBody, requireSameOrigin, requireSession, signRecord, verifyRecord } from "./_lib/intelligence.js";

export default async function handler(req, res) {
  if (!requireSession(req, res)) return;
  if (req.method === "GET") {
    try {
      const blobs = await listPrivate(PATHS.MEMORY_PREFIX, 100);
      const selected = blobs.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0)).slice(0, 50);
      const records = [];
      for (const item of selected) {
        try {
          const record = await blobRead(item.pathname);
          if (verifyRecord(record)) records.push(record);
        } catch { /* corrupt memory records are withheld */ }
      }
      return json(res, 200, { memories: records });
    } catch {
      return json(res, 503, { error: "Workspace memory is unavailable." });
    }
  }
  if (req.method !== "POST") return methodNotAllowed(res, ["GET", "POST"]);
  if (!requireSameOrigin(req)) return json(res, 403, { error: "Same-origin request required." });
  try {
    const body = readBody(req, 4096);
    const summary = typeof body.summary === "string" ? body.summary.trim().slice(0, 1200) : "";
    if (summary.length < 8) throw new Error("Memory proposal must contain at least 8 characters.");
    const record = signRecord({
      schemaVersion: 1,
      id: randomUUID(),
      kind: "human_accepted_memory",
      summary,
      sourceContributionId: typeof body.sourceContributionId === "string" ? body.sourceContributionId.slice(0, 80) : "",
      memoryType: ["episodic", "semantic", "procedural"].includes(body.memoryType) ? body.memoryType : "episodic",
      createdAt: new Date().toISOString()
    });
    await blobWrite(PATHS.MEMORY_PREFIX + record.id + ".json", record, false);
    return json(res, 201, { memory: record });
  } catch (error) {
    return json(res, 400, { error: (error?.message || "Memory could not be saved.").slice(0, 250) });
  }
}
