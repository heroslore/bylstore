import test from "node:test"; import assert from "node:assert/strict";
import { getStore } from "@netlify/blobs";
import handler from "../netlify/functions/sync.mjs";
import { estadoExemplo } from "./helpers.mjs";

globalThis.__env.ADMIN_KEY = "adm-teste";
const req = (method, path, body, headers = {}) => new Request("https://x.test" + path, { method, headers: { "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined });

test("admin lança compra na nuvem com nota em US$ e cotação fixa", async () => {
  const st = getStore({ name: "gestao-aparelhos" });
  await st.setJSON("state", { updatedAt: 1000, dados: estadoExemplo() });
  const antes = (await st.get("state", { type: "json" })).dados.compras.length;
  const r401 = await handler(req("POST", "/api/sync/compras", { compra: {} }, { "x-admin-key": "errada" }));
  assert.equal(r401.status, 401);
  const r = await handler(req("POST", "/api/sync/compras", {
    settingsGlobais: { cotacao: 6 },
    compra: { nome: "INV-778", data: "2026-11-16", settings: { cotacao: 6, notaPct: 90 }, rows: [{ modelo: "iPhone 12 128GB Blue", preco: 137, qty: 1, notaUSD: 128 }, { modelo: "iPhone 15 256GB Blue", preco: 354, qty: 5, notaUSD: 295 }] },
  }, { "x-admin-key": "adm-teste" }));
  assert.equal(r.status, 200);
  const out = await r.json(); assert.equal(out.compra.aparelhos, 6); assert.equal(out.settings.cotacao, 6);
  const cur = await st.get("state", { type: "json" });
  assert.equal(cur.dados.compras.length, antes + 1);
  const c = cur.dados.compras[0];
  assert.equal(c.status, "transito"); assert.equal(c.settings.cotacao, 6); assert.equal(c.rows[1].notaUSD, 295); assert.equal(c.rows[1].notaPct, null);
  assert.equal(cur.dados.settings.cotacao, 6);
  const g = await handler(req("GET", "/api/sync/compras", null, { "x-admin-key": "adm-teste" }));
  const lista = await g.json(); assert.equal(lista.compras[0].nome, "INV-778"); assert.equal(lista.compras[0].aparelhos, 6);
});
test("admin remove compra sem vínculos e recusa compra com venda", async () => {
  const st = getStore({ name: "gestao-aparelhos" });
  const cur = await st.get("state", { type: "json" });
  const semVinculo = cur.dados.compras.find((c) => c.nome === "INV-778").id;
  const comVenda = cur.dados.vendas[0].itens[0].compraId;
  const r409 = await handler(req("POST", "/api/sync/compras", { removerIds: [comVenda] }, { "x-admin-key": "adm-teste" }));
  assert.equal(r409.status, 409);
  const r = await handler(req("POST", "/api/sync/compras", { removerIds: [semVinculo] }, { "x-admin-key": "adm-teste" }));
  assert.equal(r.status, 200); assert.deepEqual((await r.json()).removidas, [semVinculo]);
  const depois = await st.get("state", { type: "json" });
  assert.ok(!depois.dados.compras.some((c) => c.id === semVinculo));
});
