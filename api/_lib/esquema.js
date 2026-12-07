// Cria as tabelas na primeira chamada e coloca os dados iniciais da Casa.
// Pode rodar várias vezes sem estragar nada (IF NOT EXISTS e ON CONFLICT).
import { q, tx } from './db.js';

const TABELAS = [
  `CREATE TABLE IF NOT EXISTS usuarios (
    id TEXT PRIMARY KEY,
    nome TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    telefone TEXT NOT NULL DEFAULT '',
    especialidade TEXT NOT NULL DEFAULT '',
    senha_hash TEXT NOT NULL,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS config (
    chave TEXT PRIMARY KEY,
    valor JSONB NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS salas (
    id TEXT PRIMARY KEY,
    nome TEXT NOT NULL,
    tipo TEXT NOT NULL DEFAULT '',
    descricao TEXT NOT NULL DEFAULT '',
    foto_url TEXT NOT NULL DEFAULT '',
    valor_hora NUMERIC(10,2),
    disponivel BOOLEAN NOT NULL DEFAULT true,
    ordem INT NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS fixos (
    id TEXT PRIMARY KEY,
    sala TEXT NOT NULL REFERENCES salas(id) ON DELETE CASCADE,
    repete TEXT NOT NULL CHECK (repete IN ('semanal', 'aCadaDias', 'unico')),
    dia_semana SMALLINT,
    a_cada_dias SMALLINT,
    de SMALLINT NOT NULL,
    ate SMALLINT NOT NULL,
    desde DATE,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS reservas (
    id TEXT PRIMARY KEY,
    sala TEXT NOT NULL REFERENCES salas(id) ON DELETE CASCADE,
    usuario_id TEXT REFERENCES usuarios(id) ON DELETE SET NULL,
    data DATE NOT NULL,
    horas SMALLINT[] NOT NULL,
    nome TEXT NOT NULL,
    especialidade TEXT NOT NULL DEFAULT '',
    telefone TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('pre', 'confirmada', 'expirada')),
    origem TEXT NOT NULL DEFAULT 'site',
    expira_em TIMESTAMPTZ,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    confirmada_em TIMESTAMPTZ
  )`,
  'CREATE INDEX IF NOT EXISTS reservas_data ON reservas (data)',
  'CREATE INDEX IF NOT EXISTS reservas_usuario ON reservas (usuario_id)',
  // Uma linha por hora ocupada. A chave sala + dia + hora é o que impede duas reservas no mesmo horário.
  `CREATE TABLE IF NOT EXISTS reserva_horas (
    sala TEXT NOT NULL,
    data DATE NOT NULL,
    hora SMALLINT NOT NULL,
    reserva_id TEXT NOT NULL REFERENCES reservas(id) ON DELETE CASCADE,
    PRIMARY KEY (sala, data, hora)
  )`,
  'CREATE INDEX IF NOT EXISTS reserva_horas_reserva ON reserva_horas (reserva_id)',
  'ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS sessao_versao INT NOT NULL DEFAULT 0',
  `CREATE TABLE IF NOT EXISTS codigos (
    email TEXT NOT NULL,
    finalidade TEXT NOT NULL CHECK (finalidade IN ('cadastro', 'senha')),
    codigo_hash TEXT NOT NULL,
    tentativas INT NOT NULL DEFAULT 0,
    expira_em TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (email, finalidade)
  )`,
  `CREATE TABLE IF NOT EXISTS limites (
    chave TEXT PRIMARY KEY,
    contagem INT NOT NULL DEFAULT 0,
    janela_ate TIMESTAMPTZ NOT NULL
  )`,
  // Preços por quantidade de horas, parceiros e atendimentos (repasse de porcentagem)
  "ALTER TABLE salas ADD COLUMN IF NOT EXISTS precos JSONB NOT NULL DEFAULT '[]'::jsonb",
  // Passa o antigo "valor por hora" para a tabela uma única vez (depois o campo antigo fica vazio)
  "UPDATE salas SET precos = jsonb_build_array(jsonb_build_object('horas', 1, 'valor', valor_hora)), valor_hora = NULL WHERE valor_hora IS NOT NULL AND precos = '[]'::jsonb",
  "UPDATE salas SET valor_hora = NULL WHERE valor_hora IS NOT NULL",
  'ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS email_verificado BOOLEAN NOT NULL DEFAULT false',
  `CREATE TABLE IF NOT EXISTS parceiros (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    nome TEXT NOT NULL,
    desconto_aluguel NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (desconto_aluguel BETWEEN 0 AND 100),
    pct_atendimento NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (pct_atendimento BETWEEN 0 AND 100),
    ativo BOOLEAN NOT NULL DEFAULT true,
    usuario_confirmado TEXT, -- conta que a equipe conferiu com a pessoa (quando o e-mail não foi verificado por código)
    observacao TEXT NOT NULL DEFAULT '',
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS atendimentos (
    id TEXT PRIMARY KEY,
    parceiro_id TEXT NOT NULL REFERENCES parceiros(id) ON DELETE RESTRICT,
    reserva_id TEXT REFERENCES reservas(id) ON DELETE SET NULL,
    data DATE NOT NULL,
    quantidade INT NOT NULL CHECK (quantidade BETWEEN 1 AND 500),
    valor_total NUMERIC(10,2) NOT NULL CHECK (valor_total >= 0),
    pct NUMERIC(5,2) NOT NULL CHECK (pct BETWEEN 0 AND 100),
    repasse NUMERIC(10,2) NOT NULL CHECK (repasse >= 0),
    status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'recebido')),
    recebido_em TIMESTAMPTZ,
    observacao TEXT NOT NULL DEFAULT '',
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  'CREATE INDEX IF NOT EXISTS atendimentos_parceiro ON atendimentos (parceiro_id, data)',
  `ALTER TABLE reservas ADD COLUMN IF NOT EXISTS valor NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS valor_cheio NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS desconto_pct NUMERIC(5,2),
    ADD COLUMN IF NOT EXISTS parceiro_id TEXT REFERENCES parceiros(id) ON DELETE SET NULL`,
  `CREATE TABLE IF NOT EXISTS profissionais (
    id TEXT PRIMARY KEY,
    nome TEXT NOT NULL,
    especialidade TEXT NOT NULL DEFAULT '',
    registro TEXT NOT NULL DEFAULT '',
    whatsapp TEXT NOT NULL DEFAULT '',
    foto_url TEXT NOT NULL DEFAULT '',
    credito_foto TEXT NOT NULL DEFAULT '',
    ativo BOOLEAN NOT NULL DEFAULT true,
    ordem INT NOT NULL DEFAULT 0,
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  // Código de 6 números por e-mail também para a segunda etapa da equipe ('entrar'); quem valida a finalidade é o servidor
  'ALTER TABLE codigos DROP CONSTRAINT IF EXISTS codigos_finalidade_check',
  // Registro de entradas na conta da equipe (90 dias), para ver se alguém estranho tentou entrar
  `CREATE TABLE IF NOT EXISTS acessos (
    id BIGSERIAL PRIMARY KEY,
    usuario_id TEXT NOT NULL,
    quando TIMESTAMPTZ NOT NULL DEFAULT now(),
    ip TEXT NOT NULL DEFAULT '',
    local TEXT NOT NULL DEFAULT '',
    aparelho TEXT NOT NULL DEFAULT '',
    resultado TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS acessos_usuario ON acessos (usuario_id, quando DESC)',
  // Horários bloqueados pela equipe (feriado, manutenção, uso da Casa). Sala vazia = todas as salas.
  // de = 0 e ate = 24 é o dia inteiro, mesmo se o horário de funcionamento mudar depois.
  `CREATE TABLE IF NOT EXISTS bloqueios (
    id TEXT PRIMARY KEY,
    sala TEXT REFERENCES salas(id) ON DELETE CASCADE,
    de_data DATE NOT NULL,
    ate_data DATE NOT NULL,
    de SMALLINT NOT NULL,
    ate SMALLINT NOT NULL,
    motivo TEXT NOT NULL DEFAULT '',
    criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (ate_data >= de_data AND ate > de)
  )`,
  'CREATE INDEX IF NOT EXISTS bloqueios_datas ON bloqueios (ate_data)',
  // Fundadoras aparecem numa área própria do site, separadas da equipe
  `ALTER TABLE profissionais ADD COLUMN IF NOT EXISTS fundadora BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS bio TEXT NOT NULL DEFAULT ''`,
  `CREATE TABLE IF NOT EXISTS tentativas (
    email TEXT PRIMARY KEY,
    falhas INT NOT NULL DEFAULT 0,
    bloqueado_ate TIMESTAMPTZ
  )`,
];

export const GERAL_PADRAO = {
  abre: 7,
  fecha: 20,
  diasAFrente: 100,
  diasAbertos: [0, 1, 2, 3, 4, 5, 6],
  whatsappAgatha: '5519992487347',
};

const SALAS = [
  ['sala-02', 'Sala 02', 'Reunião', true, 1],
  ['sala-04', 'Sala 04', 'Estética Corporal', true, 2],
  ['sala-06', 'Sala 06', 'Psicologia', true, 3],
  ['sala-08', 'Sala 08', 'Esmeralda', true, 4],
  ['safira', 'Safira', '', false, 5],
];

const FIXOS = [
  ['esmeralda-terca', 'sala-08', 'semanal', 2, null, 14, 19, '2026-11-10'],
  ['esmeralda-15-dias', 'sala-08', 'aCadaDias', null, 15, 7, 20, '2026-11-13'],
  ['estetica-quarta', 'sala-04', 'semanal', 3, null, 14, 19, '2026-12-01'],
  ['psicologia-quinta', 'sala-06', 'semanal', 4, null, 14, 19, '2027-02-01'],
];

// Profissionais que já estavam na página antes do cadastro pelo painel
const PROFISSIONAIS = [
  ['prof-vanessa', 'Vanessa Marques', 'Psicóloga Clínica', '/assets/img/profissional-3.webp', '', 1],
  ['prof-emily', 'Emily Almeida', 'Fisioterapeuta', '/assets/img/profissional-4.webp', '', 2],
  ['prof-adriele', 'Adriele Gomes', 'Esteticista', '/assets/img/profissional-2.webp', 'Foto: Daiane Anjos Fotografia', 3],
  ['prof-elisangela', 'Elisangela Almeida', 'Biomédica esteta, especialista em harmonização facial', '/assets/img/profissional-1.webp', '', 4],
];

let pronto = null;

export function garantirEsquema() {
  if (!pronto) {
    pronto = criar().catch((e) => { pronto = null; throw e; });
  }
  return pronto;
}

async function criar() {
  await tx(TABELAS.map((t) => [t]));
  // Uma vez só (também em bancos que já existiam): coloca os profissionais que estavam na página.
  // Se a equipe apagar todos depois, eles não voltam.
  const semente = await q("INSERT INTO config (chave, valor) VALUES ('semente_profissionais', 'true'::jsonb) ON CONFLICT (chave) DO NOTHING RETURNING chave");
  if (semente.length) {
    await tx(PROFISSIONAIS.map((p) => [
      'INSERT INTO profissionais (id, nome, especialidade, foto_url, credito_foto, ordem) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING', p,
    ]));
  }
  // Uma vez só: Luiza e Agatha, já cadastradas como profissionais, passam para a área das fundadoras
  const fund = await q("INSERT INTO config (chave, valor) VALUES ('semente_fundadoras', 'true'::jsonb) ON CONFLICT (chave) DO NOTHING RETURNING chave");
  if (fund.length) {
    await q(`UPDATE profissionais SET fundadora = true
              WHERE nome ILIKE 'luiza%' OR nome ILIKE 'luísa%' OR nome ILIKE 'luisa%' OR nome ILIKE 'agatha%' OR nome ILIKE 'ágatha%'`);
  }
  const ja = await q("SELECT 1 FROM config WHERE chave = 'geral'");
  if (ja.length) return;
  await tx([
    ...SALAS.map((s) => [
      'INSERT INTO salas (id, nome, tipo, disponivel, ordem) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING', s,
    ]),
    ...FIXOS.map((f) => [
      `INSERT INTO fixos (id, sala, repete, dia_semana, a_cada_dias, de, ate, desde)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`, f,
    ]),
    ["INSERT INTO config (chave, valor) VALUES ('geral', $1) ON CONFLICT (chave) DO NOTHING", [JSON.stringify(GERAL_PADRAO)]],
  ]);
}
