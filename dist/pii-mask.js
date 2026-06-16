/**
 * [privacy/art46 — minimização] Mascaramento de PII na saída das ferramentas MCP.
 *
 * A saída de uma ferramenta MCP é entregue a um LLM/agente. PII do comprador
 * (e-mail, CPF/CNPJ, telefone, nome de pessoa) NÃO deve trafegar em claro.
 *
 * Duas camadas:
 *  1. allowlist por nome de chave conhecida (email, customerDocument, ...);
 *  2. [A4] detecção semântica POR VALOR — pega PII sob chaves inesperadas
 *     (ex.: recipientEmail, ownerTaxId) que a allowlist por chave não cobre.
 *
 * Lógica pura e sem efeitos colaterais — isolada do servidor MCP para ser testável.
 */
export const maskEmail = (v) => {
    const at = v.indexOf("@");
    return at > 0 ? `${v[0]}***@${v.slice(at + 1)}` : "***";
};
export const maskDigits = (v, keep) => {
    const d = v.replace(/\D/g, "");
    return d.length > keep ? `***${d.slice(-keep)}` : "***";
};
export const maskName = (v) => {
    const parts = v.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0)
        return "***";
    // 1 token (ex.: "João"): primeira letra + reticências — não devolver o nome cru.
    if (parts.length === 1)
        return parts[0].length <= 2 ? "***" : `${parts[0][0]}***`;
    return `${parts[0]} ${parts[parts.length - 1][0]}.`;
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
// [A4 — defesa em profundidade] Detecção semântica por valor para chaves inesperadas.
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RE_CPF = /^\d{3}\.?\d{3}\.?\d{3}-?\d{2}$/; // 11 dígitos (com/sem máscara)
const RE_CNPJ = /^\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}$/; // 14 dígitos
// telefone: internacional com "+", OU formatado com DDD/parênteses/separador.
// Exige formatação/"+" para NÃO mascarar IDs/timestamps de dígitos crus (ex.: epoch de 13).
const RE_PHONE = /^\+\d[\d\s().-]{7,}$|^\(?\d{2,3}\)?[\s.-]\d{4,5}[\s.-]?\d{4}$/;
export function maskByValue(v) {
    const t = v.trim();
    if (RE_EMAIL.test(t))
        return maskEmail(t);
    if (RE_CNPJ.test(t))
        return maskDigits(t, 2);
    if (RE_CPF.test(t))
        return maskDigits(t, 2);
    const digits = t.replace(/\D/g, "");
    if (RE_PHONE.test(t) && digits.length >= 10 && digits.length <= 13)
        return maskDigits(t, 4);
    return v; // não parece PII → passa em claro
}
export function maskPiiDeep(value, parentKey) {
    if (Array.isArray(value))
        return value.map((item) => maskPiiDeep(item, parentKey));
    if (value && typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            if (typeof v === "string") {
                const lower = k.toLowerCase();
                const isPersonName = lower === "name" &&
                    PERSON_PARENTS.has((parentKey ?? "").toLowerCase());
                if (lower in PII_MASKERS)
                    out[k] = PII_MASKERS[lower](v);
                else if (isPersonName)
                    out[k] = maskName(v);
                else
                    out[k] = maskByValue(v); // chave desconhecida → detecção por valor
            }
            else {
                out[k] = maskPiiDeep(v, k);
            }
        }
        return out;
    }
    return value;
}
