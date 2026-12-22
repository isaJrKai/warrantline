import { PATHS, blobRead, json, listPrivate, methodNotAllowed, requireSession, verifyCognitiveEventLog, verifyRecord } from "./_lib/intelligence.js";

export default async function handler(req, res) {
  if (!requireSession(req, res)) return;
  if (req.method !== "GET") return methodNotAllowed(res, ["GET"]);
  try {
    const blobs = await listPrivate(PATHS.CONTRIBUTION_PREFIX, 100);
    const selected = blobs.sort((a, b) => new Date(b.uploadedAt || 0) - new Date(a.uploadedAt || 0)).slice(0, 50);
    const records = [];
    for (const item of selected) {
      try {
        const record = await blobRead(item.pathname);
        if (verifyRecord(record) && verifyCognitiveEventLog(record?.cognitiveEvents)) records.push(record);
      } catch {
        // Invalid records are excluded, never presented as trusted contributions.
      }
    }
    return json(res, 200, { contributions: records.slice(0, 50) });
  } catch {
    return json(res, 503, { error: "Contribution history is unavailable." });
  }
}
