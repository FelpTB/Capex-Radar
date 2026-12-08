// Perfil padronizado do projeto (capex_radar.projetos.perfil, sql/030).
//
// O perfil é montado em três etapas do fluxo (src/capex-fases.js):
//   - inicial:     a partir das notícias ligadas ao projeto (leitura da
//                  manchete no Filtro 1 e decisão do Perfil inicial);
//   - enriquecido: o texto das matérias lido no Enriquecimento completa e
//                  corrige o inicial (só fontes primárias);
//   - completo:    as fontes secundárias (licenças, financiamento, CNO,
//                  diários oficiais) e a linha do tempo fecham o perfil.
// Cada campo guarda de onde veio (origem), para a tela mostrar o que foi lido
// na manchete, na matéria ou num registro oficial.
//
// As funções de montagem são puras; gravarPerfil grava e preenche os campos
// vazios do projeto (nunca sobrescreve o que um humano editou).

const CAMPOS = [
  "objeto", "tipo_ativo", "uf", "municipio", "local_detalhe", "valor_brl", "valor_texto",
  "capacidade", "empregos", "estagio", "obra", "data_anuncio", "inicio_obra", "previsao_operacao",
  "construtora", "financiamento", "area_construida_m2", "area_terreno_m2",
];

const ETAPAS = ["inicial", "enriquecido", "completo"];

function dia(valor) {
  if (!valor) return null;
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

const vazio = (v) => v === null || v === undefined || v === "";

function perfilVazio() {
  const perfil = { origem: {} };
  for (const campo of CAMPOS) perfil[campo] = null;
  perfil.licencas = [];
  perfil.resumo = null;
  perfil.fontes = { noticias: 0, materias: 0, registros_oficiais: 0 };
  return perfil;
}

// Mais recente primeiro: o fato novo vale sobre o antigo (valor revisto,
// estágio que avançou).
function porData(evidencias) {
  return [...evidencias].sort((a, b) => String(dia(b.data_original) || "").localeCompare(String(dia(a.data_original) || "")));
}

/**
 * Perfil inicial: dados do projeto e a leitura das manchetes ligadas a ele.
 * Campo vazio no projeto pega o valor da manchete mais recente que o traz.
 */
function perfilInicial(projeto, evidencias = []) {
  const perfil = perfilVazio();
  const doProjeto = {
    objeto: projeto.objeto, uf: projeto.uf, municipio: projeto.municipio,
    valor_brl: projeto.valor_estimado_brl == null ? null : Number(projeto.valor_estimado_brl),
    estagio: projeto.estagio, data_anuncio: dia(projeto.data_anuncio),
  };
  for (const [campo, valor] of Object.entries(doProjeto)) {
    if (!vazio(valor)) { perfil[campo] = valor; perfil.origem[campo] = "projeto"; }
  }
  const noticias = porData(evidencias.filter((e) => e.extracao));
  for (const e of noticias) {
    const ex = e.extracao;
    const candidatos = { objeto: ex.objeto, uf: ex.uf, municipio: ex.municipio, valor_brl: ex.valor_brl, estagio: ex.estagio };
    for (const [campo, valor] of Object.entries(candidatos)) {
      if (vazio(perfil[campo]) && !vazio(valor)) { perfil[campo] = valor; perfil.origem[campo] = "manchete"; }
    }
  }
  if (vazio(perfil.data_anuncio)) {
    const primeira = [...noticias].reverse().find((e) => dia(e.data_original));
    if (primeira) { perfil.data_anuncio = dia(primeira.data_original); perfil.origem.data_anuncio = "manchete"; }
  }
  perfil.fontes.noticias = evidencias.filter((e) => e.fonte_codigo === "gnews_rss" || e.extracao).length;
  return perfil;
}

/**
 * Perfil enriquecido: o texto das matérias completa o inicial. O que a
 * matéria diz vale sobre a manchete; o que veio do projeto (humano) fica.
 */
function perfilEnriquecido(inicial, evidencias = []) {
  const perfil = { ...inicial, origem: { ...inicial.origem }, fontes: { ...inicial.fontes }, licencas: [...(inicial.licencas || [])] };
  const lidas = porData(evidencias.filter((e) => e.enriquecimento?.perfil && e.enriquecimento.encontrou !== false));
  const preenchidos = new Set();
  for (const e of lidas) {
    const p = e.enriquecimento.perfil;
    for (const campo of CAMPOS) {
      const valor = campo === "data_anuncio" ? null : p[campo];
      if (vazio(valor) || preenchidos.has(campo) || perfil.origem[campo] === "projeto") continue;
      perfil[campo] = valor;
      perfil.origem[campo] = "materia";
      preenchidos.add(campo);
    }
    if (!perfil.resumo && e.enriquecimento.resumo) perfil.resumo = e.enriquecimento.resumo;
  }
  perfil.fontes.materias = lidas.length;
  return perfil;
}

// Registro oficial de licença: campos que as bases de licenciamento usam.
// Tipo de ato e órgão lidos no texto do diário (o registro não traz os campos).
const LICENCA_TIPO_RE = /licen[çc]a (pr[ée]via|de instala[çc][ãa]o|de opera[çc][ãa]o|ambiental simplificada)( de amplia[çc][ãa]o)?( ?[-–] ?L[A-Z]{1,2}(-A)?)?( n[º°o.]? ?[\d./-]+)?/i;
const SIGLA_RE = /\b(LP|LI|LO|LAS)(-A)? n[º°o.]? ?[\d./-]+/;
const ORGAOS = [
  [/instituto [áa]gua e terra|\bIAT\b/i, "IAT (PR)"], [/cetesb/i, "Cetesb (SP)"], [/\bsemad\b/i, "SEMAD (MG)"],
  [/\bigam\b/i, "IGAM (MG)"], [/fepam/i, "FEPAM (RS)"], [/imasul/i, "Imasul (MS)"], [/\bcprh\b/i, "CPRH (PE)"],
  [/\bdaee\b/i, "DAEE (SP)"], [/sp [áa]guas/i, "SP Águas"], [/\baneel\b/i, "ANEEL"], [/\bsema\b/i, "SEMA"],
  [/\bana\b|ag[êe]ncia nacional de [áa]guas/i, "ANA"], [/\bibama\b/i, "Ibama"], [/\bsemace\b/i, "Semace (CE)"],
];

function tipoDoAto(texto) {
  const licenca = texto.match(LICENCA_TIPO_RE)?.[0] || texto.match(SIGLA_RE)?.[0];
  if (licenca) return licenca.replace(/\s+/g, " ").trim();
  if (/\boutorgad[oa]\(?s?\)?\b|\boutorga\b/i.test(texto)) {
    return /lan[çc]amento|efluente/i.test(texto) ? "Outorga de lançamento de efluentes" : "Outorga de uso de recursos hídricos";
  }
  if (/autoriza[çc][ãa]o ambiental/i.test(texto)) return "Autorização Ambiental";
  if (/alvar[áa] de constru[çc][ãa]o/i.test(texto)) return "Alvará de construção";
  if (/autoriza[çc][ãa]o.{0,40}(acesso|conex[ãa]o).{0,40}rede b[áa]sica/i.test(texto)) return "Autorização de acesso à Rede Básica";
  return null;
}

function licencaDoRegistro(r) {
  const b = r.registro || {};
  const texto = `${b.titulo || ""} ${b.trecho || ""} ${b.contexto || ""} ${b.assunto || ""}`;
  const tipo = b.tipo_licenca || b.modalidade_descricao || b.especie || tipoDoAto(texto) || null;
  const numero = b.numero_licenca || b.numero || b.protocolo || null;
  const ehLicenca = Boolean(tipo) && /licen|outorga|autoriza|alvar|\bL[PIO]\b|\bLAS\b/i.test(`${tipo} ${r.fonte_codigo}`);
  if (!ehLicenca) return null;
  // Diário oficial não tem tipo: vale o título do ato. O órgão vem como
  // caminho ("Executivo > ... > Cetesb"): fica o último nível.
  const orgaoTexto = ORGAOS.find(([re]) => re.test(`${b.orgao || ""} ${texto} ${r.fonte_codigo.replace(/^SEC-/, "")}`))?.[1];
  const orgao = orgaoTexto || String(b.orgao || b.orgao_emissor || r.fonte_codigo).split(">").pop().trim();
  return {
    tipo: String(tipo).slice(0, 120),
    numero: numero ? String(numero).slice(0, 80) : null,
    orgao: orgao.slice(0, 120),
    data: dia(r.data_registro) || dia(b.emissao) || dia(b.data_emissao) || null,
    fonte: r.fonte_codigo,
    evidencia_id: r.evidencia_id || null,
  };
}

/**
 * Perfil completo: entra o que as fontes secundárias confirmaram (registros
 * com correlação direta) e a linha do tempo (resumo e estágio atual).
 */
function perfilCompleto(enriquecido, { registros = [], linhaTempo = null } = {}) {
  const perfil = { ...enriquecido, origem: { ...enriquecido.origem }, fontes: { ...enriquecido.fontes } };
  const diretos = registros.filter((r) => r.correlacao === "direta");
  const licencas = [...(enriquecido.licencas || [])];
  for (const r of diretos) {
    const l = licencaDoRegistro(r);
    if (l && !licencas.some((x) => x.fonte === l.fonte && x.numero === l.numero && x.data === l.data)) licencas.push(l);
    const b = r.registro || {};
    if (vazio(perfil.financiamento) && /BNDES/i.test(r.fonte_codigo)) {
      perfil.financiamento = `BNDES${b.valor_contratado ? ` R$ ${Number(b.valor_contratado).toLocaleString("pt-BR")}` : ""}`;
      perfil.origem.financiamento = "fonte_secundaria";
    }
    if (vazio(perfil.inicio_obra) && r.fonte_codigo === "SEC-CNO" && (b.data_inicio || b.inicio)) {
      perfil.inicio_obra = dia(b.data_inicio || b.inicio);
      perfil.origem.inicio_obra = "fonte_secundaria";
    }
  }
  perfil.licencas = licencas.sort((a, b) => String(a.data || "").localeCompare(String(b.data || "")));
  if (linhaTempo) {
    if (linhaTempo.resumo) perfil.resumo = linhaTempo.resumo;
    if (linhaTempo.estagio && perfil.origem.estagio !== "projeto") {
      perfil.estagio = linhaTempo.estagio;
      perfil.origem.estagio = "linha_tempo";
    }
  }
  perfil.fontes.registros_oficiais = diretos.length;
  return perfil;
}

/**
 * Grava o perfil e a etapa. Campos vazios do projeto (local, valor, objeto)
 * são preenchidos com o perfil; o que já existe no projeto não muda.
 */
async function gravarPerfil(db, projetoId, perfil, etapa) {
  if (!ETAPAS.includes(etapa)) throw new Error(`Etapa de perfil desconhecida: ${etapa}`);
  await db.query(
    `update capex_radar.projetos
        set perfil = $2::jsonb, perfil_etapa = $3, perfil_em = now(),
            objeto = coalesce(objeto, $4),
            uf = coalesce(uf, $5),
            municipio = coalesce(municipio, $6),
            -- Subprojeto não herda o valor do pacote: valor igual ao do projeto pai fica vazio.
            valor_estimado_brl = coalesce(valor_estimado_brl, case
              when $7::numeric is not distinct from (select pai.valor_estimado_brl from capex_radar.projetos pai where pai.id = projetos.projeto_pai_id)
              then null else $7::numeric end)
      where id = $1`,
    [
      projetoId, JSON.stringify(perfil), etapa,
      perfil.objeto || null,
      /^[A-Z]{2}$/.test(String(perfil.uf || "")) ? perfil.uf : null,
      perfil.municipio || null,
      perfil.valor_brl == null ? null : perfil.valor_brl,
    ],
  );
}

// Notícia que fala de licença ou liberação de órgão público: precisa de
// evidência do diário oficial (item 4 do Enriquecimento 2).
const LICENCA_RE = /\blicen[cç]a|\balvar[aá]|\boutorga|\bautoriza[cç][aã]o\b|\baprova[cç][aã]o (ambiental|da prefeitura|do estado)|\blicenciamento\b/i;
const DIARIO_RE = /^(CAPTURA-(DOE|DOU|QD|SIGPUB|DOM)|SEC-(DOU|DOE))/;

function falaDeLicenca(evidencia) {
  return LICENCA_RE.test(`${evidencia.titulo || ""} ${evidencia.enriquecimento?.resumo || ""}`);
}

/** Licença citada em notícia sem nenhum registro de diário oficial aceito. */
function licencaSemDiario(evidencias, registros) {
  const citam = evidencias.filter((e) => e.fonte_codigo === "gnews_rss" && falaDeLicenca(e));
  if (!citam.length) return null;
  const temDiario = registros.some((r) => r.correlacao === "direta" && DIARIO_RE.test(r.fonte_codigo));
  return temDiario ? null : citam.map((e) => String(e.id));
}

/**
 * Depois de corrigir o município do projeto: os registros que a pré-triagem
 * descartou por "não citar o município" e que citam o município novo voltam
 * para 'nao_avaliada' (sem classe), para o próximo julgamento. Revisão humana
 * não é tocada. Devolve quantos voltaram.
 */
async function reabrirPreTriagem(db, projetoId) {
  const { rows: [p] } = await db.query("select municipio from capex_radar.projetos where id = $1", [projetoId]);
  const dobrar = (s) => String(s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const alvo = dobrar(p?.municipio);
  if (alvo.length < 4) return 0;
  const { rows } = await db.query(
    `select id, registro from capex_radar.registros_analisados
      where projeto_id = $1 and motivo ilike 'Pré-triagem%munic%'
        and (revisado_por is null or revisado_por = 'usuario:claude-code' or revisado_por not like 'usuario:%')`,
    [projetoId],
  );
  const ids = rows.filter((r) => {
    const { contexto, ...campos } = r.registro || {};
    const texto = `${campos.municipio || ""} ${contexto || ""} ${JSON.stringify(campos)}`;
    return dobrar(texto).includes(alvo) || require("./enrichment/resolve").citaMunicipio(texto, p.municipio);
  }).map((r) => r.id);
  if (!ids.length) return 0;
  await db.query(
    `update capex_radar.registros_analisados
        set correlacao = 'nao_avaliada', classe = null, probabilidade = null,
            motivo = 'Município do projeto corrigido: aguardando novo julgamento', em = now()
      where id = any($1::bigint[])`,
    [ids],
  );
  return ids.length;
}

/**
 * Valida o município do projeto (src/municipios.js). Grafia quase igual é
 * corrigida; município que não existe na UF (ou mais de um no mesmo campo)
 * fica em municipio_pendencia para revisão. Rede fora do ar não muda nada.
 */
async function validarLocalDoProjeto(db, projetoId) {
  const { rows: [p] } = await db.query("select municipio, uf, codigo_ibge from capex_radar.projetos where id = $1", [projetoId]);
  if (!p?.municipio || !p?.uf) {
    if (p) await db.query("update capex_radar.projetos set municipio_pendencia = null where id = $1 and municipio_pendencia is not null", [projetoId]);
    return null;
  }
  const { validarMunicipio } = require("./municipios");
  const partes = String(p.municipio).split(/\s+e\s+|\s*[,;/]\s*/i).map((s) => s.trim()).filter(Boolean);
  if (partes.length > 1) {
    const validas = [];
    for (const parte of partes) {
      const v = await validarMunicipio(parte, p.uf);
      if (v.valido) validas.push(v.nome);
    }
    // Projeto pai já dividido: cada município válido tem um filho por localidade.
    const { rows: filhos } = await db.query(
      "select municipio from capex_radar.projetos where projeto_pai_id = $1 and relacao = 'localidade' and status <> 'descartado'",
      [projetoId],
    );
    const dobrar = (s) => String(s || "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
    const cobertos = new Set(filhos.map((f) => dobrar(f.municipio)));
    if (validas.length === partes.length && validas.every((m) => cobertos.has(dobrar(m)))) {
      await db.query("update capex_radar.projetos set municipio_pendencia = null where id = $1 and municipio_pendencia is not null", [projetoId]);
      return { valido: true, dividido: true, localidades: validas };
    }
    const pendencia = { motivo: `"${p.municipio}" junta mais de um município: dividir o projeto em localidades`, sugestoes: validas, em: new Date().toISOString() };
    await db.query("update capex_radar.projetos set municipio_pendencia = $2::jsonb where id = $1", [projetoId, JSON.stringify(pendencia)]);
    return { valido: false, ...pendencia };
  }
  const v = await validarMunicipio(p.municipio, p.uf);
  if (!v.verificado) return v;
  if (v.valido) {
    const mudou = String(p.municipio) !== String(v.nome);
    await db.query(
      `update capex_radar.projetos set municipio = $2, codigo_ibge = coalesce($3, codigo_ibge), municipio_pendencia = null
        where id = $1 and (municipio is distinct from $2 or codigo_ibge is null or municipio_pendencia is not null)`,
      [projetoId, v.nome, v.ibge],
    );
    if (mudou) await reabrirPreTriagem(db, projetoId);
    return v;
  }
  await db.query("update capex_radar.projetos set municipio_pendencia = $2::jsonb where id = $1",
    [projetoId, JSON.stringify({ motivo: v.motivo, sugestoes: v.sugestoes || [], em: new Date().toISOString() })]);
  return v;
}

/**
 * Monta o perfil do projeto até a etapa mais alta que os dados permitem:
 * completo se já passou pelo Enriquecimento 2 (fontes secundárias), senão
 * enriquecido se há matéria lida, senão inicial. Grava e devolve a etapa.
 */
// Evidências fortes que marcam o lançamento do projeto, com a origem gravada.
const FONTES_LANCAMENTO = { gnews_rss: "noticia", "SEC-CNO": "cno" };

/**
 * Data de lançamento proposta (função pura). O lançamento é a data da
 * primeira evidência forte aceita (notícia ou obra do CNO), não a do fato que
 * a notícia conta: uma inauguração noticiada não é o lançamento. A data
 * informada por uma pessoa (origem manual) fica; se houver evidência anterior
 * a ela, vai em ref.mais_antiga para o alerta da ficha.
 * projeto: { data_anuncio, data_anuncio_origem }; primeira: evidência ou null.
 */
function lancamentoProposto(projeto, primeira) {
  const atual = dia(projeto?.data_anuncio);
  const ref = primeira && dia(primeira.data_original)
    ? { evidencia_id: String(primeira.id), titulo: primeira.titulo || null, fonte: primeira.fonte_codigo, data: dia(primeira.data_original) }
    : null;
  if (projeto?.data_anuncio_origem === "manual") {
    const maisAntiga = ref && atual && ref.data < atual ? ref : null;
    return { data: atual, origem: "manual", ref: maisAntiga ? { mais_antiga: maisAntiga } : null };
  }
  if (!ref) return { data: atual, origem: projeto?.data_anuncio_origem || null, ref: projeto?.data_anuncio_ref || null };
  return { data: ref.data, origem: FONTES_LANCAMENTO[ref.fonte] || "noticia", ref };
}

async function primeiraEvidenciaForte(db, projetoId) {
  const { rows: [primeira] } = await db.query(
    `select e.id, e.titulo, e.fonte_codigo, e.data_original
       from capex_radar.evidencia_projeto ep
       join capex_radar.evidencias e on e.id = ep.evidencia_id
      where ep.projeto_id = $1 and ep.situacao = 'aceito' and ep.descarte is null
        and e.fonte_codigo = any($2::text[]) and e.data_original is not null
      order by e.data_original, e.criado_em
      limit 1`,
    [projetoId, Object.keys(FONTES_LANCAMENTO)],
  );
  return primeira || null;
}

/**
 * Recalcula a data de lançamento do projeto pela primeira evidência forte.
 * Com { seco: true } só devolve a proposta. Devolve { antes, depois, origem,
 * ref, mudou } ou null sem projeto.
 */
async function recalcularLancamento(db, projetoId, { seco = false } = {}) {
  const { rows: [projeto] } = await db.query(
    "select id, data_anuncio, data_anuncio_origem, data_anuncio_ref from capex_radar.projetos where id = $1",
    [projetoId],
  );
  if (!projeto) return null;
  const primeira = await primeiraEvidenciaForte(db, projetoId);
  const proposta = lancamentoProposto(projeto, primeira);
  const antes = dia(projeto.data_anuncio);
  const mudou = proposta.data !== antes || proposta.origem !== (projeto.data_anuncio_origem || null)
    || JSON.stringify(proposta.ref) !== JSON.stringify(projeto.data_anuncio_ref || null);
  if (mudou && !seco) {
    await db.query(
      `update capex_radar.projetos
          set data_anuncio = $2::date, data_anuncio_origem = $3, data_anuncio_ref = $4::jsonb, atualizado_em = now()
        where id = $1`,
      [projetoId, proposta.data, proposta.origem, proposta.ref ? JSON.stringify(proposta.ref) : null],
    );
  }
  return { antes, depois: proposta.data, origem: proposta.origem, ref: proposta.ref, mudou: proposta.data !== antes };
}

async function montarPerfil(db, projetoId) {
  await validarLocalDoProjeto(db, projetoId).catch(() => null);
  await recalcularLancamento(db, projetoId);
  const { rows: [projeto] } = await db.query(
    `select id, titulo, objeto, uf, municipio, valor_estimado_brl, estagio, data_anuncio, data_fim,
            secundarias, linha_tempo
       from capex_radar.projetos where id = $1`,
    [projetoId],
  );
  if (!projeto) return null;
  const { rows: evidencias } = await db.query(
    `select e.id, e.titulo, e.fonte_codigo, e.data_original, e.extracao, e.enriquecimento
       from capex_radar.evidencia_projeto ep
       join capex_radar.evidencias e on e.id = ep.evidencia_id
      where ep.projeto_id = $1 and ep.situacao = 'aceito'`,
    [projetoId],
  );
  const { rows: todosRegistros } = await db.query(
    `select id, fonte_codigo, registro, data_registro, correlacao, evidencia_id, classe, probabilidade, motivo
       from capex_radar.registros_analisados where projeto_id = $1`,
    [projetoId],
  );
  // Registro cuja evidência saiu do projeto (outra obra, cronologia) não conta.
  const aceitas = new Set(evidencias.map((e) => String(e.id)));
  const registrosValidos = todosRegistros.filter((r) => !r.evidencia_id || aceitas.has(String(r.evidencia_id)));
  let perfil = perfilInicial(projeto, evidencias);
  let etapa = "inicial";
  if (evidencias.some((e) => e.enriquecimento?.perfil)) {
    perfil = perfilEnriquecido(perfil, evidencias);
    etapa = "enriquecido";
  }
  if (projeto.secundarias) {
    perfil = perfilCompleto(perfil, { registros: registrosValidos, linhaTempo: projeto.linha_tempo });
    etapa = "completo";
  }
  perfil.licencas_sem_diario = licencaSemDiario(evidencias, registrosValidos);
  // Possibilidades: registros incertos ou improváveis (sql/031), para revisão.
  perfil.possibilidades = todosRegistros
    .filter((r) => r.classe === "incerta" || r.classe === "improvavel")
    .sort((a, b) => (b.probabilidade || 0) - (a.probabilidade || 0))
    .slice(0, 30)
    .map((r) => {
      const b = r.registro || {};
      return {
        registro_id: r.id, fonte: r.fonte_codigo, classe: r.classe, probabilidade: r.probabilidade,
        data: dia(r.data_registro), titulo: String(b.titulo || b.nome || b.descricao || b.assunto || b.empreendimento || r.fonte_codigo).slice(0, 160),
        motivo: r.motivo || null,
      };
    });
  completarArea(perfil, projeto, evidencias);
  await gravarPerfil(db, projetoId, perfil, etapa);
  return { etapa, perfil };
}

/** Perfil atual do projeto com a área completada pelos textos, sem gravar. */
async function perfilComArea(db, projetoId) {
  const { rows: [projeto] } = await db.query("select id, objeto, perfil from capex_radar.projetos where id = $1", [projetoId]);
  if (!projeto) return null;
  const { rows: evidencias } = await db.query(
    `select e.titulo, e.fonte_codigo, e.extracao, e.enriquecimento
       from capex_radar.evidencia_projeto ep join capex_radar.evidencias e on e.id = ep.evidencia_id
      where ep.projeto_id = $1 and ep.situacao = 'aceito'`,
    [projetoId],
  );
  const perfil = { ...(projeto.perfil || {}), origem: { ...(projeto.perfil?.origem || {}) } };
  return completarArea(perfil, projeto, evidencias);
}

/**
 * Área do projeto (construída e terreno) lida nos textos das notícias quando a
 * matéria não a deu em número: serve para comparar o porte das obras do CNO
 * (src/capex-porte.js).
 */
function completarArea(perfil, projeto, evidencias = []) {
  if (!vazio(perfil.area_construida_m2) || !vazio(perfil.area_terreno_m2)) return perfil;
  // Só notícia: o resumo e a capacidade do perfil podem ter vindo de um
  // registro oficial (a área da própria obra do CNO), o que tornaria a comparação circular.
  const textos = [projeto?.objeto];
  for (const e of evidencias) {
    if (e.fonte_codigo !== "gnews_rss") continue;
    const en = e.enriquecimento || {};
    textos.push(e.titulo, e.extracao?.objeto, en.resumo, en.perfil?.capacidade, en.perfil?.objeto, ...(en.trechos || []));
  }
  const area = require("./capex-porte").areaDosTextos(textos.filter(Boolean));
  for (const campo of ["area_construida_m2", "area_terreno_m2"]) {
    const valor = area[campo.replace("area_", "")];
    if (valor) { perfil[campo] = valor; perfil.origem[campo] = "texto"; }
  }
  return perfil;
}

module.exports = {
  reabrirPreTriagem,
  validarLocalDoProjeto,
  CAMPOS,
  falaDeLicenca,
  licencaSemDiario,
  montarPerfil,
  completarArea,
  perfilComArea,
  lancamentoProposto,
  recalcularLancamento,
  FONTES_LANCAMENTO,
  ETAPAS,
  perfilVazio,
  perfilInicial,
  perfilEnriquecido,
  perfilCompleto,
  licencaDoRegistro,
  gravarPerfil,
};
