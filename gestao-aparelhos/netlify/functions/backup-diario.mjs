// Backup automático diário dos dados na nuvem, às 09:00 (horário de Brasília). Só grava se os dados mudaram.
import { store } from "../lib/auth.mjs";
import { storeBackups, criarBackup } from "../lib/backups.mjs";

export const config = { schedule: "0 12 * * *" };

export default async () => {
  const r = await criarBackup(store(), storeBackups(), { origem: "auto", seNaoMudou: true });
  console.log("backup diario:", r.criado ? r.backup.chave : "pulado: " + r.motivo);
  return new Response(JSON.stringify(r), { headers: { "content-type": "application/json" } });
};
