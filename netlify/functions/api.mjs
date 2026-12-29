import crypto from "node:crypto";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "access-control-allow-origin": "*",
};

function json(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

function authorize(request) {
  const expected = process.env.API_ACCESS_TOKEN;
  if (!expected) {
    return { ok: false, status: 503, error: "API_ACCESS_TOKEN is not configured in Netlify." };
  }
  const supplied = request.headers.get("authorization") || "";
  const match = supplied.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, status: 401, error: "Missing Authorization: Bearer <your-api-token> header." };
  }
  const a = Buffer.from(match[1]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, error: "Invalid API token." };
  }
  return { ok: true };
}

export default async (request) => {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...JSON_HEADERS,
        "access-control-allow-headers": "Authorization, Content-Type",
        "access-control-allow-methods": "GET, POST, OPTIONS",
      },
    });
  }

  const auth = authorize(request);
  if (!auth.ok) return json(auth.status, { error: auth.error });

  const pathname = new URL(request.url).pathname.replace(/\/+$/, "");
  if (pathname.endsWith("/api/health") || pathname === "/api/health") {
    if (request.method !== "GET") return json(405, { error: "Use GET for health." });
    return json(200, { ok: true, service: "nano-banana-api" });
  }

  const parts = pathname.split("/").filter(Boolean);
  const nanoIndex = parts.lastIndexOf("nano-banana");
  const action = nanoIndex >= 0 ? parts[nanoIndex + 1] : null;
  if (action == null || nanoIndex !== parts.length - 2) {
    return json(404, { error: "Unknown endpoint. Use /api/nano-banana/txt2img, /img2img, or /status." });
  }
  if (request.method !== "POST") {
    return json(405, { error: "Use POST for Nano Banana actions." });
  }

  try {
    const body = await request.json();
    const { NanoBananaAI } = await import("./nano-banana.mjs");
    const api = new NanoBananaAI();

    if (action === "txt2img") {
      if (typeof body.prompt !== "string" || !body.prompt.trim()) {
        return json(400, { error: "prompt is required." });
      }
      return json(200, { task_id: await api.txt2img(body) });
    }

    if (action === "img2img") {
      if (typeof body.prompt !== "string" || !body.prompt.trim()) {
        return json(400, { error: "prompt is required." });
      }
      if (typeof body.imageUrl !== "string" || !body.imageUrl.trim()) {
        return json(400, { error: "imageUrl is required." });
      }
      return json(200, { task_id: await api.img2img(body) });
    }

    if (action === "status") {
      if (typeof body.task_id !== "string" || !body.task_id.trim()) {
        return json(400, { error: "task_id is required." });
      }
      return json(200, await api.status({ task_id: body.task_id }));
    }

    return json(404, { error: "Unknown action. Use txt2img, img2img, or status." });
  } catch (error) {
    console.error("[NanoBanana API]", error?.message || error);
    const status = Number.isInteger(error?.status) ? error.status : 502;
    return json(status, {
      error: error?.message || "Nano Banana request failed.",
      ...(error?.provider ? { provider: error.provider } : {}),
    });
  }
};
