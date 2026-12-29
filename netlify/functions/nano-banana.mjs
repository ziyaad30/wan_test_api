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
        ...SpoofHead(),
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

  async _getImageData(imageUrl) {
    try {
      const response = await axios.get(imageUrl, {
        responseType: "arraybuffer",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          Referer: new URL(imageUrl).origin,
        },
      });
      const filename = imageUrl.split("/").pop() || "image.jpg";
      return {
        buffer: Buffer.from(response.data),
        filename,
      };
    } catch (error) {
      throw new Error("Gagal mendapatkan data gambar dari URL.");
    }
  }

  async _ensureAuth() {
    if (this.csrfToken) return;

    try {
      const response = await this.api.get("/api/auth/csrf", {
        headers: { "content-type": "application/json" },
      });

      this.csrfToken = response.data?.csrfToken;
      const receivedCookies = response.headers["set-cookie"];

      if (!this.csrfToken || !receivedCookies) {
        throw new Error("Respons CSRF tidak valid.");
      }

      // Set-Cookie attributes (Path, HttpOnly, SameSite, etc.) must not
      // be sent back in the Cookie request header. Keep only name=value pairs.
      this.cookies = receivedCookies
        .map((cookie) => cookie.split(";", 1)[0].trim())
        .filter(Boolean)
        .join("; ");

      if (!this.cookies) {
        throw new Error("Respons CSRF tidak berisi cookie yang valid.");
      }

      this.api.defaults.headers.common["cookie"] = this.cookies;
    } catch (error) {
      const message = error.response?.data?.message || error.message;
      throw new Error(`Otentikasi awal gagal: ${message}`);
    }
  }

  async _saveTask(response, type) {
    // The upstream normally returns data.data.taskId. Accept the common
    // top-level and snake_case variants too, but never encrypt an empty ID.
    const providerData = response?.data;
    const taskId =
      providerData?.data?.taskId ??
      providerData?.data?.task_id ??
      providerData?.taskId ??
      providerData?.task_id;

    if (typeof taskId !== "string" || !taskId.trim()) {
      const detail =
        providerData?.message ||
        providerData?.error ||
        "The provider response did not contain a task ID.";
      const shape = {
        topLevelKeys: providerData && typeof providerData === "object"
          ? Object.keys(providerData)
          : [],
        dataKeys: providerData?.data && typeof providerData.data === "object"
          ? Object.keys(providerData.data)
          : [],
      };
      throw new Error(`Nano Banana did not return a task ID: ${detail} (response shape: ${JSON.stringify(shape)})`);
    }

    const task_id = await this.enc({
      taskId,
      token: this.csrfToken,
      id: this.fingerprintId,
      cookie: this.cookies,
      type,
    });

    return { task_id, token: this.csrfToken };
  }

  async txt2img({ prompt, ...rest }) {
    try {
      await this._ensureAuth();

      const payload = {
        prompt,
        aspectRatio: rest?.aspectRatio || "1:1",
        imageCount: rest?.imageCount || 1,
        fingerprintId: this.fingerprintId,
      };

      const response = await this.api.post("/api/gen-text-to-image", payload, {
        headers: {
          "content-type": "application/json",
          "x-fingerprint-id": this.fingerprintId,
        },
      });

      return await this._saveTask(response, "txt2img");
    } catch (error) {
      const message = error.response?.data?.message || error.message;
      throw new Error(message);
    }
  }

  async img2img({ prompt, imageUrl, ...rest }) {
    try {
      await this._ensureAuth();

      const { buffer, filename } = await this._getImageData(imageUrl);
      const formData = new FormData();
      formData.append("image", buffer, filename);
      formData.append("prompt", prompt);
      formData.append("type", rest?.type || "Anime to Real");
      formData.append("aspectRatio", rest?.aspectRatio || "2:3");
      formData.append("fingerprintId", this.fingerprintId);
      formData.append("imageCount", rest?.imageCount || 1);

      const response = await this.api.post("/api/gen-ghibli-image-4o", formData, {
        headers: { ...formData.getHeaders() },
      });

      return await this._saveTask(response, "img2img");
    } catch (error) {
      const message = error.response?.data?.message || error.message;
      throw new Error(message);
    }
  }

  async status({ task_id, token: suppliedToken }) {
    const saved = await this.dec(task_id);
    const { taskId, token: savedToken, id, cookie, type } = saved;
    const token = suppliedToken || savedToken;

    if (!token || !taskId) {
      throw new Error("Membutuhkan taskId dan token untuk memeriksa status.");
    }

    this.csrfToken = token;
    this.api.defaults.headers.common["cookie"] = cookie;

    try {
      await this._ensureAuth();

      const endpoint = type === "txt2img"
        ? "/api/gen-text-to-image"
        : "/api/gen-ghibli-image-4o";

      const params = new URLSearchParams({
        taskId,
        fingerprintId: id,
      });

      const response = await this.api.get(`${endpoint}?${params}`);
      return response.data;
    } catch (error) {
      const message = error.response?.data?.message || error.message;
      throw new Error(message);
    }
  }
}
