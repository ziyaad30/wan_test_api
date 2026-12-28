import crypto from "node:crypto";

const VERSION_CODE = "831";
const VERSION_NAME = "8.3.1";
const PLATFORM = "android";
const HOSTS = {
  config: "https://config.production.aiartgen.net",
  async: "https://async-task.production.aiartgen.net",
  upload: "https://upload.production.aiartgen.net",
};
const RATIOS = {
  "1:1": [1024, 1024],
  "9:16": [720, 1280],
  "16:9": [1280, 720],
  "3:4": [768, 1024],
  "4:3": [1024, 768],
  "2:3": [832, 1248],
  "3:2": [1248, 832],
};
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" };

function response(statusCode, payload) {
  return new Response(JSON.stringify(payload), {
    status: statusCode,
    headers: JSON_HEADERS,
  });
}

function authorized(request) {
  const expected = process.env.API_ACCESS_TOKEN;
  if (!expected) return { ok: false, status: 503, error: "API_ACCESS_TOKEN is not configured in Netlify." };
  const supplied = request.headers.get("authorization") || "";
  const match = supplied.match(/^Bearer\\s+(.+)$/i);
  if (!match) return { ok: false, status: 401, error: "Missing Authorization: Bearer <your-api-token> header." };
  const a = Buffer.from(match[1]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, error: "Invalid API token." };
  }
  return { ok: true };
}

function newIdentity() {
  return {
    device_id: crypto.randomUUID(),
    ad_id: crypto.randomUUID(),
    android_id: crypto.randomBytes(8).toString("hex"),
    task_id: null,
    token: null,
  };
}

function readState(state) {
  if (!state) return newIdentity();
  try {
    const parsed = JSON.parse(Buffer.from(state, "base64").toString("utf8"));
    return {
      ...newIdentity(),
      ...parsed,
    };
  } catch {
    throw new Error("Invalid state value. Pass back the state returned by the API.");
  }
}

function makeState(identity, providerToken) {
  return Buffer.from(JSON.stringify({
    device_id: identity.device_id,
    ad_id: identity.ad_id,
    android_id: identity.android_id,
    task_id: identity.task_id || null,
    token: providerToken || identity.token || null,
  })).toString("base64");
}

function queryFor(identity) {
  const q = new URLSearchParams({
    app_version_code: VERSION_CODE,
    app_version_name: VERSION_NAME,
    device_id: identity.device_id,
    platform: PLATFORM,
    ad_id: identity.ad_id,
    android_id: identity.android_id,
  });
  return q.toString();
}

function providerHeaders(identity, token) {
  const headers = {
    "User-Agent": `AIArtGen/${VERSION_NAME} (${PLATFORM}; ${identity.device_id})`,
    "Accept-Encoding": "gzip",
    "X-Client-Version": VERSION_NAME,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function readProviderResponse(res) {
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; }
  catch { data = { message: text }; }
  if (!res.ok) {
    const error = new Error(data?.message || data?.error || `Provider returned HTTP ${res.status}`);
    error.status = res.status;
    error.provider = data;
    throw error;
  }
  return data;
}

function ratioFromSize(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("width and height must be positive numbers.");
  }
  let best = "16:9";
  let bestError = Infinity;
  for (const [ratio, [rw, rh]] of Object.entries(RATIOS)) {
    const error = Math.abs((rw / rh) - (width / height));
    if (error < bestError) { best = ratio; bestError = error; }
  }
  return best;
}

function parseImageInput(input) {
  if (typeof input !== "string" || !input.trim()) throw new Error("image must be a URL, data URL, or base64 string.");
  if (input.startsWith("data:")) {
    const match = input.match(/^data:(image\\/[a-zA-Z0-9.+-]+);base64,([\\s\\S]+)$/);
    if (!match) throw new Error("Image data URL must be base64 encoded.");
    return { bytes: Buffer.from(match[2], "base64"), mime: match[1] };
  }
  if (/^https?:\\/\\//i.test(input)) return { url: input };
  return { bytes: Buffer.from(input, "base64"), mime: "image/jpeg" };
}

function assertPublicImageUrl(value) {
  const u = new URL(value);
  if (!["http:", "https:"].includes(u.protocol)) throw new Error("Image URL must use HTTP or HTTPS.");
  const host = u.hostname.toLowerCase();
  if (
    host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
    host === "127.0.0.1" || host === "::1" || host.startsWith("10.") ||
    host.startsWith("192.168.") || /^172\\.(1[6-9]|2\\d|3[01])\\./.test(host) ||
    host === "169.254.169.254"
  ) throw new Error("Private and local image URLs are not allowed.");
  return u;
}

async function uploadImage(input, identity, providerToken) {
  const parsed = parseImageInput(input);
  let bytes = parsed.bytes;
  let mime = parsed.mime || "image/jpeg";

  if (parsed.url) {
    const url = assertPublicImageUrl(parsed.url);
    const fetched = await fetch(url, { redirect: "manual" });
    if (!fetched.ok) throw new Error(`Could not download image URL (HTTP ${fetched.status}). Redirects are not followed; use the final image URL.`);
    mime = (fetched.headers.get("content-type") || "image/jpeg").split(";")[0];
    if (!mime.startsWith("image/")) throw new Error("The supplied URL did not return an image.");
    bytes = Buffer.from(await fetched.arrayBuffer());
  }

  if (!bytes?.length) throw new Error("The supplied image is empty.");
  if (bytes.length > 15 * 1024 * 1024) throw new Error("Image exceeds the 15 MB upload limit.");
  if (!mime.startsWith("image/")) throw new Error("Only image files are accepted.");

  const ext = (mime.split("/")[1] || "jpeg").replace(/[^a-zA-Z0-9]/g, "") || "jpg";
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mime }), `upload.${ext}`);
  form.append("mimeType", mime);

  const url = `${HOSTS.upload}/api/v1/upload?${queryFor(identity)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: providerHeaders(identity, providerToken),
    body: form,
  });
  const data = await readProviderResponse(res);
  const imageUrl = data.file_path || data.data?.file_path || data.url;
  if (!imageUrl) throw new Error("Image upload response did not contain file_path or url.");
  return imageUrl;
}

async function generate(body) {
  const identity = readState(body.state);
  const providerToken = body.token || identity.token || null;

  // Generate a fresh provider identity for EVERY new generation request,
  // regardless of whether a prior state or provider token was supplied.
  identity.device_id = crypto.randomUUID();
  identity.ad_id = crypto.randomUUID();
  identity.android_id = crypto.randomBytes(8).toString("hex");

  const configUrl = `${HOSTS.config}/api/v1/config?${new URLSearchParams({
    ...Object.fromEntries(new URLSearchParams(queryFor(identity))),
    client_diamonds: "0",
  })}`;
  const configRes = await fetch(configUrl, {
    method: "GET",
    headers: providerHeaders(identity, providerToken),
  });
  const config = await readProviderResponse(configRes);
  const clientDiamonds = config?.account_info?.diamonds ?? 0;

  const prompt = body.prompt;
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("prompt is required.");

  let width, height, ratio;
  if (body.width != null && body.height != null) {
    width = Number(body.width);
    height = Number(body.height);
    ratio = ratioFromSize(width, height);
  } else if (body.ratio) {
    ratio = String(body.ratio);
    if (!RATIOS[ratio]) throw new Error(`Unsupported ratio. Allowed: ${Object.keys(RATIOS).join(", ")}`);
    [width, height] = RATIOS[ratio];
  } else {
    ratio = "16:9";
    [width, height] = RATIOS[ratio];
  }

  const duration = Number(body.duration ?? 5);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("duration must be a positive number.");

  // A public image URL is passed straight to the provider as prompt_image.
  // Do not download/re-upload it: that upload endpoint was returning HTTP 413.
  // Data URLs and raw base64 are still uploaded through the provider upload API.
  let imageUrl = null;
  if (body.image) {
    const parsedImage = parseImageInput(body.image);
    imageUrl = parsedImage.url
      ? assertPublicImageUrl(parsedImage.url).toString()
      : await uploadImage(body.image, identity, providerToken);
  }

  const payload = {
    device_id: identity.device_id,
    prompt,
    prompt_translated: prompt,
    negative_prompt: body.negative_prompt || "",
    model_id: "static",
    work_type: imageUrl ? "image2video_wan" : "text2video_wan",
    width,
    height,
    seed: body.seed ?? crypto.randomInt(0, 1_000_000_000_000),
    priority: 0,
    has_face: false,
    batch_size: 1,
    steps: 40,
    cfg_scale: 7,
    is4k: false,
    client_diamonds: clientDiamonds,
    ratio,
    style: "",
    video_width: width,
    video_height: height,
    video_duration: duration,
    duration,
  };
  if (imageUrl) payload.prompt_image = imageUrl;

  const url = `${HOSTS.async}/api/v1/async_task/add?${queryFor(identity)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { ...providerHeaders(identity, providerToken), "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const raw = await readProviderResponse(res);
  const taskId = raw.task_id || raw.data?.task_id;
  if (!taskId) {
    const error = new Error("Provider response did not contain task_id.");
    error.provider = raw;
    throw error;
  }
  identity.task_id = taskId;
  return { task_id: taskId, state: makeState(identity, providerToken), raw };
}

async function status(body) {
  const identity = readState(body.state);
  const providerToken = body.token || identity.token || null;
  const taskId = body.task_id || identity.task_id;
  if (!taskId) throw new Error("task_id is required (or pass the state returned by /api/generate).");

  const url = `${HOSTS.async}/api/v1/async_task/batch-status?${queryFor(identity)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { ...providerHeaders(identity, providerToken), "content-type": "application/json" },
    body: JSON.stringify({ task_ids: [taskId] }),
  });
  const raw = await readProviderResponse(res);
  const tasks = Array.isArray(raw) ? raw : (raw.tasks || []);
  const task = tasks.find(item => item.task_id === taskId) || raw;
  return { task, state: makeState(identity, providerToken), raw };
}

async function upload(body) {
  const identity = readState(body.state);
  const providerToken = body.token || identity.token || null;
  if (!body.image) throw new Error("image is required.");
  const imageUrl = await uploadImage(body.image, identity, providerToken);
  return { image_url: imageUrl, state: makeState(identity, providerToken) };
}

export default async (request) => {
  const method = request.method || "GET";
  const route = new URL(request.url).pathname.replace(/\\/+$/, "").split("/").pop();

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...JSON_HEADERS,
        "access-control-allow-headers": "Authorization, Content-Type",
        "access-control-allow-methods": "GET, POST, OPTIONS",
      },
    });
  }

  const auth = authorized(request);
  if (!auth.ok) return response(auth.status, { error: auth.error });

  try {
    if (route === "health" && method === "GET") {
      return response(200, { ok: true, service: "wan_test_api" });
    }
    if (method !== "POST") return response(405, { error: "Use POST for this endpoint." });

    const body = await request.json();
    if (route === "generate") return response(200, await generate(body));
    if (route === "status") return response(200, await status(body));
    if (route === "upload") return response(200, await upload(body));
    return response(404, { error: "Unknown endpoint. Use /api/generate, /api/status, /api/upload, or GET /api/health." });
  } catch (error) {
    const statusCode = error.status || 400;
    return response(statusCode, {
      error: error.message || "Request failed.",
      ...(error.provider ? { provider: error.provider } : {}),
    });
  }
};
