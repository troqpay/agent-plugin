const DEFAULT_BASE_URL = "https://api.troqpay.com";
const DEFAULT_TIMEOUT_MS = 30_000;
const CLIENT_HEADER = "troqpay-agent-plugin/0.1.0";
export class TroqpayAPIError extends Error {
    name = "TroqpayAPIError";
    status;
    requestId;
    type;
    code;
    responseBody;
    constructor(options) {
        super(options.error?.message ??
            `troqpay API request failed with status ${options.status}`);
        this.status = options.status;
        this.requestId = options.error?.requestId ?? options.requestId;
        this.type = options.error?.type ?? null;
        this.code = options.error?.code ?? null;
        this.responseBody = options.responseBody;
    }
}
class TroqpayConfigurationError extends Error {
    name = "TroqpayConfigurationError";
}
function normalizeBaseUrl(baseUrl) {
    return baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
}
function getFetch(fetchImpl) {
    if (fetchImpl) {
        return fetchImpl;
    }
    if (typeof globalThis.fetch !== "function") {
        throw new TroqpayConfigurationError("No fetch implementation found. Use Node.js 20+ or pass `fetch` in the client options.");
    }
    return globalThis.fetch.bind(globalThis);
}
async function parseResponseBody(response) {
    const text = await response.text();
    if (!text) {
        return null;
    }
    try {
        return JSON.parse(text);
    }
    catch {
        return text;
    }
}
function createTimeoutSignal(timeoutMs, signal) {
    const controller = new AbortController();
    let timeout;
    const abort = () => controller.abort(signal?.reason);
    if (signal?.aborted) {
        abort();
    }
    else {
        signal?.addEventListener("abort", abort, { once: true });
        timeout = setTimeout(() => controller.abort(), timeoutMs);
    }
    return {
        signal: controller.signal,
        dispose: () => {
            if (timeout) {
                clearTimeout(timeout);
            }
            signal?.removeEventListener("abort", abort);
        },
    };
}
export class Troqpay {
    checkouts = {
        create: (params, requestOptions) => this.request({
            method: "POST",
            path: "/v1/checkouts",
            body: params,
            ...requestOptions,
        }),
        retrieve: (checkoutId, requestOptions) => this.request({
            method: "GET",
            path: `/v1/checkouts/${encodeURIComponent(checkoutId)}`,
            ...requestOptions,
        }),
    };
    balance = {
        retrieve: (requestOptions) => this.request({
            method: "GET",
            path: "/v1/balance",
            ...requestOptions,
        }),
    };
    withdrawals = {
        create: (params, requestOptions) => this.request({
            method: "POST",
            path: "/v1/withdrawals",
            body: params,
            ...requestOptions,
        }),
        retrieve: (withdrawalId, requestOptions) => this.request({
            method: "GET",
            path: `/v1/withdrawals/${encodeURIComponent(withdrawalId)}`,
            ...requestOptions,
        }),
    };
    apiKey;
    baseUrl;
    timeoutMs;
    fetchImpl;
    constructor(options) {
        if (!options.apiKey?.trim()) {
            throw new TroqpayConfigurationError("`apiKey` is required.");
        }
        this.apiKey = options.apiKey;
        this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
        this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        this.fetchImpl = getFetch(options.fetch);
    }
    async request(options) {
        const headers = new Headers({
            Authorization: `Bearer ${this.apiKey}`,
            Accept: "application/json",
            "X-Troqpay-Client": CLIENT_HEADER,
        });
        if (options.body !== undefined) {
            headers.set("Content-Type", "application/json");
        }
        if (options.idempotencyKey) {
            headers.set("Idempotency-Key", options.idempotencyKey);
        }
        if (options.requestId) {
            headers.set("Request-Id", options.requestId);
        }
        const timeout = createTimeoutSignal(this.timeoutMs, options.signal);
        try {
            const response = await this.fetchImpl(`${this.baseUrl}${options.path}`, {
                method: options.method,
                headers,
                body: options.body === undefined ? undefined : JSON.stringify(options.body),
                signal: timeout.signal,
            });
            const responseBody = await parseResponseBody(response);
            if (!response.ok) {
                const errorResponse = responseBody;
                const requestId = response.headers.get("Request-Id") ??
                    response.headers.get("X-Request-Id") ??
                    null;
                throw new TroqpayAPIError({
                    status: response.status,
                    requestId,
                    error: errorResponse.error,
                    responseBody,
                });
            }
            return responseBody;
        }
        finally {
            timeout.dispose();
        }
    }
}
