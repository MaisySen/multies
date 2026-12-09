/** Minimal Mnet Device Bridge HTTP client built solely on Node 22 global fetch. */
export class MultiesBridgeClient {
  constructor({ serverUrl, token = "" }) {
    if (!serverUrl || !/^https?:\/\//i.test(serverUrl)) {
      throw new Error("serverUrl must start with http:// or https://");
    }
    this.serverUrl = serverUrl.replace(/\/+$/, "");
    this.token = token;
  }

  async getConfig() {
    return this.#request("GET", "/api/config");
  }

  async listDevices() {
    if (!this.token) throw new Error("Bearer token is required for /api/mnet/devices");
    return this.#request("GET", "/api/mnet/devices");
  }

  async checkCapability(workspaceId) {
    if (!this.token) throw new Error("Bearer token is required for /api/mnet/check");
    return this.#request("POST", "/api/mnet/check", {
      workspaceId,
      capability: "list",
    });
  }

  async #request(method, path, body) {
    const headers = { accept: "application/json" };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${this.serverUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      throw new Error(`Bridge request ${method} ${path} failed (${res.status}): ${JSON.stringify(json)}`);
    }
    return json;
  }
}
