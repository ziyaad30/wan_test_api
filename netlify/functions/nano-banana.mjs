import axios from "axios";
import FormData from "form-data";
import crypto from "node:crypto";
import { enc, dec } from "./lib/encoder.mjs";
import SpoofHead from "./lib/spoof-head.mjs";

const BASE_URL = "https://nanobananaai.org";

export class NanoBananaAI {
  constructor(config = {}) {
    this.baseURL = config.baseURL || BASE_URL;
    this.csrfToken = null;
    this.cookies = null;
    this.fingerprintId = crypto.randomBytes(16).toString("hex");
    this.spoofHeaders = SpoofHead();
    this.api = axios.create({
      baseURL: this.baseURL,
      headers: {
        accept: "*/*",
        "accept-language": "id-ID",
        origin: this.baseURL,
        referer: `${this.baseURL}/`,
        "sec-ch-ua": '"Chromium";v="127", "Not)A;Brand";v="99", "Microsoft Edge Simulate";v="127", "Lemur";v="127"',
        "sec-ch-ua-mobile": "?1",
        "sec-ch-ua-platform": '"Android"',
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        "user-agent": "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Mobile Safari/537.36",
        ...(config.headers || {}),
        ...this.spoofHeaders,
      },
    });
  }

  async enc(data) {
    const result = await enc({ data, method: "combined" });
    return result.uuid;
  }

  async dec(uuid) {
    const result = await dec({ uuid, method: "combined" });
    return result.text;
  }

  async _ensureAuth() {
    if (this.csrfToken && this.cookies) return;
    try {
      const response = await this.api.get("/api/auth/csrf", {
        headers: { "content-type": "application/json" },
      });
      this.csrfToken = response.data?.csrfToken;
      const setCookies = response.headers?.["set-cookie"];
      if (!this.csrfToken || !Array.isArray(setCookies) || setCookies.length === 0) {
        throw new Error("CSRF response did not contain a token and session cookies.");
      }
      this.cookies = setCookies
        .map((cookie) => cookie.split(";", 1)[0].trim())
        .filter(Boolean)
        .join("; ");
      if (!this.cookies) throw new Error("CSRF response contained no usable cookies.");
      this.api.defaults.headers.common.cookie = this.cookies;
    } catch (error) {
      const message = error.response?.data?.message || error.message;
      throw new Error(`Initial authentication failed: ${message}`);
    }
  }

  _assertTaskResponse(response, action) {
    const taskId = response?.data?.data?.taskId;
    if (!taskId) {
      const detail = response?.data?.message || response?.data?.msg ||
        (response?.data ? JSON.stringify(response.data) : "Empty provider response");
      throw new Error(`Nano Banana ${action} failed: ${detail}`);
    }
    return taskId;
  }

  async _makeTaskToken(taskId, type) {
    return this.enc({
      taskId,
      token: this.csrfToken,
      id: this.fingerprintId,
      cookie: this.cookies,
      spoofHeaders: this.spoofHeaders,
      type,
    });
  }

  async txt2img({ prompt, ...rest }) {
    if (typeof prompt !== "string" || !prompt.trim()) throw new Error("prompt is required.");
    await this._ensureAuth();
    const payload = {
      prompt,
      aspectRatio: rest.aspectRatio || "1:1",
      imageCount: rest.imageCount || 1,
      fingerprintId: this.fingerprintId,
    };
    const response = await this.api.post("/api/gen-text-to-image", payload, {
      headers: {
        "content-type": "application/json",
        "x-fingerprint-id": this.fingerprintId,
      },
    });
    return this._makeTaskToken(this._assertTaskResponse(response, "txt2img"), "txt2img");
  }

  async _getImageData(imageUrl) {
    let url;
    try {
      url = new URL(imageUrl);
    } catch {
      throw new Error("imageUrl must be a valid HTTP or HTTPS URL.");
    }
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error("imageUrl must use HTTP or HTTPS.");
    }
    const host = url.hostname.toLowerCase();
    if (
      host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host === "127.0.0.1" || host === "::1" || host.startsWith("10.") ||
      host.startsWith("192.168.") || /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === "169.254.169.254"
    ) {
      throw new Error("Private and local image URLs are not allowed.");
    }
    const response = await axios.get(url.href, {
      responseType: "arraybuffer",
      maxRedirects: 0,
      maxContentLength: 15 * 1024 * 1024,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/127.0.0.0 Safari/537.36",
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        Referer: url.origin,
      },
    });
    const mime = String(response.headers["content-type"] || "").split(";")[0].trim();
    if (!mime.startsWith("image/")) throw new Error("imageUrl did not return an image.");
    const buffer = Buffer.from(response.data);
    if (!buffer.length) throw new Error("Downloaded image is empty.");
    if (buffer.length > 15 * 1024 * 1024) throw new Error("Image exceeds the 15 MB limit.");
    const filename = decodeURIComponent(url.pathname.split("/").pop() || "image.jpg")
      .replace(/[^a-zA-Z0-9._-]/g, "_");
    return { buffer, filename };
  }

  async img2img({ prompt, imageUrl, ...rest }) {
    if (typeof prompt !== "string" || !prompt.trim()) throw new Error("prompt is required.");
    if (typeof imageUrl !== "string" || !imageUrl.trim()) throw new Error("imageUrl is required.");
    await this._ensureAuth();
    const { buffer, filename } = await this._getImageData(imageUrl);
    const formData = new FormData();
    formData.append("image", buffer, filename);
    formData.append("prompt", prompt);
    formData.append("type", rest.type || "Anime to Real");
    formData.append("aspectRatio", rest.aspectRatio || "2:3");
    formData.append("fingerprintId", this.fingerprintId);
    formData.append("imageCount", String(rest.imageCount || 1));

    const response = await this.api.post("/api/gen-ghibli-image-4o", formData, {
      headers: {
        ...formData.getHeaders(),
        "x-fingerprint-id": this.fingerprintId,
      },
      maxBodyLength: Infinity,
    });
    return this._makeTaskToken(this._assertTaskResponse(response, "img2img"), "img2img");
  }

  async status({ task_id }) {
    const saved = await this.dec(task_id);
    const { taskId, token, id, cookie, spoofHeaders, type } = saved;
    if (!token || !taskId || !id || !cookie) {
      throw new Error("task_id does not contain the required Nano Banana session state.");
    }
    this.csrfToken = token;
    this.fingerprintId = id;
    this.cookies = cookie;
    if (spoofHeaders && typeof spoofHeaders === "object") {
      this.spoofHeaders = spoofHeaders;
      for (const [key, value] of Object.entries(spoofHeaders)) {
        this.api.defaults.headers.common[key] = value;
      }
    }
    this.api.defaults.headers.common.cookie = cookie;
    await this._ensureAuth();

    const endpoint = type === "txt2img"
      ? "/api/gen-text-to-image"
      : "/api/gen-ghibli-image-4o";
    const params = new URLSearchParams({ taskId, fingerprintId: id });
    const response = await this.api.get(`${endpoint}?${params.toString()}`);
    return response.data;
  }
}
