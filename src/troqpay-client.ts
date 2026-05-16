const DEFAULT_BASE_URL = "https://api.troqpay.com";
const DEFAULT_TIMEOUT_MS = 30_000;
const CLIENT_HEADER = "troqpay-agent-plugin/0.1.1";

type FetchLike = typeof fetch;

type RequestOptions = {
  idempotencyKey?: string;
  requestId?: string;
  signal?: AbortSignal;
};

type TroqpayClientOptions = {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
};

type ApiRequestOptions = RequestOptions & {
  method: "GET" | "POST";
  path: string;
  body?: unknown;
};

type TroqpayErrorBody = {
  type: string;
  code: string;
  message: string;
  requestId?: string;
};

type TroqpayErrorResponse = {
  error?: TroqpayErrorBody;
};

export type CheckoutCustomerInput = {
  name: string;
  email?: string;
  document?: string;
  phone?: string;
};

export type CreateCheckoutParams = {
  amount: number;
  currency?: "BRL";
  description?: string;
  externalId?: string;
  expiresIn?: number;
  customer?: CheckoutCustomerInput;
  metadata?: Record<string, string>;
};

export type CreateWithdrawalParams = {
  rail: "BRL_PIX" | "USDT_WALLET";
  amount: string;
};

export class TroqpayAPIError extends Error {
  readonly name = "TroqpayAPIError";
  readonly status: number;
  readonly requestId: string | null;
  readonly type: string | null;
  readonly code: string | null;
  readonly responseBody: unknown;

  constructor(options: {
    status: number;
    requestId: string | null;
    error?: TroqpayErrorBody;
    responseBody?: unknown;
  }) {
    super(
      options.error?.message ??
        `troqpay API request failed with status ${options.status}`
    );

    this.status = options.status;
    this.requestId = options.error?.requestId ?? options.requestId;
    this.type = options.error?.type ?? null;
    this.code = options.error?.code ?? null;
    this.responseBody = options.responseBody;
  }
}

class TroqpayConfigurationError extends Error {
  readonly name = "TroqpayConfigurationError";
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmedBaseUrl = baseUrl.trim();
  let url: URL;

  try {
    url = new URL(trimmedBaseUrl);
  } catch {
    throw new TroqpayConfigurationError("`baseUrl` must be a valid URL.");
  }

  const isLocalhost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);

  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocalhost)) {
    throw new TroqpayConfigurationError(
      "`baseUrl` must use https unless it points to localhost."
    );
  }

  url.hash = "";
  url.search = "";
  url.pathname = url.pathname.replace(/\/+$/, "");

  return url.toString().replace(/\/$/, "");
}

function getFetch(fetchImpl?: FetchLike): FetchLike {
  if (fetchImpl) {
    return fetchImpl;
  }

  if (typeof globalThis.fetch !== "function") {
    throw new TroqpayConfigurationError(
      "No fetch implementation found. Use Node.js 20+ or pass `fetch` in the client options."
    );
  }

  return globalThis.fetch.bind(globalThis);
}

async function parseResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function createTimeoutSignal(
  timeoutMs: number,
  signal?: AbortSignal
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const abort = () => controller.abort(signal?.reason);

  if (signal?.aborted) {
    abort();
  } else {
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

function normalizeTimeoutMs(timeoutMs?: number): number {
  if (timeoutMs === undefined) {
    return DEFAULT_TIMEOUT_MS;
  }

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TroqpayConfigurationError("`timeoutMs` must be a positive number.");
  }

  return timeoutMs;
}

export class Troqpay {
  readonly checkouts = {
    create: (params: CreateCheckoutParams, requestOptions?: RequestOptions) =>
      this.request({
        method: "POST",
        path: "/v1/checkouts",
        body: params,
        ...requestOptions,
      }),
    retrieve: (checkoutId: string, requestOptions?: RequestOptions) =>
      this.request({
        method: "GET",
        path: `/v1/checkouts/${encodeURIComponent(checkoutId)}`,
        ...requestOptions,
      }),
  };

  readonly balance = {
    retrieve: (requestOptions?: RequestOptions) =>
      this.request({
        method: "GET",
        path: "/v1/balance",
        ...requestOptions,
      }),
  };

  readonly withdrawals = {
    create: (
      params: CreateWithdrawalParams,
      requestOptions: RequestOptions & { idempotencyKey: string }
    ) => {
      if (!requestOptions?.idempotencyKey?.trim()) {
        throw new TroqpayConfigurationError(
          "`idempotencyKey` is required when creating withdrawals."
        );
      }

      return this.request({
        method: "POST",
        path: "/v1/withdrawals",
        body: params,
        ...requestOptions,
      });
    },
    retrieve: (withdrawalId: string, requestOptions?: RequestOptions) =>
      this.request({
        method: "GET",
        path: `/v1/withdrawals/${encodeURIComponent(withdrawalId)}`,
        ...requestOptions,
      }),
  };

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: TroqpayClientOptions) {
    const apiKey = options.apiKey?.trim();

    if (!apiKey) {
      throw new TroqpayConfigurationError("`apiKey` is required.");
    }

    this.apiKey = apiKey;
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
    this.timeoutMs = normalizeTimeoutMs(options.timeoutMs);
    this.fetchImpl = getFetch(options.fetch);
  }

  private async request<T = unknown>(options: ApiRequestOptions): Promise<T> {
    const headers = new Headers({
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json",
      "X-Troqpay-Client": CLIENT_HEADER,
    });

    if (options.body !== undefined) {
      headers.set("Content-Type", "application/json");
    }

    const idempotencyKey = options.idempotencyKey?.trim();

    if (idempotencyKey) {
      headers.set("Idempotency-Key", idempotencyKey);
    }

    const requestId = options.requestId?.trim();

    if (requestId) {
      headers.set("Request-Id", requestId);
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
        const errorResponse = responseBody as TroqpayErrorResponse;
        const requestId =
          response.headers.get("Request-Id") ??
          response.headers.get("X-Request-Id") ??
          null;

        throw new TroqpayAPIError({
          status: response.status,
          requestId,
          error: errorResponse.error,
          responseBody,
        });
      }

      return responseBody as T;
    } finally {
      timeout.dispose();
    }
  }
}
