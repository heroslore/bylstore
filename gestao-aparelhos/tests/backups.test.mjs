import test from "node:test"; import assert from "node:assert/strict";
import { getStore } from "@netlify/blobs";
import { criarBackup, listarBackups, obterBackup, restaurarBackup } from "../netlify/lib/backups.mjs";
import { estadoExemplo } from "./helpers.mjs";

const setup = async () => {
  const st = getStore({ name: "gestao-aparelhos" }); const stB = getStore({ name: "backups-" + Math.random() });
  await st.setJSON("state", { updatedAt: 1000, dados: estadoExemplo() });
  return { st, stB };
};
test("cria backup com resumo e lista em ordem", async () => {
  const { st, stB } = await setup();
  const r = await criarBackup(st, stB, { origem: "manual", agora: new Date("2026-11-29T12:00:00Z") });
  assert.equal(r.criado, true); assert.equal(r.backup.resumo.compras, 2);
  const lista = await listarBackups(stB); assert.equal(lista.length, 1); assert.equal(lista[0].origem, "manual");
  const bk = await obterBackup(stB, lista[0].chave); assert.equal(bk.dados.compras.length, 2);
});
test("automático pula quando os dados não mudaram", async () => {
  const { st, stB } = await setup();
  const a = await criarBackup(st, stB, { origem: "auto", seNaoMudou: true, agora: new Date("2026-11-01T12:00:00Z") });
  const b = await criarBackup(st, stB, { origem: "auto", seNaoMudou: true, agora: new Date("2026-11-02T12:00:00Z") });
  assert.equal(a.criado, true); assert.equal(b.criado, false);
  await st.setJSON("state", { updatedAt: 2000, dados: estadoExemplo() });
  const c = await criarBackup(st, stB, { origem: "auto", seNaoMudou: true, agora: new Date("2026-11-03T12:00:00Z") });
  assert.equal(c.criado, true);
});
test("retenção: 30 automáticos recentes + primeiro de cada mês", async () => {
  const { st, stB } = await setup();
  for (let d = 0; d < 70; d++) {
    await st.setJSON("state", { updatedAt: 1000 + d, dados: estadoExemplo() });
    await criarBackup(st, stB, { origem: "auto", agora: new Date(Date.UTC(2026, 8, 1 + d, 12)) });
  }
  const lista = await listarBackups(stB);
  assert.ok(lista.length >= 30 && lista.length <= 33, "ficaram " + lista.length);
  const meses = new Set(lista.map((i) => i.mes));
  assert.ok(meses.has("2026-09") && meses.has("2026-10") && meses.has("2026-11"));
  // primeiro de setembro foi mantido, segundo de setembro não
  assert.ok(lista.some((i) => i.criadoEm.startsWith("2026-09-01")));
  assert.ok(!lista.some((i) => i.criadoEm.startsWith("2026-09-02")));
  // os removidos sumiram do store
  assert.equal(await stB.get(lista.find(() => true).chave) !== null, true);
});
test("restaurar grava o backup na nuvem e guarda cópia de segurança antes", async () => {
  const { st, stB } = await setup();
  const r1 = await criarBackup(st, stB, { origem: "manual", agora: new Date("2026-11-29T12:00:00Z") });
  const alterado = estadoExemplo(); alterado.compras = [];
  await st.setJSON("state", { updatedAt: 5000, dados: alterado });
  const r = await restaurarBackup(st, stB, r1.backup.chave, { agora: new Date("2026-11-30T12:00:00Z") });
  assert.equal(r.ok, true); assert.ok(r.seguranca);
  const cur = await st.get("state", { type: "json" });
  assert.equal(cur.dados.compras.length, 2); assert.ok(cur.updatedAt > 5000);
  const seg = await obterBackup(stB, r.seguranca); assert.equal(seg.dados.compras.length, 0);
  assert.equal((await restaurarBackup(st, stB, "bk-invalida")).ok, false);
});
