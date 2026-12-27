// =====================================================================
//  CONFIGURAZIONE DEL SITO  –  è l'unico file da modificare
// =====================================================================
window.ESCAPE_CONFIG = {
  // Incolla qui l'URL della "App web" di Google Apps Script (vedi LEGGIMI.md).
  // Finché resta vuoto il sito funziona in MODALITÀ DEMO: le prenotazioni
  // restano solo nel browser di chi le fa (utile per provarlo).
  API_URL: 'https://script.google.com/macros/s/AKfycbycrpYO-2j970aSMfP-YNw-NGgrbR64kytxVGDPhuh4K8EkEMC6_q3tHWjhvTBvCQeYCg/exec',

  // Giorni e fasce orarie (devono essere uguali a quelli in backend/Code.gs)
  DAYS: ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31'],
  // Fasce di tutti i giorni (ognuna dura 1 ora e mezza)
  SLOTS: ['11:00', '15:00', '16:30', '18:00', '19:30', '21:00', '22:30'],
  // Giorni con fasce diverse dal solito: per questi valgono SOLO le fasce indicate
  DAY_SLOTS: { '2026-12-31': ['09:30', '11:00'] },

  // Giocatori per squadra (numero fisso)
  PLAYERS: 5,

  // Giochi totali dell'escape room (uguale a GAMES in backend/Code.gs): serve per la percentuale di chi non esce
  GIOCHI: 15,

  LUOGO: 'Società Operaia, Salemi',

  CONTATTI: [
    { nome: 'Emanuele', telefono: '3893415009' },
    { nome: 'Vito', telefono: '3248080225' },
  ],
};
