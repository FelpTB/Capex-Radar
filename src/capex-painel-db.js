// Leituras e decisões da tela de Monitoramento (capex_radar, Fase 4).
//
// Toda escrita roda numa transação com o ator usuario:painel, para o
// log_acao registrar quem decidiu. A IA só sugere; aqui a revisão aceita,
// rejeita, cria projeto ou descarta a notícia.
const { pool } = require("./db");
const fases = require("./capex-fases");

const ATOR = "usuario:painel";

// Decisão de uma pessoa (painel ou modelo dela via MCP): vira rótulo de treino.
const ehHumano = (ator) => String(ator).startsWith("usuario:");

// Situações da notícia na tela, a partir de triagem, extracao, vínculos e fases.
// "A revisar" só traz o que passou por todas as fases de IA ligadas
// (capex-fases.js); o que ainda está entre o Filtro 1 e o Filtro 3 fica em
// "Em processamento".
const SITUACOES = {
  revisar: "A revisar",
  processando: "Em processamento",
  nao_triadas: "Sem triagem",
  vinculadas: "Vinculadas",
  descartadas: "Descartadas",
  todas: "Todas",
};

const FILTRO_SITUACAO = {
  // Fila das fases de IA: triada como possível CapEx e sem decisão final.
  funil: fases.NO_FUNIL,
  revisar: `(${fases.NO_FUNIL} and ${fases.condicaoPronta()})`,
  processando: `(${fases.NO_FUNIL} and not coalesce(${fases.condicaoPronta()}, false))`,
  nao_triadas: "e.triagem = 'pendente' and e.extracao is null",
  vinculadas: "e.triagem = 'vinculada'",
  descartadas: "e.triagem = 'descartada'",
  todas: "true",
};

async function emTransacao(trabalho, ator = ATOR) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('capex_radar.ator', $1, true)", [ator]);
    const resultado = await trabalho(client);
    await client.query("commit");
    return resultado;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function resumoGrupos() {
  const { rows } = await pool.query(`
    select g.id, g.nome, g.nicho,
           coalesce(g.grupo_economico_id, g.id) as grupo_economico_id,
           coalesce((select ge.nome from capex_radar.grupos_economicos ge where ge.id = g.grupo_economico_id), g.nome) as grupo_economico,
           count(e.id)::int as total,
           count(e.id) filter (where e.triagem = 'pendente' and e.extracao is null)::int as nao_triadas,
           count(e.id) filter (where ${FILTRO_SITUACAO.revisar})::int as revisar,
           count(e.id) filter (where ${FILTRO_SITUACAO.processando})::int as processando,
           count(e.id) filter (where e.triagem = 'vinculada')::int as vinculadas,
           count(e.id) filter (where e.triagem = 'descartada')::int as descartadas,
           (select count(*)::int from capex_radar.projetos p
             where p.grupo_id = g.id and p.status <> 'descartado') as projetos,
           (select max(j.coletado_em) from capex_radar.coleta_janela j
             where j.grupo_id = g.id and j.status = 'ok') as ultima_coleta
      from capex_radar.grupos g
      left join capex_radar.evidencias e on e.grupo_id = g.id
     where g.ativo
     group by g.id
     order by g.nicho, g.nome`);
  return rows;
}

async function listarNoticias({ grupoId = null, situacao = "revisar", limite = 150, id = null } = {}) {
  const filtro = id ? "e.id = $3" : FILTRO_SITUACAO[situacao] || FILTRO_SITUACAO.revisar;
  const { rows } = await pool.query(
    `select e.id, e.titulo, e.url, e.veiculo, e.data_original, e.triagem, e.triagem_motivo,
            e.extracao, e.enriquecimento, e.filtro_final,
            coalesce(${FILTRO_SITUACAO.processando}, false) as em_processamento,
            g.id as grupo_id, g.nome as grupo, g.nicho,
            sug.projeto_id as sugerido_projeto_id, sug.projeto_titulo as sugerido_projeto,
            sug.confianca as sugerido_confianca,
            ag.decisao as agente_decisao, ag.motivo as agente_motivo, ag.confianca as agente_confianca,
            ag.acao as agente_acao, ag.acao_motivo as agente_trava
       from capex_radar.evidencias e
       join capex_radar.grupos g on g.id = e.grupo_id
       left join lateral (
         select ep.projeto_id, p.titulo as projeto_titulo, ep.confianca
           from capex_radar.evidencia_projeto ep
           join capex_radar.projetos p on p.id = ep.projeto_id
          where ep.evidencia_id = e.id and ep.situacao = 'sugerido'
          order by ep.confianca desc nulls last
          limit 1
       ) sug on true
       left join lateral (
         select d.decisao, d.motivo, d.confianca, d.acao, d.acao_motivo
           from capex_radar.agente_decisao d
          where d.evidencia_id = e.id
          order by d.criado_em desc
          limit 1
       ) ag on true
      where ($1::uuid is null or e.grupo_id = $1 or g.grupo_economico_id = $1) and ${filtro}
      order by e.data_original desc nulls last
      limit $2`,
    id ? [grupoId, limite, id] : [grupoId, limite],
  );
  return rows;
}

/**
 * Obras de cada projeto, para o dropdown do card na Carteira: as matrículas
 * do CNO ligadas (certeira ou provável) e os projetos filhos (subprojeto,
 * localidade, expansão), cada filho com as suas matrículas.
 */
async function obrasDosProjetos(ids) {
  const porProjeto = new Map();
  if (!ids.length) return porProjeto;
  const { rows: filhos } = await pool.query(
    `select id, projeto_pai_id, relacao, titulo, objeto, estagio, valor_estimado_brl, uf, municipio
       from capex_radar.projetos
      where projeto_pai_id = any($1::uuid[]) and status <> 'descartado'
      order by titulo`,
    [ids],
  );
  const { rows: cno } = await pool.query(
    `select projeto_id, registro->>'cno' as cno, coalesce(nullif(registro->>'nome', ''), registro->>'empresa') as nome,
            registro->>'municipio' as municipio, nullif(registro->>'area', '')::numeric as area, registro->>'inicio' as inicio,
            registro->>'situacao' as situacao, a.categoria, a.destinacao
       from capex_radar.registros_analisados r
       left join lateral (
         select x->>'categoria' as categoria, x->>'destinacao' as destinacao
           from jsonb_array_elements(coalesce(r.registro->'areas', '[]'::jsonb)) x
          order by (x->>'categoria' = 'Existente'), (x->>'metragem')::numeric desc nulls last limit 1
       ) a on true
      where r.fonte_codigo = 'SEC-CNO' and r.classe in ('certeira', 'provavel') and r.projeto_id = any($1::uuid[])
      order by registro->>'inicio' desc nulls last`,
    [[...ids, ...filhos.map((f) => f.id)]],
  );
  const doProjeto = (id) => cno.filter((c) => c.projeto_id === id).map((c) => ({ tipo: "cno", ...c }));
  for (const id of ids) {
    const lista = [
      ...doProjeto(id),
      ...filhos.filter((f) => f.projeto_pai_id === id).flatMap((f) => [{ tipo: "filho", ...f }, ...doProjeto(f.id)]),
    ];
    if (lista.length) porProjeto.set(id, lista);
  }
  return porProjeto;
}

/** Uma notícia no formato do card, para redesenhar só ele depois de uma ação. */
async function noticiaDoCard(id) {
  return (await listarNoticias({ id, limite: 1 }))[0] || null;
}

function diaIso(valor) {
  return valor ? new Date(valor).toISOString().slice(0, 10) : null;
}

// O que se sabe do projeto: a leitura do Enriquecimento (texto da matéria)
// vale sobre a da triagem (só a manchete), campo a campo.
const CAMPOS_LEITURA = ["objeto", "uf", "municipio", "valor_brl", "estagio", "data_fato", "filial_sugerida"];

function leituraDaNoticia({ extracao, enriquecimento }) {
  const base = { ...(extracao || {}) };
  const perfil = enriquecimento?.perfil || {};
  for (const campo of CAMPOS_LEITURA) {
    if (perfil[campo] !== undefined && perfil[campo] !== null) base[campo] = perfil[campo];
  }
  return base;
}

/**
 * Aprovação com um clique a partir do card: aceita a sugestão de vínculo da
 * IA ou cria o projeto com a leitura da IA (matriz principal, filial sugerida).
 */
async function aprovarNoticia(evidenciaId, { ator = ATOR } = {}) {
  const { rows: [noticia] } = await pool.query(
    `select e.id, e.titulo, e.extracao, e.enriquecimento, e.data_original, g.nome as grupo,
            (select ep.projeto_id from capex_radar.evidencia_projeto ep
              where ep.evidencia_id = e.id and ep.situacao = 'sugerido'
              order by ep.confianca desc nulls last limit 1) as sugerido,
            (select m.cnpj from capex_radar.matrizes m where m.grupo_id = e.grupo_id
              order by (m.papel = 'principal') desc, m.razao_social limit 1) as matriz
       from capex_radar.evidencias e
       join capex_radar.grupos g on g.id = e.grupo_id
      where e.id = $1`,
    [evidenciaId],
  );
  if (!noticia) throw new Error("Notícia não encontrada");
  if (noticia.sugerido) {
    await vincularNoticia(evidenciaId, noticia.sugerido, { ator });
    return { acao: "vinculada", projeto_id: noticia.sugerido };
  }
  if (!noticia.matriz) throw new Error(`${noticia.grupo} ainda não tem CNPJ cadastrado; o projeto não pode nascer.`);
  const ex = leituraDaNoticia(noticia);
  const dataFato = /^\d{4}-\d{2}-\d{2}$/.test(ex.data_fato || "") ? ex.data_fato : null;
  const projeto = await criarProjetoDaNoticia(evidenciaId, {
    titulo: `${noticia.grupo} — ${ex.objeto || noticia.titulo}`.slice(0, 200),
    matriz_cnpj: noticia.matriz,
    filial_cnpj: ex.filial_sugerida?.cnpj || null,
    uf: ex.uf || null,
    municipio: ex.municipio || null,
    objeto: ex.objeto || null,
    valor_estimado_brl: ex.valor_brl ?? null,
    estagio: ex.estagio || "anuncio",
    data_anuncio: dataFato || diaIso(noticia.data_original),
  }, { ator });
  return { acao: "projeto_criado", projeto_id: projeto.id, projeto_titulo: projeto.titulo };
}

/** Desfaz um descarte: a notícia volta para a revisão (ou para a fila da IA). */
async function restaurarNoticia(evidenciaId, { ator = ATOR } = {}) {
  return emTransacao(async (client) => {
    await client.query(
      `update capex_radar.evidencias
          set triagem = case when (extracao->>'capex')::boolean then 'novo_projeto' else 'pendente' end,
              triagem_motivo = null,
              extracao = case when extracao->>'etapa' = 'regras' then null else extracao end
        where id = $1 and triagem = 'descartada'`,
      [evidenciaId],
    );
    // Desfazer um descarte do agente pelo card conta como avaliação: estava errado.
    await client.query(
      `update capex_radar.agente_decisao
          set desfeita = true,
              avaliacao = coalesce(avaliacao, 'incorreta'),
              avaliado_por = coalesce(avaliado_por, $2), avaliado_em = coalesce(avaliado_em, now())
        where evidencia_id = $1 and acao = 'descartada' and not desfeita`,
      [evidenciaId, `${ator} (desfez)`],
    ).catch((error) => { if (error.code !== "42P01") throw error; });
  }, ator);
}

/** Janelas de busca de um grupo, com a consulta usada e o resultado. */
async function historicoBuscas(grupoId) {
  const [grupo, termos, janelas] = await Promise.all([
    pool.query("select id, nome, nicho from capex_radar.grupos where id = $1", [grupoId]),
    pool.query(
      `select termo, tipo, ativo from capex_radar.grupo_termos
        where grupo_id = $1 order by ativo desc, tipo, termo`,
      [grupoId],
    ),
    pool.query(
      `select to_char(j.desde, 'YYYY-MM-DD') as desde, to_char(j.ate, 'YYYY-MM-DD') as ate,
              j.consulta, j.itens, j.novos, j.status, j.erro, j.coletado_em,
              (select count(*)::int from capex_radar.evidencias e
                where e.grupo_id = j.grupo_id and e.data_original >= j.desde and e.data_original < j.ate) as guardadas
         from capex_radar.coleta_janela j
        where j.grupo_id = $1
        order by j.coletado_em desc, j.desde desc
        limit 200`,
      [grupoId],
    ),
  ]);
  if (!grupo.rows[0]) return null;
  return { grupo: grupo.rows[0], termos: termos.rows, janelas: janelas.rows };
}

/** Notícias guardadas de um grupo numa janela [desde, ate). */
async function noticiasDaJanela(grupoId, desde, ate) {
  const { rows } = await pool.query(
    `select id, titulo, veiculo, data_original, triagem, url
       from capex_radar.evidencias
      where grupo_id = $1 and data_original >= $2 and data_original < $3
      order by data_original desc
      limit 120`,
    [grupoId, desde, ate],
  );
  return rows;
}

async function obterNoticia(id) {
  const { rows } = await pool.query(
    `select e.*, g.nome as grupo, g.nicho
       from capex_radar.evidencias e
       left join capex_radar.grupos g on g.id = e.grupo_id
      where e.id = $1`,
    [id],
  );
  const noticia = rows[0];
  if (!noticia) return null;
  const [vinculos, projetos, matrizes, filiais] = await Promise.all([
    pool.query(
      `select ep.*, p.titulo as projeto_titulo
         from capex_radar.evidencia_projeto ep
         join capex_radar.projetos p on p.id = ep.projeto_id
        where ep.evidencia_id = $1
        order by ep.sugerido_em`,
      [id],
    ),
    pool.query(
      `select id, titulo, uf, municipio, estagio from capex_radar.projetos
        where grupo_id = $1 and status <> 'descartado' order by atualizado_em desc`,
      [noticia.grupo_id],
    ),
    pool.query(
      `select cnpj, razao_social, papel, uf, municipio from capex_radar.matrizes
        where grupo_id = $1 order by (papel = 'principal') desc, razao_social`,
      [noticia.grupo_id],
    ),
    pool.query(
      `select cnpj, municipio, uf, prioridade, nome_fantasia from capex_radar.vw_filiais
        where grupo_id = $1 and prioritaria
          and ($2::text is null or uf = $2)
        order by uf, municipio, cnpj
        limit 300`,
      [noticia.grupo_id, noticia.extracao?.uf || noticia.uf || null],
    ),
  ]);
  return {
    noticia,
    vinculos: vinculos.rows,
    projetos: projetos.rows,
    matrizes: matrizes.rows,
    filiais: filiais.rows,
  };
}

// Quando a revisão humana decide uma notícia que o agente deixou para ela,
// a decisão humana vira o rótulo da decisão do agente (conjunto de treino).
async function rotularPelaRevisao(client, evidenciaId, decisaoHumana, motivo = null, ator = ATOR) {
  await client.query(
    `update capex_radar.agente_decisao
        set avaliacao = case when decisao = $2 then 'correta' else 'incorreta' end,
            decisao_correta = $2, motivo_correto = $3,
            avaliado_por = $4, avaliado_em = now()
      where evidencia_id = $1 and acao = 'revisao_humana' and avaliacao is null`,
    [evidenciaId, decisaoHumana, motivo, `${ator} (revisão)`],
  ).catch((error) => {
    // Sem a migração 022 a tabela não existe; a revisão segue normalmente.
    if (error.code !== "42P01") throw error;
  });
}

async function marcarVinculada(client, evidenciaId) {
  await client.query(
    "update capex_radar.evidencias set triagem = 'vinculada' where id = $1",
    [evidenciaId],
  );
}

/**
 * Cria o projeto a partir da notícia e aceita o vínculo na mesma transação.
 * O agente passa ator, origem 'ia', status 'em_revisao' e os dados do vínculo.
 */
async function criarProjetoDaNoticia(evidenciaId, dados, { ator = ATOR, origem = "manual", status = "ativo", vinculo = {} } = {}) {
  return emTransacao(async (client) => {
    const { rows: [noticia] } = await client.query(
      "select id, grupo_id from capex_radar.evidencias where id = $1 for update",
      [evidenciaId],
    );
    if (!noticia?.grupo_id) throw new Error("Notícia sem empresa: não dá para criar o projeto.");
    // Subprojeto não herda o valor do pacote: a notícia do subprojeto costuma
    // citar o total do pai, e o valor seria somado duas vezes na carteira.
    let valor = dados.valor_estimado_brl ?? null;
    if (valor != null && dados.projeto_pai_id) {
      const { rows: [pai] } = await client.query("select valor_estimado_brl from capex_radar.projetos where id = $1", [dados.projeto_pai_id]);
      if (pai?.valor_estimado_brl != null && Number(pai.valor_estimado_brl) === Number(valor)) valor = null;
    }
    const { rows: [projeto] } = await client.query(
      `insert into capex_radar.projetos
         (titulo, grupo_id, matriz_cnpj, filial_cnpj, uf, municipio, objeto,
          valor_estimado_brl, fonte_valor, estagio, data_anuncio, evidencia_primaria_id, status,
          projeto_pai_id, relacao)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       returning id, titulo`,
      [dados.titulo, noticia.grupo_id, dados.matriz_cnpj, dados.filial_cnpj || null,
        dados.uf || null, dados.municipio || null, dados.objeto || null,
        valor, valor ? "noticia" : null,
        dados.estagio, dados.data_anuncio || null, evidenciaId, status,
        dados.projeto_pai_id || null, dados.projeto_pai_id ? dados.relacao || null : null],
    );
    await client.query(
      `insert into capex_radar.evidencia_projeto
         (evidencia_id, projeto_id, origem, situacao, confianca, motivo, modelo, revisado_por, revisado_em)
       values ($1, $2, $3, 'aceito', $4, $5, $6, $7, now())`,
      [evidenciaId, projeto.id, origem, vinculo.confianca ?? null, vinculo.motivo ?? null, vinculo.modelo ?? null, ator],
    );
    await client.query(
      `update capex_radar.evidencia_projeto set situacao = 'rejeitado', revisado_por = $2, revisado_em = now()
        where evidencia_id = $1 and situacao = 'sugerido'`,
      [evidenciaId, ator],
    );
    await marcarVinculada(client, evidenciaId);
    if (ehHumano(ator)) await rotularPelaRevisao(client, evidenciaId, "criar_projeto", null, ator);
    return projeto;
  }, ator);
}

/** Liga a notícia a um projeto do mesmo grupo (aceita a sugestão, se houver). */
async function vincularNoticia(evidenciaId, projetoId, { ator = ATOR, origem = "manual", vinculo = {} } = {}) {
  return emTransacao(async (client) => {
    const { rows } = await client.query(
      `select p.id from capex_radar.projetos p
         join capex_radar.evidencias e on e.grupo_id = p.grupo_id
        where p.id = $1 and e.id = $2`,
      [projetoId, evidenciaId],
    );
    if (!rows.length) throw new Error("O projeto não é da mesma empresa da notícia.");
    await client.query(
      `insert into capex_radar.evidencia_projeto
         (evidencia_id, projeto_id, origem, situacao, confianca, motivo, modelo, revisado_por, revisado_em)
       values ($1, $2, $3, 'aceito', $4, $5, $6, $7, now())
       on conflict (evidencia_id, projeto_id) do update
         set situacao = 'aceito', revisado_por = excluded.revisado_por, revisado_em = now()`,
      [evidenciaId, projetoId, origem, vinculo.confianca ?? null, vinculo.motivo ?? null, vinculo.modelo ?? null, ator],
    );
    await client.query(
      `update capex_radar.evidencia_projeto set situacao = 'rejeitado', revisado_por = $3, revisado_em = now()
        where evidencia_id = $1 and projeto_id <> $2 and situacao = 'sugerido'`,
      [evidenciaId, projetoId, ator],
    );
    await marcarVinculada(client, evidenciaId);
    if (ehHumano(ator)) await rotularPelaRevisao(client, evidenciaId, "vincular", null, ator);
  }, ator);
}

/** Rejeita a sugestão da IA; a notícia volta como possível projeto novo. */
async function rejeitarSugestao(evidenciaId, projetoId) {
  return emTransacao(async (client) => {
    await client.query(
      `update capex_radar.evidencia_projeto set situacao = 'rejeitado', revisado_por = $3, revisado_em = now()
        where evidencia_id = $1 and projeto_id = $2 and situacao = 'sugerido'`,
      [evidenciaId, projetoId, ATOR],
    );
    await client.query(
      `update capex_radar.evidencias set triagem = 'novo_projeto'
        where id = $1 and triagem = 'pendente'
          and not exists (select 1 from capex_radar.evidencia_projeto
                           where evidencia_id = $1 and situacao in ('sugerido', 'aceito'))`,
      [evidenciaId],
    );
  });
}

async function descartarNoticia(evidenciaId, motivo, { ator = ATOR, rotulo = "Revisão" } = {}) {
  return emTransacao(async (client) => {
    await client.query(
      `update capex_radar.evidencias set triagem = 'descartada', triagem_motivo = $2 where id = $1`,
      [evidenciaId, `${rotulo}: ${motivo || "não é projeto"}`],
    );
    await client.query(
      `update capex_radar.evidencia_projeto set situacao = 'rejeitado', revisado_por = $2, revisado_em = now()
        where evidencia_id = $1 and situacao = 'sugerido'`,
      [evidenciaId, ator],
    );
    if (ehHumano(ator)) await rotularPelaRevisao(client, evidenciaId, "descartar", motivo || null, ator);
  }, ator);
}

/**
 * Tira a notícia dos projetos em que estava aceita (Filtro 2 do fluxo v2).
 * Projeto em revisão que fica sem nenhuma notícia aceita é descartado.
 */
async function retirarDoProjeto(evidenciaId, motivo, { ator = ATOR } = {}) {
  return emTransacao(async (client) => {
    const { rows } = await client.query(
      `update capex_radar.evidencia_projeto
          set situacao = 'rejeitado', motivo = $2, revisado_por = $3, revisado_em = now()
        where evidencia_id = $1 and situacao = 'aceito'
        returning projeto_id`,
      [evidenciaId, String(motivo || "").slice(0, 300) || null, ator],
    );
    const vazios = [];
    for (const { projeto_id: id } of rows) {
      const r = await client.query(
        `update capex_radar.projetos p
            set status = 'descartado', atualizado_em = now(),
                avaliacao = coalesce(p.avaliacao, '{}'::jsonb) || jsonb_build_object(
                  'status_anterior', p.status, 'motivo', $2::text, 'por', $3::text, 'em', now())
          where p.id = $1 and p.status = 'em_revisao'
            and not exists (select 1 from capex_radar.evidencia_projeto ep where ep.projeto_id = p.id and ep.situacao = 'aceito')
          returning p.id`,
        [id, `Filtro 2: ${motivo || "notícia retirada"}`, ator],
      );
      if (r.rowCount) vazios.push(id);
    }
    return { projetos: rows.map((r) => r.projeto_id), descartados: vazios };
  }, ator);
}

/**
 * Eficiência das fontes. Primárias: o funil das notícias (captação até a
 * ligação com um projeto) e os veículos. Secundárias: registros analisados
 * por fonte e por classe (sql/031).
 */
/**
 * Evidências por classe (aba Evidências). Junta três origens:
 *  - evidências aceitas nos projetos (notícias e registros), com a classe do
 *    registro oficial ou, nas notícias, a da confiança da ligação;
 *  - registros oficiais analisados que não viraram evidência (possibilidades
 *    e descartes do especialista);
 *  - notícias tiradas do projeto (Filtro 1 e cronologia).
 * Sem classe escolhida, traz até porClasse itens de cada seção; com classe,
 * pagina só aquela. Devolve também a contagem de cada seção e os marcos da
 * linha do tempo dos projetos listados.
 */
async function evidenciasPorClasse({ grupo = "", tipo = "", fonte = "", q = "", classe = "", pagina = 1, porClasse = 25, porPagina = 200 } = {}) {
  const base = `
    with base as (
      select 'evidencia' as item, e.id::text as id, e.titulo, e.url, e.veiculo, e.data_original as data, e.fonte_codigo,
             e.fonte_codigo !~ '^(SEC-|CAPTURA-)' as noticia, null::jsonb as registro,
             ep.origem, coalesce(r.probabilidade, ep.confianca)::int as probabilidade,
             coalesce(r.classe, case when ep.confianca is not null then capex_radar.classe_da_probabilidade(ep.confianca) else 'sem_nota' end) as classe,
             coalesce(r.motivo, ep.motivo) as motivo,
             coalesce(r.revisado_por, ep.revisado_por, r.analisado_por, ep.sugerido_por) as avaliado_por,
             coalesce(r.revisado_em, ep.revisado_em, r.em, ep.sugerido_em) as avaliado_em,
             (coalesce(r.revisado_por like 'usuario:%' and r.revisado_por <> 'usuario:claude-code', false) or coalesce(ep.revisado_por like 'usuario:%' and ep.revisado_por <> 'usuario:claude-code', false)) as revisado,
             e.filtro->>'justificativa' as filtro2, e.filtro_final->>'justificativa' as filtro3,
             null::text as descarte, p.id as projeto_id, p.titulo as projeto, p.uf, p.municipio, p.grupo_id
        from capex_radar.evidencia_projeto ep
        join capex_radar.evidencias e on e.id = ep.evidencia_id
        join capex_radar.projetos p on p.id = ep.projeto_id and p.status <> 'descartado'
        left join lateral (
          select classe, probabilidade, motivo, analisado_por, em, revisado_por, revisado_em
            from capex_radar.registros_analisados ra
           where ra.evidencia_id = e.id and ra.projeto_id = p.id limit 1
        ) r on true
       where ep.situacao = 'aceito'
      union all
      select 'registro', r.id::text, null, null, null, r.data_registro, r.fonte_codigo, false, r.registro,
             null, r.probabilidade, r.classe, r.motivo, coalesce(r.revisado_por, r.analisado_por), coalesce(r.revisado_em, r.em),
             coalesce(r.revisado_por like 'usuario:%' and r.revisado_por <> 'usuario:claude-code', false), null, null, null, p.id, p.titulo, p.uf, p.municipio, p.grupo_id
        from capex_radar.registros_analisados r
        join capex_radar.projetos p on p.id = r.projeto_id and p.status <> 'descartado'
       where r.classe is not null
         and not exists (select 1 from capex_radar.evidencia_projeto ep
                          where ep.evidencia_id = r.evidencia_id and ep.projeto_id = r.projeto_id and ep.situacao = 'aceito')
      union all
      select 'descartada', e.id::text, e.titulo, e.url, e.veiculo, e.data_original, e.fonte_codigo, true, null,
             ep.origem, ep.confianca, 'descartada', ep.motivo, coalesce(ep.revisado_por, ep.sugerido_por), coalesce(ep.revisado_em, ep.sugerido_em),
             coalesce(ep.revisado_por like 'usuario:%' and ep.revisado_por <> 'usuario:claude-code', false), e.filtro->>'justificativa', e.filtro_final->>'justificativa',
             coalesce(ep.descarte, 'rejeitada'), p.id, p.titulo, p.uf, p.municipio, p.grupo_id
        from capex_radar.evidencia_projeto ep
        join capex_radar.evidencias e on e.id = ep.evidencia_id and e.fonte_codigo !~ '^(SEC-|CAPTURA-)'
        join capex_radar.projetos p on p.id = ep.projeto_id and p.status <> 'descartado'
       where ep.situacao = 'rejeitado'
    ), filtrada as (
      select * from base
       where ($1 = '' or grupo_id::text = $1
              or grupo_id in (select id from capex_radar.grupos where grupo_economico_id::text = $1))
         and ($2 = '' or noticia = ($2 = 'noticia'))
         and ($3 = '' or fonte_codigo = $3)
         and ($4 = '' or lower(concat_ws(' ', titulo, registro::text, projeto, veiculo, municipio, motivo)) like '%' || lower($4) || '%')
    )`;
  const termo = String(q || "").toLowerCase();
  const params = [grupo, tipo, fonte, termo];
  const [contagem, linhas, fontes] = await Promise.all([
    pool.query(`${base} select classe, count(*)::int as n, count(distinct projeto_id)::int as projetos from filtrada group by classe`, params),
    pool.query(`${base}
      select * from (
        select *, row_number() over (partition by classe order by data desc nulls last, projeto, id) as rn from filtrada
      ) x
      where ($5 = '' and rn <= $6) or (classe = $5 and rn > $7 and rn <= $7 + $8)
      order by classe, rn`, [...params, classe, porClasse, (Math.max(1, pagina) - 1) * porPagina, porPagina]),
    pool.query(`select codigo, nome from capex_radar.fontes`),
  ]);
  const ids = [...new Set(linhas.rows.map((r) => r.projeto_id))];
  const { rows: projetos } = ids.length
    ? await pool.query("select id, linha_tempo->'marcos' as marcos from capex_radar.projetos where id = any($1::uuid[])", [ids])
    : { rows: [] };
  const { rows: grupos } = await pool.query(
    `select distinct coalesce(ge.id, g.id) as id, coalesce(ge.nome, g.nome) as nome
       from capex_radar.grupos g
       join capex_radar.projetos p on p.grupo_id = g.id and p.status <> 'descartado'
       left join capex_radar.grupos_economicos ge on ge.id = g.grupo_economico_id
      order by 2`,
  );
  const { rows: codigos } = await pool.query(
    `select distinct e.fonte_codigo from capex_radar.evidencia_projeto ep join capex_radar.evidencias e on e.id = ep.evidencia_id
     union select distinct fonte_codigo from capex_radar.registros_analisados where classe is not null`,
  );
  return {
    contagem: Object.fromEntries(contagem.rows.map((r) => [r.classe, r])),
    itens: linhas.rows,
    marcos: Object.fromEntries(projetos.map((p) => [p.id, Array.isArray(p.marcos) ? p.marcos : []])),
    grupos,
    fontes: codigos.map((c) => [c.fonte_codigo, fontes.rows.find((f) => f.codigo === c.fonte_codigo)?.nome || c.fonte_codigo]),
  };
}

async function eficienciaFontes() {
  const [funil, veiculos, secundarias, nomes] = await Promise.all([
    pool.query(`
      select count(*)::int as captadas,
             count(*) filter (where e.extracao->>'capex' = 'true')::int as filtro1,
             count(*) filter (where e.filtro->>'decisao' = 'manter')::int as filtro2,
             count(*) filter (where (e.enriquecimento->>'encontrou')::boolean)::int as enriquecidas,
             count(*) filter (where e.filtro_final->>'decisao' = 'manter')::int as filtro3,
             count(*) filter (where exists (select 1 from capex_radar.evidencia_projeto ep join capex_radar.projetos p on p.id = ep.projeto_id
                                             where ep.evidencia_id = e.id and ep.situacao = 'aceito' and p.status <> 'descartado'))::int as em_projeto
        from capex_radar.evidencias e where e.fonte_codigo = 'gnews_rss'`),
    pool.query(`
      select coalesce(e.veiculo, '—') as veiculo, count(*)::int as captadas,
             count(*) filter (where e.extracao->>'capex' = 'true')::int as filtro1,
             count(*) filter (where exists (select 1 from capex_radar.evidencia_projeto ep join capex_radar.projetos p on p.id = ep.projeto_id
                                             where ep.evidencia_id = e.id and ep.situacao = 'aceito' and p.status <> 'descartado'))::int as em_projeto
        from capex_radar.evidencias e where e.fonte_codigo = 'gnews_rss'
       group by 1 order by em_projeto desc, captadas desc limit 25`),
    pool.query(`
      select r.fonte_codigo,
             count(*)::int as total,
             count(*) filter (where r.classe = 'certeira')::int as certeira,
             count(*) filter (where r.classe = 'provavel')::int as provavel,
             count(*) filter (where r.classe = 'incerta')::int as incerta,
             count(*) filter (where r.classe = 'improvavel')::int as improvavel,
             count(*) filter (where r.classe = 'muito_improvavel')::int as muito_improvavel,
             count(*) filter (where r.classe is null)::int as nao_avaliada,
             count(*) filter (where r.revisado_por is not null)::int as revisados,
             count(distinct r.projeto_id) as projetos,
             count(distinct r.projeto_id) filter (where r.classe in ('certeira', 'provavel'))::int as projetos_ligados,
             max(r.em) as ultima
        from capex_radar.registros_analisados r
        join capex_radar.projetos p on p.id = r.projeto_id and p.status <> 'descartado'
       group by 1 order by total desc`),
    pool.query("select codigo, nome from capex_radar.fontes"),
  ]);
  const nome = new Map(nomes.rows.map((r) => [r.codigo, r.nome]));
  return {
    funil: funil.rows[0],
    veiculos: veiculos.rows,
    secundarias: secundarias.rows.map((r) => ({ ...r, nome: nome.get(r.fonte_codigo) || null })),
  };
}

// Projetos da carteira. Os descartados ficam fora, a não ser que sejam pedidos.
async function carteira({ incluirDescartados = false } = {}) {
  const { rows } = await pool.query(
    `select v.*, p.avaliacao, p.secundarias, p.linha_tempo, p.projeto_pai_id, p.relacao, p.perfil_etapa, p.origem,
            pai.titulo as pai_titulo,
            coalesce(ge.id, v.grupo_id) as grupo_economico_id, coalesce(ge.nome, v.grupo) as grupo_economico,
            exists (select 1 from capex_radar.evidencia_projeto ep join capex_radar.evidencias e on e.id = ep.evidencia_id
                     where ep.projeto_id = p.id and ep.situacao = 'aceito' and e.fonte_codigo like '%CNO%') as tem_cno
       from capex_radar.vw_carteira v
       join capex_radar.projetos p on p.id = v.id
       join capex_radar.grupos g on g.id = p.grupo_id
       left join capex_radar.grupos_economicos ge on ge.id = g.grupo_economico_id
       left join capex_radar.projetos pai on pai.id = p.projeto_pai_id
      where $1 or v.status <> 'descartado'
      order by coalesce(v.ultima_evidencia_em, v.criado_em) desc`,
    [incluirDescartados],
  );
  return rows;
}

async function obterProjeto(id) {
  const { rows } = await pool.query("select * from capex_radar.vw_carteira where id = $1", [id]);
  if (!rows[0]) return null;
  const [timeline, projeto] = await Promise.all([
    pool.query(
      `select evidencia_id, titulo, url, veiculo, data_original, fonte_nome, primaria
         from capex_radar.vw_projeto_timeline where projeto_id = $1
        order by data_original nulls last`,
      [id],
    ),
    pool.query(
      `select objeto, fonte_valor, avaliacao, secundarias, linha_tempo, perfil, perfil_etapa, perfil_em,
              projeto_pai_id, relacao, municipio_pendencia, data_anuncio_origem, data_anuncio_ref, origem
         from capex_radar.projetos where id = $1`,
      [id],
    ),
  ]);
  const [familia, registros, retiradas] = await Promise.all([
    pool.query(
      `select id, titulo, relacao, status, uf, municipio, projeto_pai_id
         from capex_radar.projetos
        where (id = $2 or projeto_pai_id = $1) and id <> $1
        order by titulo`,
      [id, projeto.rows[0]?.projeto_pai_id || id],
    ),
    pool.query(
      `select id, fonte_codigo, chave, data_registro, correlacao, motivo, evidencia_id, analisado_por, registro,
              classe, probabilidade, revisado_por, revisado_em
         from capex_radar.registros_analisados where projeto_id = $1
        order by probabilidade desc nulls last, fonte_codigo, data_registro desc nulls last`,
      [id],
    ),
    pool.query(
      `select e.id, e.titulo, e.data_original, ep.descarte, ep.motivo
         from capex_radar.evidencia_projeto ep join capex_radar.evidencias e on e.id = ep.evidencia_id
        where ep.projeto_id = $1 and ep.situacao = 'rejeitado' and ep.descarte is not null
        order by e.data_original`,
      [id],
    ),
  ]);
  const p = { ...rows[0], ...projeto.rows[0] };
  const pai = familia.rows.find((x) => String(x.id) === String(p.projeto_pai_id)) || null;
  const filhos = familia.rows.filter((x) => String(x.projeto_pai_id) === String(id));
  // Obras do projeto (CNO com classe provável ou certeira), cada uma com o próprio status.
  const obras = await pool.query(
    "select * from capex_radar.vw_obras_projeto where projeto_id = $1 order by inicio desc nulls last",
    [id],
  ).catch(() => ({ rows: [] }));
  return { projeto: p, timeline: timeline.rows, pai, filhos, registros: registros.rows, retiradas: retiradas.rows, obras: obras.rows };
}

/**
 * Exclui o projeto, os vínculos e as notícias que só pertenciam a ele.
 * Notícia ligada também a outro projeto fica, sem o vínculo com este.
 */
async function excluirProjeto(id) {
  return emTransacao(async (client) => {
    const { rows: [projeto] } = await client.query(
      "select id, titulo from capex_radar.projetos where id = $1 for update",
      [id],
    );
    if (!projeto) return null;
    const { rows: exclusivas } = await client.query(
      `select ep.evidencia_id from capex_radar.evidencia_projeto ep
        where ep.projeto_id = $1
          and not exists (select 1 from capex_radar.evidencia_projeto o
                           where o.evidencia_id = ep.evidencia_id and o.projeto_id <> $1)`,
      [id],
    );
    await client.query("delete from capex_radar.projetos where id = $1", [id]);
    const ids = exclusivas.map((row) => row.evidencia_id);
    const removidas = ids.length
      ? (await client.query("delete from capex_radar.evidencias where id = any($1::uuid[])", [ids])).rowCount
      : 0;
    return { ...projeto, evidencias: removidas };
  });
}

// Campos do projeto que uma pessoa pode corrigir à mão (painel ou MCP).
const CAMPOS_EDITAVEIS = [
  "titulo", "objeto", "uf", "municipio", "valor_estimado_brl", "fonte_valor",
  "flag_validacao", "estagio", "tendencia", "data_anuncio", "data_inicio", "data_fim",
];

/** Corrige campos do projeto. Só os de CAMPOS_EDITAVEIS; o log_acao guarda o antes e o depois. */
async function atualizarProjeto(id, campos, { ator = ATOR } = {}) {
  const nomes = Object.keys(campos).filter((c) => CAMPOS_EDITAVEIS.includes(c) && campos[c] !== undefined);
  if (!nomes.length) throw new Error("Nenhum campo editável informado.");
  return emTransacao(async (client) => {
    const sets = nomes.map((c, i) => `${c} = $${i + 2}`).join(", ");
    const { rows: [projeto] } = await client.query(
      `update capex_radar.projetos set ${sets}, atualizado_em = now()
        where id = $1 returning id, titulo, ${nomes.join(", ")}`,
      [id, ...nomes.map((c) => campos[c])],
    );
    if (!projeto) throw new Error("Projeto não encontrado.");
    // Data de lançamento informada à mão fica como manual; apagada, volta a
    // ser a da primeira evidência forte (capex-perfil.recalcularLancamento).
    if (nomes.includes("data_anuncio")) {
      const manual = campos.data_anuncio ? "manual" : null;
      await client.query(
        "update capex_radar.projetos set data_anuncio_origem = $2, data_anuncio_ref = null where id = $1",
        [id, manual],
      );
      if (!manual) {
        const r = await require("./capex-perfil").recalcularLancamento(client, id);
        if (r) projeto.data_anuncio = r.depois;
      }
    }
    // Município ou UF alterados: valida pela API de cidades (src/municipios.js).
    if (nomes.includes("municipio") || nomes.includes("uf")) {
      projeto.validacao_municipio = await require("./capex-perfil").validarLocalDoProjeto(client, id).catch(() => null);
    }
    return projeto;
  }, ator);
}

/**
 * Muda a situação do projeto na carteira: confirmar (em_revisao -> ativo),
 * devolver para revisão ou descartar. Confirmar também marca como correta a
 * decisão do agente que criou o projeto, como na aba Agente.
 */
async function alterarStatusProjeto(id, status, { ator = ATOR, motivo = null } = {}) {
  if (!["ativo", "em_revisao", "descartado"].includes(status)) throw new Error(`Status inválido: ${status}`);
  return emTransacao(async (client) => {
    const { rows: [antes] } = await client.query(
      "select id, titulo, status from capex_radar.projetos where id = $1 for update",
      [id],
    );
    if (!antes) throw new Error("Projeto não encontrado.");
    if (antes.status === status) return { ...antes, alterado: false };
    await client.query(
      `update capex_radar.projetos
          set status = $2, atualizado_em = now(),
              avaliacao = case when $2 = 'descartado'
                then coalesce(avaliacao, '{}'::jsonb) || jsonb_build_object(
                       'status_anterior', $3::text, 'motivo', $4::text, 'por', $5::text, 'em', now())
                else avaliacao end
        where id = $1`,
      [id, status, antes.status, motivo, ator],
    );
    if (antes.status === "em_revisao" && status === "ativo") {
      await client.query(
        `update capex_radar.agente_decisao
            set avaliacao = 'correta', avaliado_por = $2, avaliado_em = now(),
                decisao_correta = case when decisao = 'revisar' then null else decisao end,
                motivo_correto = motivo
          where projeto_id = $1 and acao = 'projeto_criado' and avaliacao is null`,
        [id, ator],
      ).catch((error) => { if (!["42P01", "42703"].includes(error.code)) throw error; });
    }
    return { id, titulo: antes.titulo, status_anterior: antes.status, status, alterado: true };
  }, ator);
}

module.exports = {
  obrasDosProjetos,
  eficienciaFontes,
  evidenciasPorClasse,
  retirarDoProjeto,
  ATOR,
  CAMPOS_EDITAVEIS,
  atualizarProjeto,
  alterarStatusProjeto,
  SITUACOES,
  FILTRO_SITUACAO,
  emTransacao,
  resumoGrupos,
  listarNoticias,
  noticiaDoCard,
  aprovarNoticia,
  leituraDaNoticia,
  restaurarNoticia,
  historicoBuscas,
  noticiasDaJanela,
  obterNoticia,
  criarProjetoDaNoticia,
  vincularNoticia,
  rejeitarSugestao,
  descartarNoticia,
  carteira,
  obterProjeto,
  excluirProjeto,
};
