import { getProvider, json, methodNotAllowed, readBody, requireSameOrigin, requireSession, validatePublicProviderUrl } from "./_lib/intelligence.js";

export const config = { maxDuration: 20 };

export default async function handler(req, res) {
  if (!requireSession(req, res)) return;
  if (req.method !== "POST") return methodNotAllowed(res, ["POST"]);
  if (!requireSameOrigin(req)) return json(res, 403, { error: "Same-origin request required." });

  try {
    const body = readBody(req, 4096);
    const provider = await getProvider(String(body.providerId || ""));
    const base = validatePublicProviderUrl(provider.baseUrl);
    const endpoint = new URL(base.toString().replace(/\/$/, "") + "/models");
    const response = await fetch(endpoint, {
      method: "GET",
      headers: { authorization: "Bearer " + provider.apiKey, accept: "application/json" },
      signal: AbortSignal.timeout(15000),
      redirect: "error"
    });
    if (!response.ok) {
      const status = response.status;
      return json(res, 502, { error: "Provider model discovery failed (HTTP " + status + "). Check the key and endpoint." });
    }
    const payload = await response.json();
    const rawModels = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : [];
    const models = rawModels
      .map((item) => typeof item === "string" ? item : item?.id)
      .filter((id) => typeof id === "string" && id.length > 0 && id.length <= 200)
      .slice(0, 200);
    return json(res, 200, { providerId: provider.id, models, discovered: models.length, defaultModel: provider.defaultModel });
  } catch (error) {
    return json(res, 502, { error: (error?.name === "TimeoutError" || error?.name === "AbortError")
      ? "Provider did not respond within 15 seconds."
      : (error?.message || "Could not discover provider models.").slice(0, 250) });
  }
}
