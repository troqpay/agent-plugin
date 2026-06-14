#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Troqpay, TroqpayAPIError } from "./troqpay-client.js";
const metadataSchema = z
    .record(z.string().min(1).max(64), z.string().max(500))
    .refine((metadata) => Object.keys(metadata).length <= 20, {
    message: "metadata supports up to 20 keys",
})
    .optional();
const customerSchema = z
    .object({
    name: z.string().min(1).max(120),
    email: z.string().email().max(254).optional(),
    document: z.string().min(3).max(32).optional(),
    phone: z.string().min(8).max(32).optional(),
})
    .optional();
function getClient() {
    const apiKey = process.env.TROQPAY_API_KEY;
    if (!apiKey) {
        throw new Error("TROQPAY_API_KEY is required. Set it to a trq_test_ or trq_live_ key.");
    }
    return new Troqpay({
        apiKey,
        baseUrl: process.env.TROQPAY_BASE_URL,
    });
}
// [privacy/art46 — minimização] A ferramenta MCP entrega o resultado a um LLM/agente.
// PII do comprador (CPF/e-mail/telefone/nome) NÃO deve trafegar em claro para o modelo.
// Mascaramos por chave conhecida, em profundidade; chaves não-PII (ex.: balance) passam.
const maskEmail = (v) => {
    const at = v.indexOf("@");
    return at > 0 ? `${v[0]}***@${v.slice(at + 1)}` : "***";
};
const maskDigits = (v, keep) => {
    const d = v.replace(/\D/g, "");
    return d.length > keep ? `***${d.slice(-keep)}` : "***";
};
const maskName = (v) => {
    const parts = v.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0)
        return "***";
    return parts.length > 1
        ? `${parts[0]} ${parts[parts.length - 1][0]}.`
        : parts[0];
};
const PII_MASKERS = {
    email: maskEmail,
    customeremail: maskEmail,
    document: (v) => maskDigits(v, 2),
    customerdocument: (v) => maskDigits(v, 2),
    cpf: (v) => maskDigits(v, 2),
    cnpj: (v) => maskDigits(v, 2),
    taxid: (v) => maskDigits(v, 2),
    phone: (v) => maskDigits(v, 4),
    customerphone: (v) => maskDigits(v, 4),
    phonee164: (v) => maskDigits(v, 4),
    customername: maskName,
    fullname: maskName,
    payername: maskName,
};
// "name" puro só é PII quando aninhado num objeto de PESSOA (não mascara merchant/product name).
const PERSON_PARENTS = new Set([
    "customer",
    "payer",
    "buyer",
    "holder",
    "responsibleparty",
    "beneficialowner",
]);
function maskPiiDeep(value, parentKey) {
    if (Array.isArray(value))
        return value.map((item) => maskPiiDeep(item, parentKey));
    if (value && typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            const lower = k.toLowerCase();
            const isPersonName = lower === "name" && PERSON_PARENTS.has((parentKey ?? "").toLowerCase());
            if (typeof v === "string" && (lower in PII_MASKERS || isPersonName)) {
                out[k] = isPersonName ? maskName(v) : PII_MASKERS[lower](v);
            }
            else {
                out[k] = maskPiiDeep(v, k);
            }
        }
        return out;
    }
    return value;
}
function asToolResult(data) {
    return {
        content: [
            {
                type: "text",
                text: JSON.stringify(maskPiiDeep(data), null, 2),
            },
        ],
    };
}
function asToolError(error) {
    if (error instanceof TroqpayAPIError) {
        return {
            isError: true,
            content: [
                {
                    type: "text",
                    text: JSON.stringify({
                        status: error.status,
                        type: error.type,
                        code: error.code,
                        message: error.message,
                        requestId: error.requestId,
                    }, null, 2),
                },
            ],
        };
    }
    return {
        isError: true,
        content: [
            {
                type: "text",
                text: error instanceof Error ? error.message : String(error),
            },
        ],
    };
}
function areWithdrawalToolsEnabled() {
    return process.env.TROQPAY_ENABLE_WITHDRAWALS === "true";
}
const server = new McpServer({
    name: "troqpay",
    version: "0.1.2",
});
server.registerTool("troqpay_create_checkout", {
    title: "Create troqpay checkout",
    description: "Create a Pix checkout in troqpay. Use only from trusted backend or agent environments.",
    inputSchema: {
        amount: z.number().int().positive().describe("Amount in BRL cents."),
        description: z.string().min(1).max(255).optional(),
        externalId: z.string().min(1).max(255).optional(),
        expiresIn: z.number().int().min(900).max(86400).optional(),
        customer: customerSchema,
        metadata: metadataSchema,
        idempotencyKey: z
            .string()
            .min(1)
            .optional()
            .describe("Stable key such as order_1001."),
    },
}, async (input) => {
    try {
        const { idempotencyKey, ...params } = input;
        const checkout = await getClient().checkouts.create(params, {
            idempotencyKey,
        });
        return asToolResult(checkout);
    }
    catch (error) {
        return asToolError(error);
    }
});
server.registerTool("troqpay_get_checkout", {
    title: "Get troqpay checkout",
    description: "Retrieve a troqpay checkout by id.",
    inputSchema: {
        checkoutId: z.string().min(1),
    },
}, async ({ checkoutId }) => {
    try {
        return asToolResult(await getClient().checkouts.retrieve(checkoutId));
    }
    catch (error) {
        return asToolError(error);
    }
});
server.registerTool("troqpay_get_balance", {
    title: "Get troqpay balance",
    description: "Retrieve the aggregate troqpay balance for the API key.",
    inputSchema: {},
}, async () => {
    try {
        return asToolResult(await getClient().balance.retrieve());
    }
    catch (error) {
        return asToolError(error);
    }
});
if (areWithdrawalToolsEnabled()) {
    server.registerTool("troqpay_create_withdrawal", {
        title: "Create troqpay withdrawal",
        description: "Create a production withdrawal request. Requires a live key, approved account, approved destination and Idempotency-Key.",
        inputSchema: {
            rail: z.enum(["BRL_PIX", "USDT_WALLET"]),
            amount: z
                .string()
                .min(1)
                .describe("Decimal BRL amount, for example 100.00."),
            idempotencyKey: z.string().min(1),
        },
    }, async ({ idempotencyKey, ...params }) => {
        try {
            return asToolResult(await getClient().withdrawals.create(params, { idempotencyKey }));
        }
        catch (error) {
            return asToolError(error);
        }
    });
    server.registerTool("troqpay_get_withdrawal", {
        title: "Get troqpay withdrawal",
        description: "Retrieve a troqpay withdrawal by id.",
        inputSchema: {
            withdrawalId: z.string().min(1),
        },
    }, async ({ withdrawalId }) => {
        try {
            return asToolResult(await getClient().withdrawals.retrieve(withdrawalId));
        }
        catch (error) {
            return asToolError(error);
        }
    });
}
const transport = new StdioServerTransport();
await server.connect(transport);
