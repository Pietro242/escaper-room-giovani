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
  // Toglie spazi e prefisso +39/0039; vuoto se non sembra un numero italiano (es. due numeri nella stessa cella)
  const cleanTel = (v) => {
    let t = String(v ?? '').replace(/\D/g, '').replace(/^00/, '');
    if (t.length > 10 && t.startsWith('39')) t = t.slice(2);
    return /^3\d{8,9}$|^0\d{5,10}$/.test(t) ? t : '';
  };
  const slotsFor = (d) => [...((C.DAY_SLOTS || {})[d] || C.SLOTS)].sort();
  const ranked = (rows) => [...rows].sort((a, b) =>
    (a.failed - b.failed) || (a.failed ? (b.games ?? -1) - (a.games ?? -1) : a.seconds - b.seconds) || (a.hints - b.hints));
  // Percentuale di chi non è uscito: giochi fatti sul totale. null se i giochi non sono stati inseriti
  const percent = (games) => (games == null ? null : Math.round(games / C.GIOCHI * 100));

  // ---------------------------------------------------------------- data layer
  const demoStore = {
    load() { try { return JSON.parse(localStorage.getItem('escape-demo')) || { bookings: [], scores: [] }; } catch { return { bookings: [], scores: [] }; } },
    save(d) { try { localStorage.setItem('escape-demo', JSON.stringify(d)); } catch { /* storage disabled */ } },
  };

  const isActive = (b) => b.status === 'In attesa' || b.status === 'Confermata';

  function publicSlots(bookings, cancelled = []) {
    const slots = {};
    bookings.forEach((b) => { if (isActive(b)) (slots[b.day] ||= {})[b.slot] = 'taken'; });
    cancelled.forEach((c) => { (slots[c.day] ||= {})[c.slot] = 'cancelled'; });
    return slots;
  }

  async function apiGet() {
    if (DEMO) {
      const d = demoStore.load();
      return { slots: publicSlots(d.bookings, d.cancelled || []), leaderboard: d.scores, updated: new Date().toISOString() };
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
    d.cancelled ||= [];
    const isOff = (day, slot) => d.cancelled.some((c) => c.day === day && c.slot === slot);
    if (b.action === 'book') {
      if (isOff(b.day, b.slot)) return { ok: false, error: 'cancelled', message: 'Questa fascia è stata annullata.' };
      const same = d.bookings.filter((x) => x.day === b.day && x.slot === b.slot);
      if (same.some(isActive)) return { ok: false, error: 'taken' };
      const code = `${b.day.slice(8)}-${b.slot.replace(':', '')}-${same.length + 1}`;
      d.bookings.push({ ...b, code, status: 'In attesa', created: new Date().toISOString() });
      demoStore.save(d);
      return { ok: true, code };
    }
    if (b.pin !== '0000') return { ok: false, error: 'pin' };
    if (b.action === 'staff') return { ok: true, bookings: d.bookings, cancelled: d.cancelled };
    if (b.action === 'decide') {
      const t = d.bookings.find((x) => x.code === b.code);
      if (!t) return { ok: false, error: 'notfound', message: 'Richiesta non trovata.' };
      if (b.decision === 'reject') t.status = 'Rifiutata';
      else {
        const clash = d.bookings.find((x) => x.day === t.day && x.slot === t.slot && x !== t && isActive(x));
        if (clash) return { ok: false, error: 'already', message: `La fascia è già di ${clash.team}. Rifiuta prima quella richiesta.` };
        if (isOff(t.day, t.slot)) return { ok: false, error: 'cancelled', message: 'La fascia è annullata: riaprila prima.' };
        t.status = b.decision === 'confirm' ? 'Confermata' : 'In attesa';
      }
      demoStore.save(d);
      return { ok: true, bookings: d.bookings, cancelled: d.cancelled };
    }
    if (b.action === 'slot') {
      if (b.cancel) {
        if (!isOff(b.day, b.slot)) d.cancelled.push({ day: b.day, slot: b.slot });
        d.bookings.forEach((x) => { if (x.day === b.day && x.slot === b.slot && isActive(x)) x.status = 'Rifiutata'; });
      } else d.cancelled = d.cancelled.filter((c) => !(c.day === b.day && c.slot === b.slot));
      demoStore.save(d);
      return { ok: true, bookings: d.bookings, cancelled: d.cancelled };
    }
    if (b.action === 'score') {
      d.scores.push({ team: b.team, seconds: b.seconds, hints: b.hints, failed: b.failed, games: b.failed ? b.games : null, day: new Date().toISOString().slice(0, 10) });
      demoStore.save(d);
      return { ok: true, games: b.failed ? b.games : null };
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
    return slotsFor(day).filter((s) => !(state.slots[day] || {})[s] && slotDate(day, s) > now).length;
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
      const st = slotDate(currentDay, s) <= now ? 'past' : taken[s] === 'cancelled' ? 'cancelled' : taken[s] ? 'taken' : 'free';
      const label = { free: 'Libera', taken: 'Occupata', cancelled: 'Annullata', past: 'Chiusa' }[st];
      const open = st === 'free';
      return `<button class="slot ${st}${open ? ' open' : ''}" data-slot="${s}" ${open ? '' : 'aria-disabled="true"'} aria-label="Ore ${s}, ${label}">
        <span class="time">${s}</span><span class="state">${label}</span></button>`;
    }).join('');
    $$('.slot.open').forEach((b) => b.addEventListener('click', () => openBooking(currentDay, b.dataset.slot)));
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
      const pos = rows.indexOf(r) + 1, pc = r.failed ? percent(r.games) : null;
      return `<li class="${r.failed ? 'fail' : ''}${pc == null ? '' : ' pc'}" style="animation-delay:${Math.min(pos, 12) * 0.04}s"><span class="pos">${r.failed ? '✕' : pos}</span>
        <span class="nm">${esc(r.team)}<small>${r.failed ? `non usciti${pc == null ? '' : ` · ${r.games} giochi su ${C.GIOCHI}`}` : r.hints ? `${r.hints} indizi` : 'senza indizi'}</small></span>
        <span class="tm">${pc != null ? `${pc}%` : r.failed ? 'BLOCCATI' : fmtTime(r.seconds)}</span></li>`;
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

  function openBooking(day, slot) {
    pending = { day, slot };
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
        err.textContent = res.error === 'taken' ? 'Un\'altra squadra ha appena chiesto questa fascia. Scegline un\'altra.' : (res.message || 'Richiesta non riuscita. Riprova o contatta lo staff.');
        if (res.error === 'taken' || res.error === 'cancelled') refresh();
        return;
      }
      f.hidden = true;
      const done = $('.done', bookDlg);
      $('.done-text', done).innerHTML = `Squadra <b>${esc(f.team.value.trim())}</b><br>${esc(dayLabel(pending.day))} · ore ${pending.slot}<br>${C.PLAYERS} giocatori · codice ${esc(res.code || '')}`;
      done.hidden = false;
      (state.slots[pending.day] ||= {})[pending.slot] = 'taken';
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
  let staffCancelled = [];

  // Nel foglio si possono aggiungere a mano giorni e orari che non sono in config.js: lo staff li vede lo stesso.
  const readable = (b) => /^\d{4}-\d\d-\d\d$/.test(b.day) && /^\d\d:\d\d$/.test(b.slot);
  const staffDays = () => [...new Set([...C.DAYS, ...staffBookings.filter(readable).map((b) => b.day)])].sort();
  const staffSlots = (d) => [...new Set([...(C.DAYS.includes(d) ? slotsFor(d) : []), ...staffBookings.filter((b) => readable(b) && b.day === d).map((b) => b.slot)])].sort();
  const isExtra = (d, s) => !C.DAYS.includes(d) || !slotsFor(d).includes(s);
  // Conferma/Rifiuta usano il codice: senza un codice unico si rischia di cambiare la riga sbagliata
  const hasCode = (b) => !!b.code && staffBookings.filter((x) => x.code === b.code).length === 1;

  // ---------------------------------------------------------------- promemoria WhatsApp
  const SENT_KEY = 'escape-promemoria-v1';
  const sentId = (b) => [b.day, b.slot, b.team].join('|');
  const readSent = () => { try { return JSON.parse(localStorage.getItem(SENT_KEY)) || {}; } catch { return {}; } };
  const setSent = (id, on) => {
    try { localStorage.setItem(SENT_KEY, JSON.stringify({ ...readSent(), [id]: on })); } catch { /* storage disabled */ }
  };
  let remindDay = null;

  function daysAway(day) {
    const t = new Date();
    return Math.round((parseDay(day) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 864e5);
  }

  function reminderText(b) {
    const n = daysAway(b.day);
    const when = `${n === 0 ? 'di oggi, ' : n === 1 ? 'di domani, ' : 'di '}${dayLabel(b.day)}, alle ${b.slot}`;
    return `Ciao ${b.name}! Ti ricordiamo l'Escape Room ${when} con la squadra "${b.team}". Ci vediamo alla ${C.LUOGO}. Venite tutti e ${C.PLAYERS} e arrivate 10 minuti prima. Almeno uno di voi deve conoscere le regole del Blackjack. Ci confermi che ci siete? Se avete un imprevisto, scrivici subito. #NESCIDICCADINTRASITAFIRI`;
  }

  function renderReminders() {
    const box = $('.remind');
    const days = staffDays().filter((d) => daysAway(d) >= 0);
    if (!days.length) { box.innerHTML = '<p class="remind-info">Non ci sono più giornate in programma.</p>'; return; }
    if (!days.includes(remindDay)) remindDay = days.find((d) => daysAway(d) >= 1) || days[0];
    const sent = readSent();
    const day = staffBookings.filter((b) => readable(b) && b.day === remindDay).sort((a, b) => a.slot.localeCompare(b.slot));
    const teams = day.filter((b) => b.status === 'Confermata');
    const waiting = day.filter((b) => b.status === 'In attesa').length;
    const done = teams.filter((b) => sent[sentId(b)]).length;
    box.innerHTML = `<div class="remind-days">${days.map((d) => `<button type="button" class="act${d === remindDay ? ' on' : ''}" data-rday="${esc(d)}">${WEEKDAYS[parseDay(d).getDay()].slice(0, 3)} ${parseDay(d).getDate()}</button>`).join('')}</div>
      <p class="remind-info">${teams.length ? `${done} di ${teams.length} inviati. Il segno resta solo su questo dispositivo.` : 'Nessuna squadra confermata in questo giorno.'}</p>
      ${waiting ? `<p class="sheet-warn">${waiting === 1 ? 'Una squadra è ancora in attesa e non compare' : `${waiting} squadre sono ancora in attesa e non compaiono`} qui: prima va confermata in Richieste.</p>` : ''}
      ${teams.map((b, i) => {
        const tel = cleanTel(b.phone), ok = !!sent[sentId(b)];
        return `<div class="req ${ok ? 'ok' : 'wait'}"><div class="req-head"><span class="team">${esc(b.slot)} · ${esc(b.team)}</span><span class="badge">${ok ? 'Inviato' : 'Da inviare'}</span></div>
          <div class="req-body">${esc(b.name)} · ${tel ? esc(pretty(tel)) : `numero da controllare nel foglio: ${esc(b.phone) || 'manca'}`}</div>
          <div class="req-acts">${ok ? `<button type="button" class="act ghost" data-undo="${i}">Segna da inviare</button>` : ''}
          ${tel ? `<a class="act wa" data-send="${i}" href="https://wa.me/39${tel}?text=${encodeURIComponent(reminderText(b))}" target="_blank" rel="noopener">${ok ? 'Invia di nuovo' : 'Invia promemoria'}</a>` : ''}</div></div>`;
      }).join('')}`;
    $$('[data-rday]', box).forEach((x) => x.addEventListener('click', () => { remindDay = x.dataset.rday; renderReminders(); }));
    // il ridisegno aspetta che il link si sia aperto
    $$('[data-send]', box).forEach((x) => x.addEventListener('click', () => { setSent(sentId(teams[x.dataset.send]), true); setTimeout(renderReminders, 300); }));
    $$('[data-undo]', box).forEach((x) => x.addEventListener('click', () => { setSent(sentId(teams[x.dataset.undo]), false); renderReminders(); }));
  }

  function waText(b) {
    const when = `${dayLabel(b.day)} alle ${b.slot}`;
    if (b.status === 'Confermata') return `Ciao ${b.name}! La prenotazione della squadra "${b.team}" per l'Escape Room è CONFERMATA: ${when}. Vi aspettiamo alla ${C.LUOGO}, qualche minuto prima. #NESCIDICCADINTRASITAFIRI`;
    if (b.status === 'Rifiutata') return `Ciao ${b.name}, purtroppo non possiamo confermare la fascia di ${when} per l'Escape Room. Vuoi scegliere un altro orario? Rispondi a questo messaggio.`;
    return `Ciao ${b.name}, abbiamo ricevuto la richiesta della squadra "${b.team}" per l'Escape Room (${when}).`;
  }

  function renderRequests() {
    const list = $('.booking-list');
    const waiting = staffBookings.filter((b) => b.status === 'In attesa').length;
    $('.js-pending-count').textContent = waiting ? ` (${waiting})` : '';
    const odd = staffBookings.filter((b) => !readable(b));
    const warn = odd.length ? `<p class="sheet-warn">Nel foglio ci sono righe con giorno o orario non leggibili: ${odd.map((b) => `<b>${esc(b.team || `riga ${b.row}`)}</b> (${esc(b.day) || 'giorno mancante'}, ${esc(b.slot) || 'orario mancante'})`).join('; ')}. Scrivili così: 2026-12-27 e 10:30.</p>` : '';
    list.innerHTML = warn + staffDays().map((d) => {
      const slots = staffSlots(d).map((s) => {
        const reqs = staffBookings.filter((b) => b.day === d && b.slot === s)
          .sort((a, b) => isActive(b) - isActive(a) || String(b.created).localeCompare(String(a.created)));
        const off = staffCancelled.some((c) => c.day === d && c.slot === s);
        const hasActive = reqs.some(isActive);
        // lo script accetta "Annulla fascia" solo per gli orari del sito
        const slotBtn = isExtra(d, s) ? '<span class="badge extra">Orario aggiunto a mano</span>' : off
          ? `<button type="button" class="act ghost slot-btn" data-day="${d}" data-slot="${s}" data-cancel="0">Riapri fascia</button>`
          : `<button type="button" class="act no slot-btn" data-day="${d}" data-slot="${s}" data-cancel="1">Annulla fascia</button>`;
        const head = `<div class="slot-head">${off ? '<span class="badge off">Fascia annullata</span>' : hasActive ? '' : '<span class="none">libera</span>'}${slotBtn}</div>`;
        return `<div class="slotgrp${off ? ' cancelled' : ''}"><b>${s}</b><div>${head}${reqs.map((b) => {
          const tel = cleanTel(b.phone);
          return `<div class="req ${STATUS_CLS[b.status] || 'wait'}">
            <div class="req-head"><span class="team">${esc(b.team)}</span><span class="badge">${esc(b.status)}</span></div>
            <div class="req-body">${esc(b.name)} · ${esc(b.players)} pers. · ${tel ? `<a href="tel:+39${tel}">${esc(pretty(tel))}</a>` : esc(b.phone) || 'telefono mancante'}${b.participants && b.participants.length ? `<span class="req-players">Con: ${esc([].concat(b.participants).join(', '))}</span>` : ''}${b.note ? `<br><i>${esc(b.note)}</i>` : ''}</div>
            <div class="req-acts">
              ${!hasCode(b) ? '<span class="none">Per cambiare lo stato usa il foglio: il codice manca o è doppio.</span>' : b.status === 'In attesa' ? `<button type="button" class="act ok" data-code="${esc(b.code)}" data-d="confirm">Conferma</button><button type="button" class="act no" data-code="${esc(b.code)}" data-d="reject">Rifiuta</button>`
                : b.status === 'Confermata' ? `<button type="button" class="act no" data-code="${esc(b.code)}" data-d="reject">Annulla prenotazione</button>`
                : (hasActive || off) ? '' : `<button type="button" class="act ghost" data-code="${esc(b.code)}" data-d="reset">Rimetti in attesa</button>`}
              ${tel ? `<a class="act wa" href="https://wa.me/39${tel}?text=${encodeURIComponent(waText(b))}" target="_blank" rel="noopener">WhatsApp</a>` : ''}
            </div></div>`;
        }).join('')}</div></div>`;
      }).join('');
      return `<p class="bday">${esc(dayLabel(d))}</p>${slots}`;
    }).join('');
    renderReminders();
    $$('.act[data-d]', list).forEach((btn) => btn.addEventListener('click', () => decide(btn)));
    $$('.slot-btn', list).forEach((btn) => btn.addEventListener('click', () => toggleSlot(btn)));
    $('#teamList').innerHTML = [...new Set(staffBookings.filter((b) => b.status === 'Confermata').map((b) => b.team))].map((t) => `<option value="${esc(t)}">`).join('');
  }

  async function decide(btn) {
    const d = btn.dataset.d;
    const b = staffBookings.find((x) => x.code === btn.dataset.code);
    if (d === 'reject' && b.status === 'Confermata' && !confirm(`Annullare la prenotazione confermata di "${b.team}"? La fascia torna libera.`)) return;
    $$('.act[data-d]').forEach((x) => { x.disabled = true; });
    try {
      const res = await apiPost({ action: 'decide', pin: staffPin, code: b.code, decision: d });
      if (!res.ok) { alert(res.message || 'Operazione non riuscita.'); return loadBookings(); }
      staffBookings = res.bookings;
      if (res.cancelled) staffCancelled = res.cancelled;
      renderRequests();
      refresh();
    } catch { alert('Connessione assente.'); } finally { $$('.act[data-d]').forEach((x) => { x.disabled = false; }); }
  }

  async function toggleSlot(btn) {
    const { day, slot } = btn.dataset;
    const cancel = btn.dataset.cancel === '1';
    const team = staffBookings.find((x) => x.day === day && x.slot === slot && isActive(x));
    const msg = cancel
      ? `Annullare la fascia di ${dayLabel(day)} ore ${slot}?${team ? ` La richiesta di "${team.team}" verrà rifiutata: avvisatela con il pulsante WhatsApp.` : ''} Nessuno potrà prenotarla finché non la riapri.`
      : `Riaprire la fascia di ${dayLabel(day)} ore ${slot}? Tornerà prenotabile sul sito.`;
    if (!confirm(msg)) return;
    $$('.slot-btn, .act[data-d]').forEach((x) => { x.disabled = true; });
    try {
      const res = await apiPost({ action: 'slot', pin: staffPin, day, slot, cancel });
      if (!res.ok) { alert(res.message || 'Operazione non riuscita.'); return loadBookings(); }
      staffBookings = res.bookings;
      staffCancelled = res.cancelled || [];
      renderRequests();
      refresh();
    } catch { alert('Connessione assente.'); } finally { $$('.slot-btn, .act[data-d]').forEach((x) => { x.disabled = false; }); }
  }

  async function loadBookings() {
    const res = await apiPost({ action: 'staff', pin: staffPin });
    if (!res.ok) return res;
    staffBookings = res.bookings;
    staffCancelled = res.cancelled || [];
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
    if (b.dataset.tab !== 'score') loadBookings();
  }));

  const scoreForm = $('.score-form');
  // Usciti: si chiede il tempo. Non usciti: si chiedono i giochi fatti e la percentuale si calcola da sola
  function syncScore() {
    const f = scoreForm, failed = f.failed.checked, n = f.games.value;
    f.min.required = f.sec.required = !failed;
    f.games.required = failed;
    $('.js-time', f).hidden = failed;
    $('.js-games', f).hidden = !failed;
    const ok = n !== '' && Number.isInteger(Number(n)) && n >= 0 && n <= C.GIOCHI;
    $('.js-percent', f).textContent = ok ? `${n} su ${C.GIOCHI} = ${percent(Number(n))}%` : `Da 0 a ${C.GIOCHI}: la percentuale si calcola da sola.`;
  }
  scoreForm.games.max = C.GIOCHI;
  scoreForm.failed.addEventListener('change', syncScore);
  scoreForm.games.addEventListener('input', syncScore);
  scoreForm.addEventListener('reset', () => setTimeout(syncScore));
  syncScore();
  scoreForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = scoreForm, err = $('.form-error', f), btn = $('button[type=submit]', f);
    const failed = f.failed.checked;
    const seconds = failed ? 0 : Number(f.min.value || 0) * 60 + Number(f.sec.value || 0);
    if (!f.team.value.trim()) return (err.textContent = 'Scrivi il nome della squadra.');
    if (!failed && seconds <= 0) return (err.textContent = 'Inserisci il tempo.');
    const games = failed ? Number(f.games.value) : null;
    if (failed && (f.games.value === '' || !Number.isInteger(games) || games < 0 || games > C.GIOCHI)) return (err.textContent = `Scrivi quanti giochi hanno fatto, da 0 a ${C.GIOCHI}.`);
    btn.disabled = true; err.textContent = '';
    try {
      const res = await apiPost({ action: 'score', pin: staffPin, team: f.team.value.trim(), seconds, hints: Number(f.hints.value || 0), failed, games });
      if (!res.ok) { err.textContent = res.error === 'pin' ? 'PIN non valido.' : 'Non salvato, riprova.'; return; }
      if (failed && res.games == null) { // backend non ancora aggiornato: la riga c'è, i giochi no
        err.textContent = 'Squadra salvata, ma senza percentuale: va aggiornato Code.gs. Non inserirla di nuovo.';
        f.reset(); refresh(); return;
      }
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
