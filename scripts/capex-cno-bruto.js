// Completa o dado bruto das matrículas do CNO já guardadas (registros
// analisados e evidências): endereço, CEP, data de registro, início da
// responsabilidade, áreas, CNAEs, vínculos e as obras ligadas pela matrícula
// "CNO vinculado" (Pontos de Melhora 08/12/2026, item 4). A coleta nova já
// grava tudo isso; este script é para o que veio antes.
//
//   node scripts/capex-cno-bruto.js --seco   (só conta)
//   node scripts/capex-cno-bruto.js          (grava)
const { pool } = require("../src/db");
const painel = require("../src/capex-painel-db");
const { completarLinhas } = require("../src/enrichment/cno");

const ATOR = "usuario:claude-code";
const SECO = process.argv.includes("--seco");

async function main() {
  const [registros, evidencias] = await Promise.all([
    pool.query("select id, registro from capex_radar.registros_analisados where fonte_codigo = 'SEC-CNO' and registro ? 'cno'"),
    pool.query("select id, conteudo_bruto from capex_radar.evidencias where fonte_codigo = 'SEC-CNO' and conteudo_bruto ? 'cno'"),
  ]);
  const itens = [
    ...registros.rows.map((r) => ({ tabela: "registros_analisados", coluna: "registro", id: r.id, linha: { ...r.registro } })),
    ...evidencias.rows.map((e) => ({ tabela: "evidencias", coluna: "conteudo_bruto", id: e.id, linha: { ...e.conteudo_bruto } })),
  ];
  console.log(`${registros.rows.length} registro(s) e ${evidencias.rows.length} evidência(s) do CNO; lendo os arquivos...`);
  const antes = new Map(itens.map((i) => [i, { areas: i.linha.areas, cnaes: i.linha.cnaes, vinculos: i.linha.vinculos }]));
  await completarLinhas(itens.map((i) => i.linha));
  // Matrícula que não está mais no arquivo: mantém o que já havia.
  const achados = itens.filter((i) => i.linha.data_registro !== undefined || i.linha.endereco !== undefined);
  for (const i of itens) {
    if (achados.includes(i)) continue;
    Object.assign(i.linha, antes.get(i));
  }
  const resumo = {
    completados: achados.length,
    nao_achados: itens.length - achados.length,
    com_endereco: achados.filter((i) => i.linha.endereco?.logradouro || i.linha.endereco?.cep).length,
    com_obras_vinculadas: achados.filter((i) => (i.linha.obras_vinculadas || []).length).length,
  };
  console.log(JSON.stringify(resumo));
  if (SECO) return;
  let gravados = 0;
  for (let k = 0; k < achados.length; k += 500) {
    const lote = achados.slice(k, k + 500);
    await painel.emTransacao(async (client) => {
      for (const i of lote) {
        const r = await client.query(`update capex_radar.${i.tabela} set ${i.coluna} = $2::jsonb where id = $1`, [i.id, JSON.stringify(i.linha)]);
        gravados += r.rowCount;
      }
    }, ATOR);
  }
  console.log(`gravados: ${gravados}`);
}

main()
  .catch((error) => {
    console.error(`Falha: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
