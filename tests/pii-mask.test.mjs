import test from "node:test";
import assert from "node:assert/strict";
import { maskPiiDeep, maskName, maskByValue } from "../dist/pii-mask.js";

test("allowlist por chave mascara email/documento/telefone", () => {
  const out = maskPiiDeep({
    email: "joao@acme.com",
    customerDocument: "12345678901",
    phone: "+5511999998888",
  });
  assert.equal(out.email, "j***@acme.com");
  assert.equal(out.customerDocument, "***01");
  assert.equal(out.phone, "***8888");
});

test("nome de pessoa mascarado; merchant/product name passa em claro", () => {
  const out = maskPiiDeep({
    customer: { name: "João Silva" },
    product: { name: "Plano Pro" },
  });
  assert.equal(out.customer.name, "João S.");
  assert.equal(out.product.name, "Plano Pro");
});

test("[A4] detecção por valor: PII sob chave DESCONHECIDA é mascarada", () => {
  const out = maskPiiDeep({
    recipientEmail: "maria@x.com", // chave fora da allowlist
    ownerTaxId: "12345678901", // CPF cru
    contactPhone: "(11) 98888-7777", // telefone formatado
  });
  assert.equal(out.recipientEmail, "m***@x.com");
  assert.equal(out.ownerTaxId, "***01");
  assert.equal(out.contactPhone, "***7777");
});

test("[A4] nome de palavra única não vaza cru", () => {
  assert.equal(maskName("João"), "J***");
  assert.equal(maskName("Jo"), "***");
  assert.equal(maskName("Maria Aparecida Souza"), "Maria S.");
});

test("não-PII passa em claro (sem falso positivo)", () => {
  const out = maskPiiDeep({
    status: "paid",
    amountInCents: 1000,
    id: "chk_abc123XYZ",
    balance: "100.00",
    createdAtMillis: "1718000000000", // epoch 13 dígitos — NÃO é telefone
  });
  assert.equal(out.status, "paid");
  assert.equal(out.id, "chk_abc123XYZ");
  assert.equal(out.balance, "100.00");
  assert.equal(out.createdAtMillis, "1718000000000");
});

test("maskByValue: CNPJ formatado e telefone internacional", () => {
  assert.equal(maskByValue("12.345.678/0001-99"), "***99");
  assert.equal(maskByValue("+55 11 98888-7777"), "***7777");
  assert.equal(maskByValue("not-pii-string"), "not-pii-string");
});

test("recursivo em arrays e objetos aninhados", () => {
  const out = maskPiiDeep({
    items: [{ buyer: { name: "Ana Paula", email: "ana@y.com" } }],
  });
  assert.equal(out.items[0].buyer.name, "Ana P.");
  assert.equal(out.items[0].buyer.email, "a***@y.com");
});
