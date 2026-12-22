import {
  clearSessionCookie,
  constantTimeEqual,
  issueSessionCookie,
  json,
  methodNotAllowed,
  operatorSecret,
  readBody,
  requireSameOrigin,
  hasWorkspaceSession
} from "./_lib/intelligence.js";

export default function handler(req, res) {
  if (req.method === "GET") {
    let configured = false;
    try { operatorSecret(); configured = true; } catch { /* reported as unavailable */ }
    return json(res, 200, { configured, authenticated: configured && hasWorkspaceSession(req) });
  }

  if (req.method === "DELETE") {
    if (!requireSameOrigin(req)) return json(res, 403, { error: "Same-origin request required." });
    res.setHeader("set-cookie", clearSessionCookie());
    return json(res, 200, { authenticated: false });
  }

  if (req.method !== "POST") return methodNotAllowed(res, ["GET", "POST", "DELETE"]);
  if (!requireSameOrigin(req)) return json(res, 403, { error: "Same-origin request required." });

  try {
    const body = readBody(req, 4096);
    const expected = operatorSecret();
    if (!constantTimeEqual(body.token, expected)) {
      return json(res, 401, { error: "Access denied." });
    }
    res.setHeader("set-cookie", issueSessionCookie(expected));
    return json(res, 200, { authenticated: true, expiresInSeconds: 8 * 60 * 60 });
  } catch (error) {
    return json(res, 503, { error: error.message || "Workspace authentication is unavailable." });
  }
}
