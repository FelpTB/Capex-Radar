-- Empresas controladas que constroem pelo grupo (estudo das obras sem CNO,
-- 09/12/2026): a obra estava matriculada numa subsidiária, coligada ou joint
-- venture que não estava no cadastro do grupo, e a busca no CNO não a via.
-- Só entram empresas do mesmo controlador. Construtoras, incorporadoras,
-- donos de galpão e SPEs de terceiros prestam serviço ao grupo e NÃO entram:
-- a obra delas é ligada ao projeto como evidência (origem vinculo/sob
-- encomenda), mas elas não passam a ser do grupo.

insert into capex_radar.matrizes (cnpj, grupo_id, papel, razao_social, notas)
select v.cnpj, g.id, 'operacional', v.razao, v.nota
  from (values
    ('21900899000179', 'CERVEJARIA HNK BR LTDA', 'Heineken', 'Subsidiária da Heineken; dona da obra da fábrica de Passos (CNO 900151711873).'),
    ('08322396000103', 'CERRADINHO BIOENERGIA S.A.', 'Neomille', 'Empresa do mesmo controlador (Grupo Cerradinho); dona da obra da fábrica de açúcar de Chapadão do Céu.'),
    ('43514079000181', 'CLI SUL S/A', 'Corredor Logística e Infraestrutura', 'Subsidiária da CLI que opera os terminais T16/T19 em Santos.'),
    ('14688220001721', 'ULTRACARGO LOGISTICA S.A.', 'Ultrapar Logistica', 'Subsidiária da Ultrapar dona dos terminais de granéis líquidos (antiga Tequimar).'),
    ('34130063000184', 'ULTRACARGO SOLUCOES LOGISTICAS S.A.', 'Ultrapar Logistica', 'Subsidiária da Ultrapar (Ultracargo).'),
    ('02281836000137', 'TRANSNORDESTINA LOGISTICA S.A', 'Companhia Siderurgica Nacional', 'Concessionária controlada pela CSN (ferrovia Transnordestina e ramal do Pecém).')
  ) as v(cnpj, razao, grupo, nota)
  join capex_radar.grupos g on g.nome = v.grupo
on conflict do nothing;

-- Gelprime já é um grupo (pré-cadastro do CNO): joint venture da MBRF, entra no
-- grupo econômico da MBRF.
insert into capex_radar.grupos_economicos (nome)
select 'MBRF' where exists (select 1 from capex_radar.grupos where nome in ('MBRF (Marfrig + BRF)', 'Gelprime Industria e Comercio de Produtos Alimenticios'))
on conflict (nome) do nothing;

update capex_radar.grupos g
   set grupo_economico_id = ge.id, atualizado_em = now()
  from capex_radar.grupos_economicos ge
 where ge.nome = 'MBRF'
   and g.nome in ('MBRF (Marfrig + BRF)', 'Gelprime Industria e Comercio de Produtos Alimenticios')
   and g.grupo_economico_id is null;
