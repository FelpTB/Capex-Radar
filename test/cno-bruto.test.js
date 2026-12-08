const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { completarLinhas } = require("../src/enrichment/cno");

const CABECALHO = '"CNO","Código do Pais","Nome do pais","Data de início","Data de inicio da responsabilidade","Data de registro","CNO vinculado","CEP","NI do responsável","Qualificação do responsavel","Nome","Código do municipio","Nome do município","Tipo de logradouro","Logradouro","Número do logradouro","Bairro","Estado","Caixa Postal","Complemento","Unidade de medida","Área total","Situação","Data da situação","Nome empresarial","Código de localização"';
const linha = (cno, vinculado, nome) => `${cno},105,BRASIL,2023-07-11,2023-07-12,2023-07-20,${vinculado},35860000,12345678000190,0057,"${nome}",4321,CONCEICAO DO MATO DENTRO,RODOVIA,MG 010,SN,ZONA RURAL,MG,,KM 1,M2,28395.00,02,2023-07-11,"EMPRESA X",1`;

test("completa a linha do CNO com endereço, datas, áreas, CNAEs, vínculos e obras ligadas", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cno-bruto-"));
  fs.writeFileSync(path.join(dir, "cno.csv"), [CABECALHO,
    linha("900157573978", "900100000001", "PLANTA DE FILTRAGEM"),
    linha("900100000001", "", "OBRA MAE"),
    linha("900200000002", "900157573978", "OBRA FILHA")].join("\n"), "latin1");
  fs.writeFileSync(path.join(dir, "cno_areas.csv"), '"CNO","Categoria","Destinação","Tipo de obra","Tipo de Área","Tipo de Área Complementar","Metragem"\n900157573978,Obra Nova,Galpão industrial,Mista,Principal,,28395.00', "latin1");
  fs.writeFileSync(path.join(dir, "cno_cnaes.csv"), '"CNO","CNAE","Data de registro"\n900157573978,4120400,2023-07-20', "latin1");
  fs.writeFileSync(path.join(dir, "cno_vinculos.csv"), '"CNO","Data de início","Data de fim","Data de registro","Qualificação do contribuinte","NI do responsável"\n900157573978,2023-07-11,,2023-07-20,0053,99999999000199', "latin1");
  const [row] = await completarLinhas([{ cno: "900157573978", nome: "PLANTA DE FILTRAGEM" }], dir);
  assert.equal(row.data_registro, "2023-07-20");
  assert.equal(row.inicio_responsabilidade, "2023-07-12");
  assert.equal(row.endereco.cep, "35860000");
  assert.equal(row.endereco.logradouro, "MG 010");
  assert.equal(row.cno_vinculado, "900100000001");
  assert.equal(row.areas[0].metragem, "28395.00");
  assert.equal(row.cnaes[0].cnae, "4120400");
  assert.equal(row.vinculos[0].papel, "pessoa jurídica construtora");
  const rel = Object.fromEntries(row.obras_vinculadas.map((o) => [o.relacao, o.nome]));
  assert.deepEqual(rel, { mae: "OBRA MAE", filha: "OBRA FILHA" });
});
