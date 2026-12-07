// Testes dos horários bloqueados pela equipe e da área das fundadoras. `npm test`
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { preparar } from './preparar.mjs';
import handler from '../api/index.js';
import { agoraLocal, somarDias } from '../api/_lib/agenda.js';

let servidor, base;
before(async () => {
  await preparar();
  servidor = http.createServer(handler).listen(0);
  base = `http://127.0.0.1:${servidor.address().port}`;
});
after(() => servidor.close());

let ipSeq = 1;
function cliente(ip = `100.66.0.${ipSeq++}`) {
  let cookie = '';
  return async (metodo, caminho, corpo) => {
    const r = await fetch(base + caminho, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', 'x-real-ip': ip, ...(cookie ? { Cookie: cookie } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    return { status: r.status, dados: await r.json() };
  };
}
const equipe = cliente(), ana = cliente(), bia = cliente(), cris = cliente(), visitante = cliente();
const hoje = agoraLocal().data;
const dia = somarDias(hoje, 5), outroDia = somarDias(hoje, 6);

test('preparação: equipe e cliente', async () => {
  assert.equal((await equipe('POST', '/api/auth/cadastro', { nome: 'Luiza e Agatha', email: 'equipe@casalumiere.com.br', telefone: '19992487347', senha: 'Casa-Forte-2026', codigoEquipe: 'lumiere' })).status, 201);
  assert.equal((await ana('POST', '/api/auth/cadastro', { nome: 'Ana Souza', email: 'ana@exemplo.com', telefone: '19990000001', senha: 'Senha-Comum-1' })).status, 201);
  assert.equal((await bia('POST', '/api/auth/cadastro', { nome: 'Bia Lima', email: 'bia@exemplo.com', telefone: '19990000002', senha: 'Senha-Comum-2' })).status, 201);
  assert.equal((await cris('POST', '/api/auth/cadastro', { nome: 'Cris Rocha', email: 'cris@exemplo.com', telefone: '19990000003', senha: 'Senha-Comum-3' })).status, 201);
});

let bloqSala, bloqCasa;
test('só a equipe bloqueia e desbloqueia', async () => {
  assert.equal((await visitante('POST', '/api/admin/bloqueios', { sala: 'sala-02', deData: dia, diaInteiro: true })).status, 401);
  assert.equal((await ana('POST', '/api/admin/bloqueios', { sala: 'sala-02', deData: dia, diaInteiro: true })).status, 403);
  assert.equal((await ana('DELETE', '/api/admin/bloqueios/qualquer')).status, 403);
});

test('a equipe bloqueia horas de uma sala e ninguém reserva por cima', async () => {
  assert.equal((await equipe('POST', '/api/admin/bloqueios', { sala: 'sala-02', deData: dia, de: 12, ate: 10 })).status, 400, 'hora final antes da inicial');
  assert.equal((await equipe('POST', '/api/admin/bloqueios', { sala: 'sala-02', deData: dia, ateData: hoje, diaInteiro: true })).status, 400, 'período ao contrário');
  assert.equal((await equipe('POST', '/api/admin/bloqueios', { sala: 'nao-existe', deData: dia, diaInteiro: true })).status, 400);
  const r = await equipe('POST', '/api/admin/bloqueios', { sala: 'sala-02', deData: dia, de: 9, ate: 12, motivo: 'Manutenção do ar' });
  assert.equal(r.status, 201); bloqSala = r.dados.id;

  // O site recebe o bloqueio, sem o motivo
  const ag = await visitante('GET', '/api/agenda');
  const b = ag.dados.bloqueios.find((x) => x.id === bloqSala);
  assert.deepEqual({ sala: b.sala, deData: b.deData, ateData: b.ateData, de: b.de, ate: b.ate }, { sala: 'sala-02', deData: dia, ateData: dia, de: 9, ate: 12 });
  assert.equal(b.motivo, undefined, 'motivo fica só no painel');

  // Cliente e equipe não reservam nas horas bloqueadas; fora delas, sim
  let x = await ana('POST', '/api/reservas', { sala: 'sala-02', data: dia, horas: [11, 12] });
  assert.equal(x.status, 409); assert.equal(x.dados.erro, 'bloqueado');
  x = await equipe('POST', '/api/admin/reservas', { sala: 'sala-02', data: dia, horas: [9], nome: 'Teste' });
  assert.equal(x.status, 409); assert.equal(x.dados.erro, 'bloqueado');
  x = await ana('POST', '/api/reservas', { sala: 'sala-02', data: dia, horas: [12, 13] });
  assert.equal(x.status, 201, 'meio-dia em diante continua livre');
  x = await ana('POST', '/api/reservas', { sala: 'sala-04', data: dia, horas: [9] });
  assert.equal(x.status, 201, 'outra sala continua livre');

  // O painel mostra o bloqueio com o motivo
  const p = await equipe('GET', '/api/admin/dados');
  assert.equal(p.dados.bloqueios.find((y) => y.id === bloqSala).motivo, 'Manutenção do ar');
});

test('não bloqueia por cima de reserva que já existe', async () => {
  const x = await equipe('POST', '/api/admin/bloqueios', { sala: 'sala-02', deData: dia, diaInteiro: true });
  assert.equal(x.status, 409); assert.match(x.dados.mensagem, /Ana Souza/);
});

test('bloqueio da Casa toda vale para todas as salas e o período inteiro', async () => {
  const r = await equipe('POST', '/api/admin/bloqueios', { sala: '', deData: outroDia, ateData: somarDias(outroDia, 2), diaInteiro: true, motivo: 'Feriado' });
  assert.equal(r.status, 201); bloqCasa = r.dados.id;
  for (const [sala, data] of [['sala-02', outroDia], ['sala-06', somarDias(outroDia, 1)], ['sala-04', somarDias(outroDia, 2)]]) {
    const x = await ana('POST', '/api/reservas', { sala, data, horas: [10] });
    assert.equal(x.status, 409, `${sala} em ${data}`);
  }
  const depois = await bia('POST', '/api/reservas', { sala: 'sala-02', data: somarDias(outroDia, 3), horas: [10] });
  assert.equal(depois.status, 201, 'o dia seguinte ao período está livre');
});

test('pré-reserva ainda aberta também impede o bloqueio', async () => {
  const pre = await bia('POST', '/api/reservas', { sala: 'sala-06', data: dia, horas: [15] });
  assert.equal(pre.status, 201);
  const b = await equipe('POST', '/api/admin/bloqueios', { sala: 'sala-06', deData: dia, de: 15, ate: 16 });
  assert.equal(b.status, 409);
});

test('desbloquear libera o horário', async () => {
  assert.equal((await equipe('DELETE', `/api/admin/bloqueios/${bloqSala}`)).status, 200);
  const x = await cris('POST', '/api/reservas', { sala: 'sala-02', data: dia, horas: [10] });
  assert.equal(x.status, 201);
  const ag = await visitante('GET', '/api/agenda');
  assert.ok(!ag.dados.bloqueios.some((y) => y.id === bloqSala));
  assert.ok(ag.dados.bloqueios.some((y) => y.id === bloqCasa));
});

/* ===== Fundadoras ===== */
let luiza, agatha;
test('fundadoras ficam separadas da equipe e só a equipe marca', async () => {
  luiza = (await equipe('POST', '/api/admin/profissionais', { nome: 'Luiza Martins', especialidade: 'Fisioterapeuta', fundadora: true, bio: 'Abriu a Casa em 2025.' })).dados.id;
  agatha = (await equipe('POST', '/api/admin/profissionais', { nome: 'Agatha Christine', especialidade: 'Esteticista' })).dados.id;
  assert.equal((await ana('PATCH', `/api/admin/profissionais/${agatha}`, { fundadora: true })).status, 403);
  assert.equal((await equipe('PATCH', `/api/admin/profissionais/${agatha}`, { fundadora: true, bio: '<b>Oi</b>' })).status, 200);
  const r = await visitante('GET', '/api/profissionais');
  const fund = r.dados.profissionais.filter((p) => p.fundadora).map((p) => p.nome);
  assert.deepEqual(fund, ['Luiza Martins', 'Agatha Christine']);
  assert.equal(r.dados.profissionais.find((p) => p.id === luiza).bio, 'Abriu a Casa em 2025.');
  assert.equal(r.dados.profissionais.filter((p) => !p.fundadora).length, 4, 'a equipe continua com as 4');
});

test('subir e descer funciona dentro de cada grupo', async () => {
  assert.equal((await equipe('POST', `/api/admin/profissionais/${agatha}/mover`, { para: 'cima' })).status, 200);
  let r = await visitante('GET', '/api/profissionais');
  assert.deepEqual(r.dados.profissionais.filter((p) => p.fundadora).map((p) => p.nome), ['Agatha Christine', 'Luiza Martins']);
  assert.deepEqual(r.dados.profissionais.filter((p) => !p.fundadora).map((p) => p.nome), ['Vanessa Marques', 'Emily Almeida', 'Adriele Gomes', 'Elisangela Almeida'], 'a equipe não mexe');
  // A primeira da equipe não sobe para o meio das fundadoras
  await equipe('POST', '/api/admin/profissionais/prof-vanessa/mover', { para: 'cima' });
  r = await visitante('GET', '/api/profissionais');
  assert.equal(r.dados.profissionais.filter((p) => !p.fundadora)[0].nome, 'Vanessa Marques');
  // Volta para a equipe
  assert.equal((await equipe('PATCH', `/api/admin/profissionais/${agatha}`, { fundadora: false })).status, 200);
  r = await visitante('GET', '/api/profissionais');
  assert.deepEqual(r.dados.profissionais.filter((p) => p.fundadora).map((p) => p.nome), ['Luiza Martins']);
});
