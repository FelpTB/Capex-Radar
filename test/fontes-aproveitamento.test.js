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

test("cada fonte secundária abre a lista dos registros certeiros e prováveis", () => {
  const ligados = { "SEC-CNO": [{ fonte_codigo: "SEC-CNO", classe: "certeira", probabilidade: 95, motivo: "Obra da planta", data: "2023-07-11", projeto_id: "p1", projeto: "Anglo — filtragem", titulo: "CNO 900157573978", url: null }] };
  const secundarias = [{ fonte_codigo: "SEC-CNO", nome: "CNO", total: 10, certeira: 1, provavel: 0, incerta: 0, improvavel: 0, muito_improvavel: 9, nao_avaliada: 0, projetos: 1, projetos_ligados: 1 }];
  const html = paginaAproveitamento({ secundarias, ligados });
  assert.match(html, /<details class="dv-registros" id="registros-sec-cno">/);
  assert.match(html, /CNO: 1 registro\(s\) certeiro\(s\) e provável\(is\)/);
  assert.match(html, /href="\/monitoramento\/projetos\/p1">Anglo — filtragem/);
  assert.match(html, /95%<\/strong> <span class="muted">certeira/);
  assert.doesNotMatch(paginaAproveitamento({ secundarias }), /dv-registros/);
});

test("nome da fonte no gráfico leva à lista dos registros dela", () => {
  const ligados = { "SEC-CNO": [{ fonte_codigo: "SEC-CNO", classe: "certeira", probabilidade: 95, motivo: "x", data: "2023-07-11", projeto_id: "p1", projeto: "P", titulo: "CNO", url: null }] };
  const secundarias = [
    { fonte_codigo: "SEC-CNO", nome: "CNO", total: 10, certeira: 1, provavel: 0, incerta: 0, improvavel: 0, muito_improvavel: 9, nao_avaliada: 0, projetos: 1, projetos_ligados: 1 },
    { fonte_codigo: "CAPTURA-DOE-SP", nome: "DOE SP", total: 5, certeira: 0, provavel: 0, incerta: 0, improvavel: 0, muito_improvavel: 5, nao_avaliada: 0, projetos: 1, projetos_ligados: 0 },
  ];
  const html = paginaAproveitamento({ secundarias, ligados });
  assert.match(html, /<a class="dv-bar__rotulo dv-bar__link" href="#registros-sec-cno"/);
  assert.match(html, /<details class="dv-registros" id="registros-sec-cno">/);
  // Fonte sem registros certeiros ou prováveis não vira link.
  assert.doesNotMatch(html, /href="#registros-captura-doe-sp"/);
});
