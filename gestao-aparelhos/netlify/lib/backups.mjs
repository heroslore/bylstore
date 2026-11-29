// Backups na nuvem (Netlify Blobs, store "backups"). Cópias completas do blob "state".
// Automático: um por dia (função agendada), só se os dados mudaram desde o último. Manual: quando o dono pedir.
// Retenção: últimos 30 automáticos + 1 por mês (o primeiro de cada mês) por 12 meses + últimos 20 manuais.
import { getStore } from "@netlify/blobs";

export const storeBackups = () => getStore({ name: "backups", consistency: "strong" });
const INDICE = "indice";
const LIMITES = { auto: 30, manual: 20, mensal: 12, seguranca: 5 };

const resumoDe = (dados) => ({
  compras: (dados.compras || []).length, vendas: (dados.vendas || []).length, clientes: (dados.clientes || []).length,
  precos: (dados.precos || []).length, gastos: (dados.gastos || []).length, perdas: (dados.perdas || []).length,
});
async function lerIndice(stB) { return (await stB.get(INDICE, { type: "json" })) || { itens: [] }; }

export async function listarBackups(stB) {
  const idx = await lerIndice(stB);
  return idx.itens.slice().sort((a, b) => b.criadoEm.localeCompare(a.criadoEm));
}

// origem: "auto" (agendado), "manual" (botão), "seguranca" (antes de restaurar)
export async function criarBackup(stState, stB, { origem = "manual", agora = new Date(), seNaoMudou = false } = {}) {
  const rec = await stState.get("state", { type: "json" });
  if (!rec || !rec.dados) return { criado: false, motivo: "sem dados na nuvem" };
  const idx = await lerIndice(stB);
  if (seNaoMudou) {
    const ultimo = idx.itens.filter((i) => i.origem === "auto").sort((a, b) => b.criadoEm.localeCompare(a.criadoEm))[0];
    if (ultimo && ultimo.updatedAt === rec.updatedAt) return { criado: false, motivo: "dados não mudaram desde o último backup", ultimo };
  }
  const iso = agora.toISOString();
  const chave = "bk-" + iso.replace(/[:.]/g, "-") + "-" + origem;
  const corpo = { chave, criadoEm: iso, origem, updatedAt: rec.updatedAt, resumo: resumoDe(rec.dados), dados: rec.dados };
  const texto = JSON.stringify(corpo);
  await stB.set(chave, texto);
  idx.itens.push({ chave, criadoEm: iso, origem, updatedAt: rec.updatedAt, resumo: corpo.resumo, bytes: texto.length, mes: iso.slice(0, 7) });
  const removidos = await aplicarRetencao(stB, idx);
  await stB.setJSON(INDICE, idx);
  return { criado: true, backup: idx.itens.find((i) => i.chave === chave), removidos };
}

async function aplicarRetencao(stB, idx) {
  const porData = (a, b) => b.criadoEm.localeCompare(a.criadoEm);
  const manter = new Set();
  const autos = idx.itens.filter((i) => i.origem === "auto").sort(porData);
  autos.slice(0, LIMITES.auto).forEach((i) => manter.add(i.chave));
  // primeiro backup automático de cada mês, nos últimos 12 meses
  const meses = [...new Set(autos.map((i) => i.mes))].sort().reverse().slice(0, LIMITES.mensal);
  meses.forEach((m) => { const primeiro = autos.filter((i) => i.mes === m).sort((a, b) => a.criadoEm.localeCompare(b.criadoEm))[0]; if (primeiro) manter.add(primeiro.chave); });
  idx.itens.filter((i) => i.origem === "manual").sort(porData).slice(0, LIMITES.manual).forEach((i) => manter.add(i.chave));
  idx.itens.filter((i) => i.origem === "seguranca").sort(porData).slice(0, LIMITES.seguranca).forEach((i) => manter.add(i.chave));
  const remover = idx.itens.filter((i) => !manter.has(i.chave));
  for (const r of remover) await stB.delete(r.chave);
  idx.itens = idx.itens.filter((i) => manter.has(i.chave));
  return remover.map((r) => r.chave);
}

export async function obterBackup(stB, chave) {
  if (!/^bk-[0-9TZ-]+-(auto|manual|seguranca)$/.test(String(chave))) return null;
  const txt = await stB.get(chave);
  return txt ? JSON.parse(txt) : null;
}

// Restaura um backup para o blob "state". Antes, guarda uma cópia de segurança do estado atual.
export async function restaurarBackup(stState, stB, chave, { agora = new Date() } = {}) {
  const bk = await obterBackup(stB, chave);
  if (!bk) return { ok: false, erro: "Backup não encontrado." };
  const seg = await criarBackup(stState, stB, { origem: "seguranca", agora });
  const updatedAt = Date.now();
  await stState.setJSON("state", { updatedAt, dados: { ...bk.dados, updatedAt }, salvoEm: new Date().toISOString(), origem: "restauracao:" + chave });
  return { ok: true, updatedAt, resumo: bk.resumo, seguranca: seg.criado ? seg.backup.chave : null };
}
