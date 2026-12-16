export default function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "strict-origin-when-cross-origin");
  res.setHeader("permissions-policy", "camera=(), microphone=(), geolocation=()");

  if (req.method !== "GET") {
    res.setHeader("allow", "GET");
    res.status(405).end(JSON.stringify({ error: "Use GET." }));
    return;
  }

  res.status(200).end(JSON.stringify({
    available: Boolean(process.env.WARRANTLINE_CONSOLE_TOKEN),
    mode: "allowlisted-checks",
  }));
}
