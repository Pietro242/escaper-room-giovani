/* Escape Room – logica del sito. Dati: Google Sheets via Apps Script (o demo locale). */
(() => {
  const C = window.ESCAPE_CONFIG;
  const DEMO = !C.API_URL;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const SUITS = [['spade', 0], ['heart', 1], ['diamond', 1], ['club', 0]];
  const WEEKDAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
  const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

  let state = { slots: {}, leaderboard: [], updated: null };
  let currentDay = null;
  let staffPin = null;

  // ---------------------------------------------------------------- helpers
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const parseDay = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd); };
  const slotDate = (d, s) => { const x = parseDay(d); const [h, m] = s.split(':').map(Number); x.setHours(h, m, 0, 0); return x; };
  const dayLabel = (d) => { const x = parseDay(d); return `${WEEKDAYS[x.getDay()]} ${x.getDate()} ${MONTHS[x.getMonth()]}`; };
  const fmtTime = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  const pretty = (tel) => tel.replace(/^(\d{3})(\d{3})(\d+)$/, '$1 $2 $3');
  const slotsFor = (d) => [...((C.DAY_SLOTS || {})[d] || C.SLOTS)].sort();
  const ranked = (rows) => [...rows].sort((a, b) =>
    (a.failed - b.failed) || (a.failed ? 0 : a.seconds - b.seconds) || (a.hints - b.hints));

  // ---------------------------------------------------------------- data layer
  const demoStore = {
    load() { try { return JSON.parse(localStorage.getItem('escape-demo')) || { bookings: [], scores: [] }; } catch { return { bookings: [], scores: [] }; } },
    save(d) { try { localStorage.setItem('escape-demo', JSON.stringify(d)); } catch { /* storage disabled */ } },
  };

  function publicSlots(bookings) {
    const slots = {};
    bookings.forEach((b) => {
      if (b.status === 'Rifiutata') return;
      const d = (slots[b.day] ||= {});
      if (b.status === 'Confermata') d[b.slot] = 'taken';
      else if (d[b.slot] !== 'taken') d[b.slot] = 'pending';
    });
    return slots;
  }

  async function apiGet() {
    if (DEMO) {
      const d = demoStore.load();
      return { slots: publicSlots(d.bookings), leaderboard: d.scores, updated: new Date().toISOString() };
    }
    const r = await fetch(`${C.API_URL}?action=state&t=${Date.now()}`);
    if (!r.ok) throw new Error('rete');
    return r.json();
  }

  async function apiPost(body) {
    if (DEMO) return demoPost(body);
    // text/plain evita il preflight CORS con Apps Script
    const r = await fetch(C.API_URL, { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) throw new Error('rete');
    return r.json();
  }

  function demoPost(b) {
    const d = demoStore.load();
    if (b.action === 'book') {
      const same = d.bookings.filter((x) => x.day === b.day && x.slot === b.slot);
      if (same.some((x) => x.status === 'Confermata')) return { ok: false, error: 'taken' };
      if (same.some((x) => x.status === 'In attesa' && x.phone === b.phone)) return { ok: false, error: 'dup', message: 'Hai già una richiesta in attesa per questa fascia.' };
      const code = `${b.day.slice(8)}-${b.slot.replace(':', '')}-${same.length + 1}`;
      const others = same.filter((x) => x.status === 'In attesa').length;
      d.bookings.push({ ...b, code, status: 'In attesa', created: new Date().toISOString() });
      demoStore.save(d);
      return { ok: true, code, others };
    }
    if (b.pin !== '0000') return { ok: false, error: 'pin' };
    if (b.action === 'staff') return { ok: true, bookings: d.bookings };
    if (b.action === 'decide') {
      const t = d.bookings.find((x) => x.code === b.code);
      if (!t) return { ok: false, error: 'notfound', message: 'Richiesta non trovata.' };
      if (b.decision === 'confirm') {
        const clash = d.bookings.find((x) => x.day === t.day && x.slot === t.slot && x.status === 'Confermata' && x !== t);
        if (clash) return { ok: false, error: 'already', message: `Fascia già assegnata a ${clash.team}. Rifiuta prima quella.` };
        t.status = 'Confermata';
        d.bookings.forEach((x) => { if (x.day === t.day && x.slot === t.slot && x !== t && x.status === 'In attesa') x.status = 'Rifiutata'; });
      } else t.status = b.decision === 'reject' ? 'Rifiutata' : 'In attesa';
      demoStore.save(d);
      return { ok: true, bookings: d.bookings };
    }
    if (b.action === 'score') {
      d.scores.push({ team: b.team, seconds: b.seconds, hints: b.hints, failed: b.failed, day: new Date().toISOString().slice(0, 10) });
      demoStore.save(d);
      return { ok: true };
    }
    return { ok: false, error: 'azione' };
  }

  // Ultimo stato visto, salvato nel browser: al ritorno sul sito le fasce compaiono subito
  // e poi si aggiornano appena il foglio Google risponde (1-2 secondi).
  const CACHE_KEY = 'escape-state-v1';
  const readCache = () => { try { return JSON.parse(localStorage.getItem(CACHE_KEY)); } catch { return null; } };
  const writeCache = (st) => { try { localStorage.setItem(CACHE_KEY, JSON.stringify(st)); } catch { /* storage disabled */ } };

  function renderAll() { renderDays(); renderSlots(); renderBoard(); }

  let inflight = null;
  function refresh() {
    if (inflight) return inflight;
    $('.sync').classList.add('on');
    $('.sync').textContent = 'aggiorno';
    inflight = apiGet().then((st) => {
      state = st;
      if (!DEMO) writeCache(st);
      renderAll();
    }).catch(() => {
      if (!state.updated) $('.slots').innerHTML = `<p class="demo-note">Non riesco a caricare le fasce. Riprova tra poco o contatta lo staff.</p>`;
    }).finally(() => {
      inflight = null;
      $('.sync').classList.remove('on');
      $('.sync').textContent = '';
    });
    return inflight;
  }

  // ---------------------------------------------------------------- render: days
  function freeCount(day) {
    const now = new Date();
    return slotsFor(day).filter((s) => (state.slots[day] || {})[s] !== 'taken' && slotDate(day, s) > now).length;
  }

  function renderDays() {
    const box = $('.days');
    if (!currentDay) {
      const now = new Date();
      currentDay = C.DAYS.find((d) => freeCount(d) > 0 && slotDate(d, slotsFor(d).at(-1)) > now) || C.DAYS[0];
    }
    box.innerHTML = C.DAYS.map((d, i) => {
      const x = parseDay(d);
      const [suit, isRed] = SUITS[i % 4];
      const pip = `<use href="#${suit}"/>`;
      const n = freeCount(d);
      return `<button class="day${isRed ? ' red' : ''}" role="tab" aria-selected="${d === currentDay}" data-day="${d}">
        <svg class="tl" viewBox="0 0 100 100" fill="currentColor">${pip}</svg>
        <span class="num">${x.getDate()}</span><span class="mon">${MONTHS[x.getMonth()].slice(0, 3).toUpperCase()}</span><span class="wd">${WEEKDAYS[x.getDay()].slice(0, 3)}</span>
        <svg class="br" viewBox="0 0 100 100" fill="currentColor">${pip}</svg>
        <span class="left">${n === 0 ? 'completo' : n === 1 ? '1 fascia' : `${n} fasce`}</span>
      </button>`;
    }).join('');
    $$('.day', box).forEach((b) => b.addEventListener('click', () => { currentDay = b.dataset.day; renderDays(); renderSlots(); }));
  }

  // ---------------------------------------------------------------- render: slots
  function renderSlots() {
    const now = new Date();
    const taken = state.slots[currentDay] || {};
    $('.slots').innerHTML = slotsFor(currentDay).map((s) => {
      const st = slotDate(currentDay, s) <= now ? 'past' : taken[s] === 'taken' ? 'taken' : taken[s] === 'pending' ? 'pending' : 'free';
      const label = { free: 'Libera', pending: 'Richiesta in attesa', taken: 'Confermata', past: 'Chiusa' }[st];
      const open = st === 'free' || st === 'pending';
      return `<button class="slot ${st}${open ? ' open' : ''}" data-slot="${s}" ${open ? '' : 'aria-disabled="true"'} aria-label="Ore ${s}, ${label}">
        <span class="time">${s}</span><span class="state">${label}</span></button>`;
    }).join('');
    $$('.slot.open').forEach((b) => b.addEventListener('click', () => openBooking(currentDay, b.dataset.slot, b.classList.contains('pending'))));
  }

  // ---------------------------------------------------------------- render: leaderboard
  function renderBoard() {
    const rows = ranked(state.leaderboard || []);
    const ranks = ['A', 'K', 'Q'];
    const cls = ['first', 'second', 'third'];
    $('.podium').innerHTML = [0, 1, 2].map((i) => {
      const r = rows[i];
      if (!r || r.failed) return `<div class="pcard empty ${cls[i]}"><span class="team">${i + 1}°</span><span class="h">posto libero</span></div>`;
      return `<div class="pcard ${cls[i]}" style="animation-delay:${i * 0.12}s">
        <span class="rank">${ranks[i]}</span><span class="rank br">${ranks[i]}</span>
        <span class="h">${i + 1}° posto</span><span class="team">${esc(r.team)}</span><span class="t">${fmtTime(r.seconds)}</span>
        <span class="h">${r.hints ? `${r.hints} ${r.hints === 1 ? 'indizio' : 'indizi'}` : 'senza indizi'}</span></div>`;
    }).join('');
    const topIdx = new Set(rows.slice(0, 3).filter((r) => !r.failed));
    $('.board').innerHTML = rows.filter((r) => !topIdx.has(r)).map((r) => {
      const pos = rows.indexOf(r) + 1;
      return `<li class="${r.failed ? 'fail' : ''}" style="animation-delay:${Math.min(pos, 12) * 0.04}s"><span class="pos">${r.failed ? '✕' : pos}</span>
        <span class="nm">${esc(r.team)}<small>${r.failed ? 'non usciti' : r.hints ? `${r.hints} indizi` : 'senza indizi'}</small></span>
        <span class="tm">${r.failed ? 'BLOCCATI' : fmtTime(r.seconds)}</span></li>`;
    }).join('');
    const meta = $('#boardMeta');
    if (!rows.length) {
      meta.className = 'empty-board';
      meta.textContent = 'Nessuno è ancora uscito vivo. Sarete i primi?';
    } else {
      meta.className = 'board-meta';
      const t = state.updated ? new Date(state.updated) : new Date();
      meta.textContent = `${rows.length} ${rows.length === 1 ? 'squadra' : 'squadre'} in gara · aggiornata alle ${t.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`;
    }
  }

  // ---------------------------------------------------------------- booking dialog
  const bookDlg = $('#bookDialog');
  const bookForm = $('#bookForm');
  let pending = null;

  function openBooking(day, slot, contested) {
    pending = { day, slot };
    $('.contested', bookForm).hidden = !contested;
    bookForm.reset();
    bookForm.hidden = false;
    $('.done', bookDlg).hidden = true;
    $('.form-error', bookForm).textContent = '';
    $('.js-day', bookForm).textContent = dayLabel(day);
    $('.js-slot', bookForm).textContent = slot;
    $('.js-fasc', bookForm).textContent = `${day.slice(8)}/${slot.replace(':', '')}`;
    bookDlg.showModal();
    setTimeout(() => bookForm.team.focus(), 60);
  }

  bookForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = bookForm;
    const err = $('.form-error', f);
    const phone = f.phone.value.replace(/[\s.\-/]/g, '').replace(/^(\+39|0039)/, '');
    if (!f.team.value.trim() || !f.name.value.trim()) return (err.textContent = 'Compila nome squadra e referente.');
    const participants = $$('.players-list input', f).map((i) => i.value.trim());
    if (participants.some((p) => !p)) return (err.textContent = `Scrivi i nomi di tutti i ${C.PLAYERS} giocatori.`);
    if (!/^3\d{8,9}$|^0\d{5,10}$/.test(phone)) return (err.textContent = 'Controlla il numero di telefono.');
    if (!f.privacy.checked) return (err.textContent = 'Serve il consenso per gestire la prenotazione.');
    const btn = $('button[type=submit]', f);
    btn.disabled = true; btn.textContent = 'Invio in corso…'; err.textContent = '';
    try {
      const res = await apiPost({
        action: 'book', day: pending.day, slot: pending.slot,
        team: f.team.value.trim(), name: f.name.value.trim(), phone, players: C.PLAYERS, participants,
        note: f.note.value.trim(), website: f.website.value,
      });
      if (!res.ok) {
        err.textContent = res.error === 'taken' ? 'Questa fascia è stata appena assegnata. Scegline un\'altra.' : (res.message || 'Richiesta non riuscita. Riprova o contatta lo staff.');
        if (res.error === 'taken') refresh();
        return;
      }
      f.hidden = true;
      const done = $('.done', bookDlg);
      $('.done-text', done).innerHTML = `Squadra <b>${esc(f.team.value.trim())}</b><br>${esc(dayLabel(pending.day))} · ore ${pending.slot}<br>${C.PLAYERS} giocatori · codice ${esc(res.code || '')}`;
      $('.done-others', done).hidden = !res.others;
      done.hidden = false;
      const day = (state.slots[pending.day] ||= {});
      if (day[pending.slot] !== 'taken') day[pending.slot] = 'pending';
      renderAll();
      refresh();
    } catch {
      err.textContent = 'Connessione assente. Riprova tra un attimo.';
    } finally {
      btn.disabled = false; btn.textContent = 'Invia richiesta';
    }
  });

  $$('.close, .js-close', bookDlg).forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); bookDlg.close(); }));
  bookDlg.addEventListener('click', (e) => { if (e.target === bookDlg) bookDlg.close(); });

  // ---------------------------------------------------------------- staff area
  const staffDlg = $('#staffDialog');
  function openStaff() {
    $('.staff-login').hidden = !!staffPin;
    $('.staff-area').hidden = !staffPin;
    staffDlg.showModal();
    if (DEMO) $('.staff-login .form-error').textContent = 'Demo: il PIN è 0000';
    if (staffPin) loadBookings();
  }
  $('.staff-link').addEventListener('click', openStaff);
  if (location.hash === '#staff') setTimeout(openStaff, 300);
  $('.close', staffDlg).addEventListener('click', () => staffDlg.close());
  staffDlg.addEventListener('click', (e) => { if (e.target === staffDlg) staffDlg.close(); });

  const STATUS_CLS = { 'In attesa': 'wait', Confermata: 'ok', Rifiutata: 'no' };
  let staffBookings = [];

  function waText(b) {
    const when = `${dayLabel(b.day)} alle ${b.slot}`;
    if (b.status === 'Confermata') return `Ciao ${b.name}! La prenotazione della squadra "${b.team}" per l'Escape Room è CONFERMATA: ${when}. Vi aspettiamo qualche minuto prima. #NESCIDICCADINTRASITAFIRI`;
    if (b.status === 'Rifiutata') return `Ciao ${b.name}, purtroppo la fascia di ${when} per l'Escape Room è già stata assegnata a un'altra squadra. Vuoi scegliere un altro orario? Rispondi a questo messaggio.`;
    return `Ciao ${b.name}, abbiamo ricevuto la richiesta della squadra "${b.team}" per l'Escape Room (${when}).`;
  }

  function renderRequests() {
    const list = $('.booking-list');
    const waiting = staffBookings.filter((b) => b.status === 'In attesa').length;
    $('.js-pending-count').textContent = waiting ? ` (${waiting})` : '';
    list.innerHTML = C.DAYS.map((d) => {
      const slots = slotsFor(d).map((s) => {
        const reqs = staffBookings.filter((b) => b.day === d && b.slot === s)
          .sort((a, b) => (a.status === 'Rifiutata') - (b.status === 'Rifiutata') || String(a.created).localeCompare(String(b.created)));
        if (!reqs.length) return `<div class="slotgrp"><b>${s}</b><span class="none">nessuna richiesta</span></div>`;
        const contested = reqs.filter((b) => b.status === 'In attesa').length > 1;
        return `<div class="slotgrp${contested ? ' contested' : ''}"><b>${s}</b><div>${contested ? '<p class="warn">Più richieste: scegline una</p>' : ''}${reqs.map((b) => {
          const tel = String(b.phone).replace(/\D/g, '');
          return `<div class="req ${STATUS_CLS[b.status] || 'wait'}">
            <div class="req-head"><span class="team">${esc(b.team)}</span><span class="badge">${esc(b.status)}</span></div>
            <div class="req-body">${esc(b.name)} · ${esc(b.players)} pers. · <a href="tel:+39${esc(tel)}">${esc(pretty(tel))}</a>${b.participants && b.participants.length ? `<span class="req-players">Con: ${esc([].concat(b.participants).join(', '))}</span>` : ''}${b.note ? `<br><i>${esc(b.note)}</i>` : ''}</div>
            <div class="req-acts">
              ${b.status === 'In attesa' ? `<button type="button" class="act ok" data-code="${esc(b.code)}" data-d="confirm">Conferma</button><button type="button" class="act no" data-code="${esc(b.code)}" data-d="reject">Rifiuta</button>` : `<button type="button" class="act ghost" data-code="${esc(b.code)}" data-d="reset">Rimetti in attesa</button>`}
              <a class="act wa" href="https://wa.me/39${esc(tel)}?text=${encodeURIComponent(waText(b))}" target="_blank" rel="noopener">WhatsApp</a>
            </div></div>`;
        }).join('')}</div></div>`;
      }).join('');
      return `<p class="bday">${esc(dayLabel(d))}</p>${slots}`;
    }).join('');
    $$('.act[data-d]', list).forEach((btn) => btn.addEventListener('click', () => decide(btn)));
    $('#teamList').innerHTML = [...new Set(staffBookings.filter((b) => b.status === 'Confermata').map((b) => b.team))].map((t) => `<option value="${esc(t)}">`).join('');
  }

  async function decide(btn) {
    const d = btn.dataset.d;
    const b = staffBookings.find((x) => x.code === btn.dataset.code);
    if (d === 'confirm') {
      const rivals = staffBookings.filter((x) => x.day === b.day && x.slot === b.slot && x.code !== b.code && x.status === 'In attesa').length;
      if (rivals && !confirm(`Confermi "${b.team}"? Le altre ${rivals} richieste per questa fascia verranno rifiutate.`)) return;
    }
    $$('.act[data-d]').forEach((x) => { x.disabled = true; });
    try {
      const res = await apiPost({ action: 'decide', pin: staffPin, code: b.code, decision: d });
      if (!res.ok) { alert(res.message || 'Operazione non riuscita.'); return loadBookings(); }
      staffBookings = res.bookings;
      renderRequests();
      refresh();
    } catch { alert('Connessione assente.'); } finally { $$('.act[data-d]').forEach((x) => { x.disabled = false; }); }
  }

  async function loadBookings() {
    const res = await apiPost({ action: 'staff', pin: staffPin });
    if (!res.ok) return res;
    staffBookings = res.bookings;
    renderRequests();
    return res;
  }

  $('.staff-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.staff-login .form-error');
    staffPin = e.target.pin.value.trim();
    try {
      const res = await loadBookings();
      if (!res.ok) { staffPin = null; err.textContent = 'PIN errato.'; return; }
      $('.staff-login').hidden = true;
      $('.staff-area').hidden = false;
    } catch { staffPin = null; err.textContent = 'Connessione assente.'; }
  });

  $$('.tabs button', staffDlg).forEach((b) => b.addEventListener('click', () => {
    $$('.tabs button', staffDlg).forEach((x) => x.classList.toggle('on', x === b));
    $$('[data-pane]', staffDlg).forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.tab; });
    if (b.dataset.tab === 'list') loadBookings();
  }));

  const scoreForm = $('.score-form');
  scoreForm.failed.addEventListener('change', () => {
    scoreForm.min.required = scoreForm.sec.required = !scoreForm.failed.checked;
  });
  scoreForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = scoreForm, err = $('.form-error', f), btn = $('button[type=submit]', f);
    const failed = f.failed.checked;
    const seconds = failed ? 0 : Number(f.min.value || 0) * 60 + Number(f.sec.value || 0);
    if (!f.team.value.trim()) return (err.textContent = 'Scrivi il nome della squadra.');
    if (!failed && seconds <= 0) return (err.textContent = 'Inserisci il tempo.');
    btn.disabled = true; err.textContent = '';
    try {
      const res = await apiPost({ action: 'score', pin: staffPin, team: f.team.value.trim(), seconds, hints: Number(f.hints.value || 0), failed });
      if (!res.ok) { err.textContent = res.error === 'pin' ? 'PIN non valido.' : 'Non salvato, riprova.'; return; }
      err.style.color = '#2f6b46'; err.textContent = 'Pubblicato in classifica ✓';
      setTimeout(() => { err.textContent = ''; err.style.color = ''; }, 2500);
      f.reset();
      refresh();
    } catch { err.textContent = 'Connessione assente.'; } finally { btn.disabled = false; }
  });

  // ---------------------------------------------------------------- static bits
  function renderStatic() {
    $$('.js-luogo').forEach((el) => { el.textContent = C.LUOGO; });
    $$('.js-players').forEach((el) => { el.textContent = C.PLAYERS; });
    $('.players-list').innerHTML = Array.from({ length: C.PLAYERS - 1 }, (_, i) =>
      `<label><span>${i + 2}.</span><input name="p${i + 2}" required maxlength="60" autocomplete="off" placeholder="Nome e cognome" aria-label="Giocatore ${i + 2}, nome e cognome"></label>`).join('');
    const wa = '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.4a.5.5 0 0 0 0-.4L9.5 7.9c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.4.8 3.2.6a2.8 2.8 0 0 0 1.8-1.3 2.3 2.3 0 0 0 .2-1.3c-.1-.1-.3-.2-.5-.3z"/></svg>';
    const ph = '<svg viewBox="0 0 24 24"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.2 11.4 11.4 0 0 0 3.6.6 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1 11.4 11.4 0 0 0 .6 3.6 1 1 0 0 1-.2 1z"/></svg>';
    $('.contact-list').innerHTML = C.CONTATTI.map((c) => `
      <div class="contact"><div><div class="who">${esc(c.nome)}</div><a class="num" href="tel:+39${esc(c.telefono)}">${esc(pretty(c.telefono))}</a></div>
        <div class="acts"><a href="tel:+39${esc(c.telefono)}" aria-label="Chiama ${esc(c.nome)}">${ph}</a>
        <a href="https://wa.me/39${esc(c.telefono)}?text=${encodeURIComponent(`Ciao ${c.nome}! Vorrei informazioni sull'Escape Room #NESCIDICCADINTRASITAFIRI (27–31 dicembre). Siamo una squadra da ${C.PLAYERS} e ci interesserebbe prenotare.`)}" target="_blank" rel="noopener" aria-label="WhatsApp a ${esc(c.nome)}">${wa}</a></div></div>`).join('');
    if (DEMO) $('.demo-note').hidden = false;
  }

  renderStatic();
  const cached = DEMO ? null : readCache();
  if (cached && cached.slots) { state = cached; renderAll(); }
  else $('.slots').innerHTML = C.SLOTS.map(() => '<div class="slot loading"><span class="time">00:00</span><span class="state">carico</span></div>').join('');
  refresh();
  setInterval(() => { if (!document.hidden && !bookDlg.open) refresh(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
