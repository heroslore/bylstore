// Sincronização dos dados do app entre aparelhos + senha de acesso.
// GET  /api/sync            -> { updatedAt, dados } ou null
// PUT  /api/sync            -> body { baseUpdatedAt, updatedAt, dados }; 409 se a nuvem estiver mais nova que baseUpdatedAt
// POST /api/sync/senha      -> body { atual, nova }; troca a senha de acesso
import { json, store, senhaConfere, configurada, hashSenha } from "../lib/auth.mjs";
import { storeBackups, listarBackups, criarBackup, obterBackup, restaurarBackup } from "../lib/backups.mjs";

export const config = { path: ["/api/sync", "/api/sync/senha", "/api/sync/precos", "/api/sync/backups", "/api/sync/compras"] };

// Lançamento de compras pela chave de administração (notas enviadas ao assistente).
// GET  /api/sync/compras  -> resumo das compras e parâmetros atuais
// POST /api/sync/compras  { compra: { nome, data, rows: [{ modelo, preco, qty, notaUSD?, notaPct?, venda?, custoBRL? }], status?, custoEntrega?, settings? }, settingsGlobais?: { cotacao?, ... } }
const SNAP = ["taxaFixa", "notaPct", "frete1", "frete2", "cotacao"];
async function rotaCompras(req, st) {
  const admin = Netlify.env.get("ADMIN_KEY");
  const chave = req.headers.get("x-admin-key") || "";
  const porSenha = await senhaConfere(st, req.headers.get("x-sync-key") || "");
  if (!porSenha && !(admin && chave && chave === admin)) return json({ error: "Não autorizado." }, 401);
  const rec = await st.get("state", { type: "json" });
  const dados = (rec && rec.dados) || { settings: {}, precos: [], compras: [], vendas: [], clientes: [] };
  const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  if (req.method === "GET") return json({ updatedAt: rec ? rec.updatedAt : 0, settings: dados.settings || {}, compras: (dados.compras || []).map((c) => ({ id: c.id, nome: c.nome, data: c.data, status: c.status || "recebida", aparelhos: (c.rows || []).reduce((a, r) => a + Math.max(1, Math.round(num(r.qty, 1))), 0), cotacao: c.settings && c.settings.cotacao, settings: c.settings || null, custoEntrega: c.custoEntrega || 0, rows: (c.rows || []).map((r) => ({ modelo: r.modelo, preco: r.preco, qty: r.qty, notaPct: r.notaPct, notaUSD: r.notaUSD, custoBRL: r.custoBRL, venda: r.venda })) })) });
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);
  let body; try { body = await req.json(); } catch (e) { return json({ error: "JSON inválido." }, 400); }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const settings = { ...(dados.settings || {}) };
  if (body && body.settingsGlobais && typeof body.settingsGlobais === "object") for (const k of SNAP) if (body.settingsGlobais[k] !== undefined) settings[k] = num(body.settingsGlobais[k], settings[k]);
  const c = body && body.compra;
  let nova = null;
  if (c && typeof c === "object") {
    const rows = Array.isArray(c.rows) ? c.rows : [];
    if (!String(c.nome || "").trim() || !rows.length) return json({ error: "Compra precisa de nome e pelo menos uma linha." }, 400);
    const snap = {}; for (const k of SNAP) snap[k] = num(c.settings && c.settings[k] !== undefined ? c.settings[k] : settings[k], 0);
    nova = {
      id: uid(), nome: String(c.nome).trim(), data: /^\d{4}-\d{2}-\d{2}$/.test(String(c.data || "")) ? c.data : new Date().toISOString().slice(0, 10),
      settings: snap, criadoEm: Date.now(), origem: "admin-compras",
      status: c.status === "recebida" ? "recebida" : "transito", recebidaEm: c.status === "recebida" ? new Date().toISOString().slice(0, 10) : null,
      custoEntrega: num(c.custoEntrega, 0) > 0 ? num(c.custoEntrega, 0) : 0,
      rows: rows.map((r) => ({ id: uid(), modelo: String(r.modelo || "").trim(), preco: num(r.preco, 0), notaPct: r.notaPct === undefined || r.notaPct === null || r.notaPct === "" ? null : num(r.notaPct, 0), qty: Math.max(1, Math.round(num(r.qty, 1))),
        ...(num(r.notaUSD, 0) > 0 ? { notaUSD: num(r.notaUSD, 0) } : {}), ...(num(r.venda, 0) > 0 ? { venda: num(r.venda, 0) } : {}), ...(num(r.custoBRL, 0) > 0 ? { custoBRL: num(r.custoBRL, 0) } : {}) })),
    };
    if (nova.rows.some((r) => !r.modelo)) return json({ error: "Toda linha precisa de modelo." }, 400);
  }
  let compras = Array.isArray(dados.compras) ? dados.compras.slice() : [];
  // removerIds: apaga compras lançadas por engano (só compras sem vendas ou perdas ligadas)
  const removerIds = Array.isArray(body && body.removerIds) ? body.removerIds.map(String) : [];
  const removidas = [];
  for (const id of removerIds) {
    const temVinculo = (dados.vendas || []).some((v) => (v.itens || []).some((i) => i.compraId === id)) || (dados.perdas || []).some((p) => p.compraId === id);
    if (temVinculo) return json({ error: "A compra " + id + " tem vendas ou perdas ligadas e não pode ser removida." }, 409);
    if (compras.some((x) => x.id === id)) { compras = compras.filter((x) => x.id !== id); removidas.push(id); }
  }
  if (nova) compras.unshift(nova);
  const updatedAt = Date.now();
  await st.setJSON("state", { updatedAt, dados: { ...dados, settings, compras, updatedAt }, salvoEm: new Date().toISOString(), origem: "admin-compras" });
  return json({ ok: true, updatedAt, removidas, compra: nova ? { id: nova.id, nome: nova.nome, status: nova.status, aparelhos: nova.rows.reduce((a, r) => a + r.qty, 0) } : null, settings });
}

// Backups na nuvem.
// GET  /api/sync/backups            -> lista (senha do app ou ADMIN_KEY)
// GET  /api/sync/backups?chave=...  -> conteúdo completo de um backup (senha ou ADMIN_KEY)
// POST /api/sync/backups { acao: "criar" }            -> backup manual agora (senha)
// POST /api/sync/backups { acao: "restaurar", chave }  -> restaura na nuvem, guardando antes uma cópia de segurança (senha)
async function rotaBackups(req, st, url) {
  const admin = Netlify.env.get("ADMIN_KEY");
  const chaveAdmin = req.headers.get("x-admin-key") || "";
  const porSenha = await senhaConfere(st, req.headers.get("x-sync-key") || "");
  const porAdmin = !!(admin && chaveAdmin && chaveAdmin === admin);
  if (!porSenha && !porAdmin) return json({ error: "Não autorizado." }, 401);
  const stB = storeBackups();
  if (req.method === "GET") {
    const chave = url.searchParams.get("chave");
    if (chave) { const bk = await obterBackup(stB, chave); return bk ? json(bk) : json({ error: "Backup não encontrado." }, 404); }
    return json({ backups: await listarBackups(stB) });
  }
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);
  if (!porSenha) return json({ error: "Criar ou restaurar exige a senha do app." }, 403);
  let body; try { body = await req.json(); } catch (e) { return json({ error: "JSON inválido." }, 400); }
  if (body && body.acao === "criar") { const r = await criarBackup(st, stB, { origem: "manual" }); return json(r, r.criado ? 200 : 409); }
  if (body && body.acao === "restaurar") { const r = await restaurarBackup(st, stB, String(body.chave || "")); return json(r, r.ok ? 200 : 404); }
  return json({ error: "Ação inválida." }, 400);
}

// Manutenção da lista de preços pela chave de administração (ADMIN_KEY), para atualizar a nuvem sem a senha do app.
// GET  /api/sync/precos            -> lista atual
// POST /api/sync/precos { precos: [{modelo, preco}], modo: "merge"|"replace" }
async function rotaPrecos(req, st) {
  const admin = Netlify.env.get("ADMIN_KEY");
  const chave = req.headers.get("x-admin-key") || "";
  const porSenha = await senhaConfere(st, req.headers.get("x-sync-key") || "");
  if (!porSenha && !(admin && chave && chave === admin)) return json({ error: "Não autorizado." }, 401);
  const rec = await st.get("state", { type: "json" });
  const dados = (rec && rec.dados) || { settings: {}, precos: [], compras: [], vendas: [], clientes: [] };
  if (req.method === "GET") return json({ updatedAt: rec ? rec.updatedAt : 0, precos: (dados.precos || []).map((p) => ({ modelo: p.modelo, preco: p.preco })) });
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);
  let body; try { body = await req.json(); } catch (e) { return json({ error: "JSON inválido." }, 400); }
  const lista = Array.isArray(body && body.precos) ? body.precos : null;
  if (!lista) return json({ error: "Envie precos: [{modelo, preco}]." }, 400);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  let precos = Array.isArray(dados.precos) ? dados.precos : [];
  if (body.modo === "replace") precos = [];
  let n = 0, upd = 0;
  for (const item of lista) {
    const modelo = String(item.modelo || "").trim(); const preco = Number(item.preco);
    if (!modelo || !Number.isFinite(preco) || preco < 0) continue;
    const ex = precos.find((p) => String(p.modelo).trim().toLowerCase() === modelo.toLowerCase());
    if (ex) { if (ex.preco !== preco) { ex.preco = preco; upd++; } } else { precos.push({ id: uid(), modelo, preco }); n++; }
  }
  const updatedAt = Date.now();
  await st.setJSON("state", { updatedAt, dados: { ...dados, precos, updatedAt }, salvoEm: new Date().toISOString(), origem: "admin-precos" });
  return json({ ok: true, adicionados: n, atualizados: upd, total: precos.length, updatedAt });
}

export default async (req) => {
  const url = new URL(req.url);
  const st = store();
  if (!(await configurada(st))) return json({ error: "Sincronização não configurada no servidor." }, 503);
  if (url.pathname.endsWith("/precos")) return rotaPrecos(req, st);
  if (url.pathname.endsWith("/backups")) return rotaBackups(req, st, url);
  if (url.pathname.endsWith("/compras")) return rotaCompras(req, st);

  if (url.pathname.endsWith("/senha")) {
    if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);
    let body;
    try { body = await req.json(); } catch (e) { return json({ error: "JSON inválido." }, 400); }
    if (!(await senhaConfere(st, body && body.atual))) return json({ error: "Senha atual incorreta." }, 401);
    const nova = typeof body.nova === "string" ? body.nova.trim() : "";
    if (nova.length < 6) return json({ error: "A nova senha precisa ter pelo menos 6 caracteres." }, 400);
    await st.setJSON("auth", await hashSenha(nova));
    return json({ ok: true });
  }

  if (!(await senhaConfere(st, req.headers.get("x-sync-key") || ""))) return json({ error: "Senha de sincronização inválida." }, 401);

  if (req.method === "GET") {
    const cur = await st.get("state", { type: "json" });
    return json(cur || null);
  }

  if (req.method === "PUT") {
    let body;
    try { body = await req.json(); } catch (e) { return json({ error: "JSON inválido." }, 400); }
    if (!body || typeof body.updatedAt !== "number" || !body.dados || typeof body.dados !== "object") return json({ error: "Corpo inválido." }, 400);
    const cur = await st.get("state", { type: "json" });
    const base = typeof body.baseUpdatedAt === "number" ? body.baseUpdatedAt : 0;
    if (cur && cur.updatedAt !== base && !body.force) return json({ conflict: true, updatedAt: cur.updatedAt, dados: cur.dados }, 409);
    const rec = { updatedAt: body.updatedAt, dados: body.dados, salvoEm: new Date().toISOString() };
    await st.setJSON("state", rec);
    return json({ ok: true, updatedAt: rec.updatedAt });
  }

  return json({ error: "Método não permitido." }, 405);
};
