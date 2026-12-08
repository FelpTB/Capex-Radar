-- Grupo econômico (Pontos de Melhora 08/12/2026, item 3): a mesma empresa
-- aparecia em vários grupos (CSN, CSN Mineração, CSN Cimentos; as usinas da
-- Atvos; as fábricas da WEG). O grupo econômico fica acima dos grupos: os
-- filtros do painel mostram só ele, e o card continua mostrando a empresa.
-- Grupo sem grupo econômico é o próprio grupo econômico.

create table if not exists capex_radar.grupos_economicos (
  id        uuid primary key default gen_random_uuid(),
  nome      text not null unique,
  criado_em timestamptz not null default now()
);

alter table capex_radar.grupos
  add column if not exists grupo_economico_id uuid references capex_radar.grupos_economicos(id) on delete set null;

create index if not exists grupos_grupo_economico_idx on capex_radar.grupos (grupo_economico_id);

-- Mapeamento inicial (grupos com o mesmo controlador). Nome que não existe é
-- ignorado; grupo já ligado a um grupo econômico não é mexido.
create temporary table if not exists mapa_grupo_economico (grupo_economico text, grupo text);
truncate mapa_grupo_economico;
insert into mapa_grupo_economico (grupo_economico, grupo) values
  ('CSN', 'Companhia Siderurgica Nacional'),
  ('CSN', 'Csn Cimentos Brasil'),
  ('CSN', 'Csn Mineracao'),
  ('Atvos', 'Atvos Bioenergia Brenco'),
  ('Atvos', 'Atvos Bioenergia Alcidia'),
  ('Atvos', 'Agro Energia Santa Luzia'),
  ('Atvos', 'Eldorado'),
  ('Usiminas', 'Usinas Siderurgicas de Minas Gerais S/A. Usiminas'),
  ('Usiminas', 'Mineracao Usiminas'),
  ('ArcelorMittal', 'Arcelormittal Brasil'),
  ('ArcelorMittal', 'Arcelormittal Pecem'),
  ('ArcelorMittal', 'Arcelormittal Gonvarri Brasil Produtos Siderurgicos'),
  ('WEG', 'Weg Turbinas'),
  ('WEG', 'Weg Linhares Equipamentos Eletricos'),
  ('WEG', 'Weg Drives & Controls'),
  ('Toyota', 'Toyota do Brasil'),
  ('Toyota', 'Toyota Boshoku do Brasil'),
  ('Arauco', 'Arauco do Brasil'),
  ('Arauco', 'Arauco Celulose do Brasil'),
  ('Bracell', 'Bracell'),
  ('Bracell', 'Bracell Papeis Nordeste'),
  ('Cargill', 'Cargill Agricola'),
  ('Cargill', 'Cargill Novos Horizontes'),
  ('COFCO', 'Cofco International Brasil'),
  ('COFCO', 'Tec - Terminal Export Cofco'),
  ('Acelen', 'Acelen'),
  ('Acelen', 'Acelen Industrial'),
  ('Anglo American', 'Anglo American Minerio de Ferro Brasil'),
  ('Anglo American', 'Anglo American Niquel Brasil'),
  ('BYD', 'Byd Auto do Brasil'),
  ('BYD', 'Byd do Brasil'),
  ('Fertipar', 'Fertipar'),
  ('Fertipar', 'Fertipar Fertilizantes do Para'),
  ('Vidroporto', 'Vidroporto'),
  ('Vidroporto', 'Vidroporto (16433626)'),
  ('Vallourec', 'Vallourec Solucoes Tubulares do Brasil'),
  ('Vallourec', 'Vallourec do Brasil'),
  ('Stellantis', 'Peugeot-Citroen do Brasil Automoveis'),
  ('Stellantis', 'Stellantis Automoveis Brasil'),
  ('Rede D''Or', 'Sao Luiz'),
  ('Votorantim', 'Votoran'),
  ('Votorantim', 'Companhia Brasileira de Aluminio'),
  ('Hydro', 'Alunorte'),
  ('Hydro', 'Mineracao Paragominas'),
  ('Hydro', 'Companhia de Alumina do Para');

insert into capex_radar.grupos_economicos (nome)
select distinct m.grupo_economico from mapa_grupo_economico m
 where exists (select 1 from capex_radar.grupos g where g.nome = m.grupo)
on conflict (nome) do nothing;

update capex_radar.grupos g
   set grupo_economico_id = ge.id, atualizado_em = now()
  from mapa_grupo_economico m
  join capex_radar.grupos_economicos ge on ge.nome = m.grupo_economico
 where g.nome = m.grupo and g.grupo_economico_id is null;

drop table mapa_grupo_economico;
