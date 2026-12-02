const test = require("node:test");
const assert = require("node:assert/strict");
const { paginaAproveitamento, secaoProjetos } = require("../src/fontes-aproveitamento");

const PROJETOS = {
  totais: { carteira: 10, ativos: 6, em_revisao: 4, funil: 7, pre_cno: 3, descartados: 5, descartados_pente: 3, duplicados: 1,
    com_noticia: 7, com_oficial: 8, com_licenca: 4, com_financiamento: 2, perfil_completo: 10, noticias: 20, oficiais: 30, marcos: 25 },
  estagio: [{ chave: "operacao", n: 2, valor: 0 }, { chave: "mobilizacao", n: 8, valor: 5e9 }],
  nicho: [{ chave: "datacenter", rotulo: "Datacenters", n: 10, valor: 5e9 }],
  uf: [{ chave: "SP", n: 10, valor: 5e9 }],
  ano: [{ chave: "2025", n: 10, valor: 5e9 }],
  valor: [{ chave: "acima1b", n: 2, valor: 5e9 }, { chave: "sem", n: 8, valor: 0 }],
};

test("seção de projetos captados traz totais e distribuições", () => {
  const html = secaoProjetos(PROJETOS);
  assert.match(html, /Projetos captados/);
  assert.match(html, /<strong>10<\/strong><span>Projetos na carteira \(6 ativos, 4 em revisão\)/);
  assert.match(html, /R\$ 5 bi/);
  assert.match(html, /Mobilização/);
  assert.match(html, /Datacenters/);
  assert.match(html, /R\$ 1 bi ou mais/);
  // Estágios na ordem do fluxo: mobilização antes de operação.
  assert.ok(html.indexOf("Mobilização") < html.indexOf("Operação"));
});

test("página de aproveitamento inclui os projetos e funciona sem eles", () => {
  assert.match(paginaAproveitamento({ projetos: PROJETOS }), /Projetos captados/);
  assert.doesNotMatch(paginaAproveitamento({}), /Projetos captados/);
});
