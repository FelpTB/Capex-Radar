const test = require("node:test");
const assert = require("node:assert/strict");
const perfis = require("../src/capex-perfil");
const sec = require("../src/capex-fontes-secundarias");
const { regraPosLeitura, noticiaAmpla } = require("../src/capex-coletor");
const { correlateLines } = require("../src/enrichment/correlacao");

test("Filtro 1: notícia ampla, sem local nem empresa e valor repetido saem", () => {
  const capex = { capex: true, uf: null, municipio: null, valor_brl: null };
  assert.match(regraPosLeitura({ titulo: "Suzano divulga plano de investimentos de R$ 20 bi", cita_empresa: true }, capex).motivo, /ampla/);
  assert.equal(noticiaAmpla("Suzano investe R$ 2 bi em fábrica no MS", { uf: "MS" }), false);
  assert.match(regraPosLeitura({ titulo: "Gigante investe em nova fábrica", cita_empresa: false }, capex).motivo, /sem local e sem a empresa/);
  assert.equal(regraPosLeitura({ titulo: "Suzano investe em nova fábrica", cita_empresa: true }, capex), null);
  const vivas = [{ id: "a", titulo: "Klabin investe R$ 1,5 bi no PR", data_original: "2025-03-01", valor_brl: 1500000000, uf: "PR" }];
  const repetida = regraPosLeitura(
    { id: "b", titulo: "Klabin anuncia aporte de R$ 1,51 bi", cita_empresa: true, data_original: "2025-03-20" },
    { capex: true, uf: "PR", valor_brl: 1510000000 }, vivas,
  );
  assert.equal(repetida.repete_id, "a");
  assert.equal(regraPosLeitura({ id: "c", titulo: "Klabin", cita_empresa: true, data_original: "2025-09-20" }, { capex: true, uf: "PR", valor_brl: 1500000000 }, vivas), null);
  assert.equal(regraPosLeitura({ titulo: "x" }, { capex: false }), null);
});

test("perfil: inicial pelas manchetes, enriquecido pela matéria, completo pelas fontes", () => {
  const projeto = { objeto: null, uf: "MS", municipio: null, valor_estimado_brl: null, estagio: "anuncio", data_anuncio: null };
  const evidencias = [
    { id: 1, data_original: "2024-03-01", extracao: { objeto: "fábrica de celulose", municipio: "Ribas do Rio Pardo", valor_brl: 19e9 } },
    { id: 2, data_original: "2024-08-01", extracao: { valor_brl: 22e9 }, enriquecimento: { encontrou: true, resumo: "Obra começou.", perfil: { obra: "em_andamento", construtora: "Andritz", uf: "SP" } } },
  ];
  const inicial = perfis.perfilInicial(projeto, evidencias);
  assert.equal(inicial.uf, "MS");
  assert.equal(inicial.origem.uf, "projeto");
  assert.equal(inicial.valor_brl, 22e9);
  assert.equal(inicial.municipio, "Ribas do Rio Pardo");
  assert.equal(inicial.data_anuncio, "2024-03-01");
  const enriquecido = perfis.perfilEnriquecido(inicial, evidencias);
  assert.equal(enriquecido.construtora, "Andritz");
  assert.equal(enriquecido.uf, "MS", "o que veio do projeto não muda");
  assert.equal(enriquecido.resumo, "Obra começou.");
  const completo = perfis.perfilCompleto(enriquecido, {
    registros: [
      { correlacao: "direta", fonte_codigo: "SEC-SISLIC", data_registro: "2024-05-02", registro: { tipo_licenca: "Licença de Instalação", numero_licenca: "123/2024" } },
      { correlacao: "incerta", fonte_codigo: "SEC-SISLIC", registro: { tipo_licenca: "LO" } },
      { correlacao: "direta", fonte_codigo: "SEC-BNDES", registro: { valor_contratado: 1000 } },
    ],
    linhaTempo: { resumo: "Resumo final.", estagio: "mobilizacao" },
  });
  assert.equal(completo.licencas.length, 1);
  assert.equal(completo.licencas[0].numero, "123/2024");
  assert.match(completo.financiamento, /BNDES/);
  assert.equal(completo.estagio, "anuncio", "estágio editado no projeto fica");
  assert.equal(completo.resumo, "Resumo final.");
  assert.equal(completo.fontes.registros_oficiais, 2);
});

test("licença citada na notícia pede evidência do diário oficial", () => {
  const evidencias = [{ id: 9, fonte_codigo: "gnews_rss", titulo: "Fábrica obtém licença de instalação" }];
  assert.deepEqual(perfis.licencaSemDiario(evidencias, []), ["9"]);
  assert.equal(perfis.licencaSemDiario(evidencias, [{ correlacao: "direta", fonte_codigo: "CAPTURA-DOE-SP" }]), null);
  assert.equal(perfis.licencaSemDiario([{ id: 1, fonte_codigo: "gnews_rss", titulo: "Empresa inaugura fábrica" }], []), null);
});

test("cronologia: tira evidência antes do anúncio ou depois da conclusão, nunca todas", () => {
  const projeto = { data_anuncio: "2024-05-10", linha_tempo: { marcos: [{ tipo: "operacao", data: "2025-06" }] } };
  assert.deepEqual(sec.janelaDoProjeto(projeto), { anuncio: "2024-05-10", conclusao: "2025-06-30" });
  const fora = sec.foraDaCronologia(projeto, [
    { id: 1, data_original: "2023-01-01" },
    { id: 2, data_original: "2024-04-20" },
    { id: 3, data_original: "2024-06-01" },
    { id: 4, data_original: "2026-03-01" },
  ]);
  assert.deepEqual(fora.map((f) => f.id), ["1", "4"]);
  // Registro oficial: licença um ano antes do anúncio fica; dez anos antes sai.
  const registros = sec.foraDaCronologia(projeto, [
    { id: 5, fonte_codigo: "SEC-SISLIC", data_original: "2023-06-01" },
    { id: 6, fonte_codigo: "SEC-BNDES", data_original: "2014-01-01" },
    { id: 7, fonte_codigo: "gnews_rss", data_original: "2024-06-01" },
  ]);
  assert.deepEqual(registros.map((f) => f.id), ["6"]);
  assert.deepEqual(sec.foraDaCronologia(projeto, [{ id: 1, data_original: "2020-01-01" }]), []);
  assert.deepEqual(sec.foraDaCronologia({}, [{ id: 1, data_original: "2020-01-01" }]), []);
});

test("Enriquecimento 2 vê todo registro analisado; sem julgamento nada é aceito", async () => {
  const projeto = { uf: "MS", municipio: "Ribas do Rio Pardo" };
  const linhas = [{ uf: "SP", municipio: "Campinas", x: 1 }, { uf: "MS", municipio: "Ribas do Rio Pardo", x: 2 }];
  const vistos = [];
  const r = await correlateLines(projeto, "SEC-X", linhas, { semJulgamento: true, onAnalise: (l, c) => vistos.push([l.x, c]) });
  assert.deepEqual(r.kept, []);
  assert.deepEqual(vistos, [[1, "outro_estado"], [2, "nao_avaliada"]]);
  const vistos2 = [];
  const judge = async (_p, _c, registros) => registros.map((reg) => ({ i: reg.i, correlacao: "direta", motivo: "mesma obra" }));
  const r2 = await correlateLines(projeto, "SEC-X", linhas, { judge, onAnalise: (l, c, m) => vistos2.push([l.x, c, m]) });
  assert.equal(r2.kept.length, 1);
  assert.deepEqual(vistos2[1], [2, "direta", "mesma obra"]);
});

test("licença lida no texto do diário e na base do IAT", () => {
  const lo = perfis.licencaDoRegistro({ fonte_codigo: "CAPTURA-DOE-PR", data_registro: "2026-01-08", registro: { titulo: "CAPTURA-DOE-PR", trecho: "O Instituto Água e Terra torna público que concedeu à AMBEV a Licença de Operação nº 357270, para Industrial" } });
  assert.equal(lo.tipo, "Licença de Operação nº 357270");
  assert.equal(lo.orgao, "IAT (PR)");
  const outorga = perfis.licencaDoRegistro({ fonte_codigo: "CAPTURA-DOE-PR", registro: { trecho: "Outorgado(s) Spal. Finalidade Processo fabril. Vazão máxima outorgada 20 m³/h" } });
  assert.equal(outorga.tipo, "Outorga de uso de recursos hídricos");
  const iat = perfis.licencaDoRegistro({ fonte_codigo: "SEC-IAT", registro: { modalidade_descricao: "Licença Prévia (Ampliação)", emissao: "2021-01-26" } });
  assert.deepEqual([iat.tipo, iat.orgao, iat.data], ["Licença Prévia (Ampliação)", "IAT (PR)", "2021-01-26"]);
  assert.equal(perfis.licencaDoRegistro({ fonte_codigo: "CAPTURA-DOE-SP", registro: { trecho: "Edital de débitos de ICMS" } }), null);
});

test("pré-triagem: exige o município (ou filial, ou IBGE), corta o antigo e a rotina", () => {
  const { preTriagem } = require("../src/enrichment/correlacao");
  const projeto = { municipio: "Carambeí", codigo_ibge: "4104659", filial_cnpj: "12345678000199", data_anuncio: "2024-06-01" };
  assert.equal(preTriagem({ trecho: "Licença de Instalação da fábrica em Carambeí", data: "2024-08-01" }, projeto), null);
  assert.match(preTriagem({ trecho: "Licença de Operação em Ponta Grossa", data: "2024-08-01" }, projeto), /município/);
  assert.equal(preTriagem({ trecho: "Outorga para a filial 12.345.678/0001-99", data: "2024-08-01" }, projeto), null);
  assert.equal(preTriagem({ ibge: 4104659, titulo: "LAS", emissao: "2025-01-01" }, projeto), null);
  assert.match(preTriagem({ trecho: "Renovação de LO em Carambeí", data: "2019-01-01" }, projeto), /2 anos/);
  assert.equal(preTriagem({ trecho: "Licença Prévia em Carambeí", data: "2021-01-01" }, projeto), null, "licença prévia tem 5 anos");
  assert.equal(preTriagem({ trecho: "Obra nova em Carambeí", inicio: "2019-01-01" }, projeto, "SEC-CNO"), null, "CNO não tem limite de data");
  assert.match(preTriagem({ trecho: "Auto de infração e multa em Carambeí", data: "2024-08-01" }, projeto), /rotina/);
  assert.equal(preTriagem({ trecho: "Licença qualquer", data: "2024-08-01" }, { uf: "MT", data_anuncio: "2024-06-01" }), null, "sem município no projeto, não exige");
});

test("coleta focada: janela por projeto, CNPJ da filial e órgão sem obra", () => {
  const { searchTerms, desdeDe, orgaoSemObra } = require("../src/enrichment/estaduais");
  const sec = require("../src/capex-fontes-secundarias");
  // Janela: 3 anos antes do anúncio, nunca antes de 2015.
  assert.equal(sec.desdeDaBusca("2024-06-13"), "2021-06-13");
  assert.equal(desdeDe({ desde_busca: "2021-06-13" }), "2021-06-13");
  assert.equal(desdeDe({ desde_busca: "2010-01-01" }), "2015-01-01");
  assert.equal(desdeDe({}), "2015-01-01");
  // Com filial no município, busca o CNPJ completo dela e o nome, não a raiz.
  const comFilial = searchTerms("07526557000100", "AMBEV S.A.", { cnpjs_municipio: ["07526557011497"] });
  assert.deepEqual(comFilial.buscas, ["07.526.557/0114-97", "ambev"]);
  assert.equal(comFilial.cnpjRoot, "07.526.557", "a raiz continua reconhecendo a empresa no texto");
  assert.deepEqual(searchTerms("07526557000100", "AMBEV S.A.").buscas, ["07.526.557", "ambev"]);
  // Órgão que não publica obra sai; meio ambiente e prefeitura ficam.
  assert.equal(orgaoSemObra({ orgao: "Atos da Jucesp > Alterações de Sociedades Anônimas" }), true);
  assert.equal(orgaoSemObra({ orgao: "Ministério Público > Conselho Superior" }), true);
  assert.equal(orgaoSemObra({ orgao: "Secretaria de Meio Ambiente > Companhia Ambiental do Estado de São Paulo" }), false);
  assert.equal(orgaoSemObra({ orgao: "Prefeitura de Vinhedo" }), false);
  assert.equal(orgaoSemObra({}), false, "sem órgão informado, não corta");
});

test("cronologia não tira evidência citada num marco da linha do tempo", () => {
  const { foraDaCronologia } = require("../src/capex-fontes-secundarias");
  const projeto = { data_anuncio: "2023-07-12", linha_tempo: { marcos: [
    { data: "2021-06-08", tipo: "obra", evidencias: ["cno-1"] },
    { data: "2023-07-12", tipo: "anuncio", evidencias: ["n-1"] },
  ] } };
  const evidencias = [
    { id: "cno-1", data_original: "2021-06-08", fonte_codigo: "SEC-CNO" },
    { id: "velho", data_original: "2019-01-01", fonte_codigo: "SEC-CNO" },
    { id: "n-1", data_original: "2023-07-12", fonte_codigo: "gnews_rss" },
  ];
  const ids = foraDaCronologia(projeto, evidencias).map((f) => f.id);
  assert.deepEqual(ids, ["velho"]);
});
