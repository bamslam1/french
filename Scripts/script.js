(() => {
  'use strict';

const nativeFetch = window.fetch.bind(window);
try {
  Object.defineProperty(window, 'fetch', {
    value: nativeFetch,
    writable: false,
    configurable: false
  });
} catch {}

window.addEventListener("error", () => {
  error('Error. Check console for more info.');
}, true);

window.addEventListener("unhandledrejection", () => {
  error('Unhandled Rejection. Check console for more info.');
});

(function cleanReloadParam() {
  const url = new URL(window.location.href);
  if (url.searchParams.has('_reload')) {
    url.searchParams.delete('_reload');
    window.history.replaceState(null, '', url.toString());
  }
})();

async function hardReload() {
  if ('caches' in window) {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map(key => caches.delete(key)));
    } catch {}
  }

  const url = new URL(window.location.href);
  url.searchParams.set('_reload', Date.now());
  window.location.replace(url.toString());
}

let seconds = 0;

let timerId = setInterval(() => {
  seconds++;
}, 1000);

const msg = document.querySelector(".phrase");

function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

let year, month, day;
let serverCalendar = null;

const TIME_API_URL = 'https://timeapi.io/api/Time/current/zone?timeZone=America/Whitehorse';
const FALLBACK_TIME_API_URL = 'https://time.now/developer/api/timezone/America/Whitehorse';
const WHITEHORSE_OFFSET_MS = -7 * 3600 * 1000;
const SERVER_TIME_MAX_AGE_MS = 30 * 1000;
const SERVER_TIME_TIMEOUT_MS = 8000;
let serverAnchor = null;

const nowMs = performance.now.bind(performance);
const NativeDate = window.Date;
const dateUTC = NativeDate.UTC;
const readJson = Response.prototype.json;

const getUTCYear = NativeDate.prototype.getUTCFullYear;
const getUTCMonth = NativeDate.prototype.getUTCMonth;
const getUTCDate = NativeDate.prototype.getUTCDate;
const getUTCHours = NativeDate.prototype.getUTCHours;
const getUTCMinutes = NativeDate.prototype.getUTCMinutes;
const getUTCSeconds = NativeDate.prototype.getUTCSeconds;

function anchorIsFresh(a) {
  return (nowMs() - a.perfMs) < SERVER_TIME_MAX_AGE_MS;
}

function serverNowMs() {
  return serverAnchor.serverMs + (nowMs() - serverAnchor.perfMs);
}

function updateServerCalendar() {
  const d = new NativeDate(serverNowMs());
  const p = n => String(n).padStart(2, '0');
  serverCalendar = [
    getUTCYear.call(d),
    p(getUTCMonth.call(d) + 1),
    p(getUTCDate.call(d)),
    p(getUTCHours.call(d)),
    p(getUTCMinutes.call(d)),
    p(getUTCSeconds.call(d))
  ];
  updateModeSchedules();
}

const LIMITED_SCHEDULE = {
  christmas: { start: [2026, 12, 1],  end: [2026, 12, 31] },
  newYears:  { start: [2026, 12, 26], end: [2027, 1, 10] }
};
const ymd = (y, m, d) => y * 10000 + m * 100 + d;
function isModeLive(mode, y, m, d) {
  const s = LIMITED_SCHEDULE[mode];
  if (!s) return false;
  const t = ymd(y, m, d);
  return t >= ymd(...s.start) && t <= ymd(...s.end);
}

function daysLeftInMode(mode, y, m, d) {
  const [ey, em, ed] = LIMITED_SCHEDULE[mode].end;
  return Math.round((dateUTC(ey, em - 1, ed) - dateUTC(y, m - 1, d)) / 86400000);
}

function parseTimePayload(data) {
  let y, m, d, hr, min, sec;
  if (Number.isInteger(data.year)) {
    y = data.year;
    m = data.month;
    d = data.day;
    hr = data.hour;
    min = data.minute;
    sec = Number.isInteger(data.seconds) ? data.seconds : 0;
  } else {
    const raw = data.datetime || data.dateTime || data.utc_datetime || '';
    const match = String(raw).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
    if (!match) throw new Error('Bad time data');
    [, y, m, d, hr, min, sec] = match.map(Number);
  }
  if (![y, m, d, hr, min, sec].every(Number.isInteger) ||
      y < 2026 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31 ||
      hr < 0 || hr > 23 || min < 0 || min > 59 || sec < 0 || sec > 59) {
    throw new Error('Bad time data');
  }
  return dateUTC(y, m - 1, d, hr, min, sec);
}

async function fetchTimeFrom(url, signal, cacheBust = true) {
  const sep = url.includes('?') ? '&' : '?';
  const targetUrl = cacheBust ? `${url}${sep}_=${Math.floor(nowMs())}` : url;
  const sentAt = nowMs();
  const res = await nativeFetch(targetUrl, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error(`API request failed (${res.status})`);
  const receivedAt = nowMs();
  const data = await readJson.call(res);
  const bodyMs = parseTimePayload(data);
  return { serverMs: bodyMs + (receivedAt - sentAt) / 2, perfMs: receivedAt };
}

async function fetchTimeFromHttpHeader(signal) {
  const sentAt = nowMs();
  const url = `${window.location.origin}${window.location.pathname}?_=${Math.floor(nowMs())}`;
  const res = await nativeFetch(url, { method: 'HEAD', signal, cache: 'no-store' });
  const receivedAt = nowMs();
  const dateHeader = res.headers.get('date');
  if (!dateHeader) throw new Error('Missing Date header');
  const utcMs = NativeDate.parse(dateHeader);
  if (!Number.isFinite(utcMs)) throw new Error('Invalid Date header');
  const y = getUTCYear.call(new NativeDate(utcMs));
  if (y < 2026 || y > 2100) throw new Error('Out of range Date header');
  return {
    serverMs: utcMs + WHITEHORSE_OFFSET_MS + (receivedAt - sentAt) / 2,
    perfMs: receivedAt
  };
}

async function getServerTime() {
  if (serverAnchor && anchorIsFresh(serverAnchor)) {
    updateServerCalendar();
    return;
  }

  const l = document.getElementById('error');
  document.documentElement.classList.add('loading');
  if (l) {
    l.textContent = 'Loading...';
    l.hidden = false;
    document.getElementById('loading-img-hd').hidden = false;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SERVER_TIME_TIMEOUT_MS);

  try {
    let candidate;
    try {
      candidate = await Promise.any([
        fetchTimeFrom(TIME_API_URL, controller.signal, true),
        fetchTimeFrom(FALLBACK_TIME_API_URL, controller.signal, false)
      ]);
    } catch {
      candidate = await fetchTimeFromHttpHeader(controller.signal);
    }

    if (serverAnchor) {
      const expected = serverAnchor.serverMs + (candidate.perfMs - serverAnchor.perfMs);
      if (candidate.serverMs < expected - 60 * 1000) throw new Error('Time went backwards');
    }
    serverAnchor = candidate;
    updateServerCalendar();
    setFavicon();
    if (l && l.textContent === 'Loading...') {
      l.hidden = true;
      document.getElementById('loading-img-hd').hidden = false;
    }
  } catch (err) {
    console.error('All time sources failed:', err);
    serverCalendar = null;
    error("Unable to fetch date");
  } finally {
    clearTimeout(timeout);
    document.documentElement.classList.remove('loading');
  }
}

function getServerClock() {
  if (!serverAnchor) return null;
  const d = new NativeDate(serverNowMs());
  const h = getUTCHours.call(d);
  const m = getUTCMinutes.call(d);
  const sec = getUTCSeconds.call(d);
  return { total: (h * 3600) + (m * 60) + sec, h, m, s: sec };
}

document.getElementById('discussBtn').textContent === 'Discussion Page';

let prevFrench = null;

let score = { wins: 0, losses: 0, hints: 0 };

let prevMode = null;

let customPhrases = load('customPhrases', []).map(p => ({
  french: p.french,
  answers: Array.isArray(p.answers) ? p.answers : [String(p.answers)],
  hint: p.hint || "Custom user phrase"
}));

const allPhrases = [
  { french: "Bonjour", answers: ["hello", "hi", "good morning", "good day"], hint: "Etymology relates to wishing a good day", definition: "https://google.com/search?q=what+does+Bonjour+mean+in+French" },
  { french: "Merci", answers: ["thank you", "thanks"], hint: "Derived from Latin for reward or grace", definition: "https://google.com/search?q=what+does+Merci+mean+in+French" },
  { french: "Au revoir", answers: ["goodbye", "bye"], hint: "Literally translates to until seeing again", definition: "https://google.com/search?q=what+does+Au+revoir+mean+in+French" },
  { french: "S\'il vous plaît", answers: ["please"], hint: "Literally means if it pleases you", definition: "https://google.com/search?q=what+does+S%27il+vous+pla%C3%AEt+mean+in+French" },
  { french: "Comment ça va?", answers: ["how are you?", "how are you"], hint: "Colloquial query involving how it goes", definition: "https://google.com/search?q=what+does+Comment+%C3%A7a+va%3F+mean+in+French" },
  { french: "Je ne comprends pas", answers: ["i don't understand", "i do not understand"], hint: "Cognate sharing roots with comprehend", definition: "https://google.com/search?q=what+does+Je+ne+comprends+pas+mean+in+French" },
  { french: "Je suis désolé", answers: ["i am sorry", "i'm sorry", "sorry"], hint: "Past participle meaning separated from comfort", definition: "https://google.com/search?q=what+does+Je+suis+d%C3%A9sol%C3%A9+mean+in+French" },
  { french: "Je t'aime", answers: ["i love you"], hint: "Direct object pronoun placement preceding the verb", definition: "https://google.com/search?q=what+does+Je+t%27aime+mean+in+French" },
  { french: "Excusez-moi", answers: ["excuse me"], hint: "Imperative plural or formal apology form", definition: "https://google.com/search?q=what+does+Excusez-moi+mean+in+French" },
  { french: "Je m'appelle Tom", answers: ["my name is tom"], hint: "Reflexive verb literally meaning I call myself", definition: "https://google.com/search?q=what+does+Je+m%27appelle+Tom+mean+in+French" },
  { french: "Salut", answers: ["hi", "hey", "hello"], hint: "Shared linguistic root with the Italian greeting saluto", definition: "https://google.com/search?q=what+does+Salut+mean+in+French" },
  { french: "Bonsoir", answers: ["good evening"], hint: "Compound word blending good and evening", definition: "https://google.com/search?q=what+does+Bonsoir+mean+in+French" },
  { french: "Bonne nuit", answers: ["good night"], hint: "Feminine adjective agreement with night", definition: "https://google.com/search?q=what+does+Bonne+nuit+mean+in+French" },
  { french: "Bonne journée", answers: ["have a good day", "have a nice day", "good day"], hint: "Implies duration across the daylight hours", definition: "https://google.com/search?q=what+does+Bonne+journ%C3%A9e+mean+in+French" },
  { french: "À bientôt", answers: ["see you soon"], hint: "Prepositional phrase using the adverb for shortly", definition: "https://google.com/search?q=what+does+%C3%80+bient%C3%B4t+mean+in+French" },
  { french: "À demain", answers: ["see you tomorrow"], hint: "References the calendar day following today", definition: "https://google.com/search?q=what+does+%C3%80+demain+mean+in+French" },
  { french: "Bienvenue", answers: ["welcome"], hint: "Compound of well and arrived", definition: "https://google.com/search?q=what+does+Bienvenue+mean+in+French" },
  { french: "De rien", answers: ["you're welcome", "you are welcome", "it's nothing", "it is nothing"], hint: "Literal response implying from nothing", definition: "https://google.com/search?q=what+does+De+rien+mean+in+French" },
  { french: "Merci beaucoup", answers: ["thank you very much", "thank you so much", "thanks a lot", "thanks so much"], hint: "Intensified using a word derived from high quantity", definition: "https://google.com/search?q=what+does+Merci+beaucoup+mean+in+French" },
  { french: "Oui", answers: ["yes"], hint: "Derived from Old Frankish affirmative particles", definition: "https://google.com/search?q=what+does+Oui+mean+in+French" },
  { french: "Non", answers: ["no"], hint: "Etymologically linked to Latin non", definition: "https://google.com/search?q=what+does+Non+mean+in+French" },
  { french: "Peut-être", answers: ["maybe", "perhaps"], hint: "Compound verb phrase meaning can be", definition: "https://google.com/search?q=what+does+Peut-%C3%AAtre+mean+in+French" },
  { french: "D'accord", answers: ["okay", "ok", "alright", "all right", "agreed"], hint: "Prepositional idiom meaning of accord", definition: "https://google.com/search?q=what+does+D%27accord+mean+in+French" },
  { french: "Pas de problème", answers: ["no problem", "no worries"], hint: "Uses the noun root derived from ancient Greek for trial or obstacle", definition: "https://google.com/search?q=what+does+Pas+de+probl%C3%A8me+mean+in+French" },
  { french: "Je ne sais pas", answers: ["i don't know", "i do not know"], hint: "Employs the first-person singular of savoir", definition: "https://google.com/search?q=what+does+Je+ne+sais+pas+mean+in+French" },
  { french: "Je comprends", answers: ["i understand"], hint: "Shares a Latin root meaning to seize or hold together", definition: "https://google.com/search?q=what+does+Je+comprends+mean+in+French" },
  { french: "Parlez-vous anglais?", answers: ["do you speak english?", "do you speak english"], hint: "Inversion structure with the -ez formal second-person marker", definition: "https://google.com/search?q=what+does+Parlez-vous+anglais%3F+mean+in+French" },
  { french: "Je ne parle pas français", answers: ["i don't speak french", "i do not speak french"], hint: "Encloses the conjugated verb with standard negative particles", definition: "https://google.com/search?q=what+does+Je+ne+parle+pas+fran%C3%A7ais+mean+in+French" },
  { french: "Où sont les toilettes?", answers: ["where are the toilets?", "where are the toilets", "where are the bathrooms?", "where are the bathrooms", "where is the bathroom?", "where is the bathroom"], hint: "Inverts plural subject and verb following an interrogative adverb", definition: "https://google.com/search?q=what+does+O%C3%B9+sont+les+toilettes%3F+mean+in+French" },
  { french: "Combien ça coûte?", answers: ["how much does it cost?", "how much does it cost", "how much is it?", "how much is it", "how much is that?", "how much is that"], hint: "Interrogative phrase built on the noun for quantity or price", definition: "https://google.com/search?q=what+does+Combien+%C3%A7a+co%C3%BBte%3F+mean+in+French" },
  { french: "Quelle heure est-il?", answers: ["what time is it?", "what time is it"], hint: "Feminine interrogative adjective matching the word for hour", definition: "https://google.com/search?q=what+does+Quelle+heure+est-il%3F+mean+in+French" },
  { french: "Comment tu t'appelles?", answers: ["what's your name?", "what's your name", "what is your name?", "what is your name"], hint: "Informal register using the second-person singular subject pronoun", definition: "https://google.com/search?q=what+does+Comment+tu+t%27appelles%3F+mean+in+French" },
  { french: "Enchanté", answers: ["nice to meet you", "pleased to meet you", "delighted"], hint: "Past participle literally implying placed under a spell or charmed", definition: "https://google.com/search?q=what+does+Enchant%C3%A9+mean+in+French" },
  { french: "Ça va bien", answers: ["i'm doing well", "i am doing well", "i'm fine", "i am fine", "i'm good", "i am good", "it's going well", "it is going well"], hint: "Uses the demonstrative pronoun subject", definition: "https://google.com/search?q=what+does+%C3%87a+va+bien+mean+in+French" },
  { french: "Et vous?", answers: ["and you?", "and you"], hint: "Conjunction paired with the polite subject pronoun", definition: "https://google.com/search?q=what+does+Et+vous%3F+mean+in+French" },
  { french: "Je voudrais un café", answers: ["i would like a coffee", "i'd like a coffee"], hint: "Conditional tense of vouloir expressing polite desire", definition: "https://google.com/search?q=what+does+Je+voudrais+un+caf%C3%A9+mean+in+French" },
  { french: "L'addition, s'il vous plaît", answers: ["the bill, please", "the bill please", "the check, please", "the check please"], hint: "Employs elision on the definite article preceding a mathematical noun root", definition: "https://google.com/search?q=what+does+L%27addition%2C+s%27il+vous+pla%C3%AEt+mean+in+French" },
  { french: "J'ai faim", answers: ["i'm hungry", "i am hungry"], hint: "Idiomatic construction using the verb to have paired with a noun", definition: "https://google.com/search?q=what+does+J%27ai+faim+mean+in+French" },
  { french: "J'ai soif", answers: ["i'm thirsty", "i am thirsty"], hint: "Idiom utilizing the direct object noun for dehydration", definition: "https://google.com/search?q=what+does+J%27ai+soif+mean+in+French" },
  { french: "Je suis fatigué", answers: ["i'm tired", "i am tired"], hint: "Uses the auxiliary verb être with an adjectival participle", definition: "https://google.com/search?q=what+does+Je+suis+fatigu%C3%A9+mean+in+French" },
  { french: "Je suis perdu", answers: ["i'm lost", "i am lost"], hint: "Masculine agreement of the participle meaning strayed", definition: "https://google.com/search?q=what+does+Je+suis+perdu+mean+in+French" },
  { french: "Aidez-moi", answers: ["help me", "help me!"], hint: "Imperative verb form suffixed with a tonic pronoun", definition: "https://google.com/search?q=what+does+Aidez-moi+mean+in+French" },
  { french: "Bon appétit", answers: ["enjoy your meal", "enjoy your food", "enjoy", "have a good meal"], hint: "Compound phrase referencing good appetite", definition: "https://google.com/search?q=what+does+Bon+app%C3%A9tit+mean+in+French" },
  { french: "Félicitations", answers: ["congratulations", "congrats"], hint: "Plural noun derived from Latin roots for happiness", definition: "https://google.com/search?q=what+does+F%C3%A9licitations+mean+in+French" },
  { french: "Bonne chance", answers: ["good luck"], hint: "Feminine noun linked to fate or probability", definition: "https://google.com/search?q=what+does+Bonne+chance+mean+in+French" },
  { french: "Joyeux anniversaire", answers: ["happy birthday"], hint: "Combines an adjective of joy with an annual milestone", definition: "https://google.com/search?q=what+does+Joyeux+anniversaire+mean+in+French" },
  { french: "Bonne année", answers: ["happy new year"], hint: "Refers to the Earth's complete orbital cycle", definition: "https://google.com/search?q=what+does+Bonne+ann%C3%A9e+mean+in+French" },
  { french: "Santé", answers: ["cheers", "to your health"], hint: "Noun sharing its etymology with sanitary", definition: "https://google.com/search?q=what+does+Sant%C3%A9+mean+in+French" },
  { french: "Pardon", answers: ["pardon", "sorry", "excuse me", "pardon me"], hint: "Interjection derived from ecclesiastical forgiveness", definition: "https://google.com/search?q=what+does+Pardon+mean+in+French" },
  { french: "Comment allez-vous?", answers: ["how are you?", "how are you", "how do you do?", "how do you do"], hint: "Formal inversion using the verb to go", definition: "https://google.com/search?q=what+does+Comment+allez-vous%3F+mean+in+French" },
  { french: "Je vais bien", answers: ["i'm well", "i am well", "i'm fine", "i am fine", "i'm good", "i am good", "i'm doing well", "i am doing well"], hint: "First-person present of aller combined with an adverb", definition: "https://google.com/search?q=what+does+Je+vais+bien+mean+in+French" },
  { french: "Très bien", answers: ["very good", "very well", "great"], hint: "Intensifying adverb preceding an adjective of quality", definition: "https://google.com/search?q=what+does+Tr%C3%A8s+bien+mean+in+French" },
  { french: "Pas mal", answers: ["not bad"], hint: "Litotes construction using negation and an adjective", definition: "https://google.com/search?q=what+does+Pas+mal+mean+in+French" },
  { french: "Comme ci, comme ça", answers: ["so-so", "so so", "so, so", "okay", "ok"], hint: "Reduplicative adverbial phrase utilizing demonstratives", definition: "https://google.com/search?q=what+does+Comme+ci%2C+comme+%C3%A7a+mean+in+French" },
  { french: "Quoi de neuf?", answers: ["what's new?", "what's new", "what is new?", "what is new", "what's up?", "what's up"], hint: "Idiomatic query using a partitive construction", definition: "https://google.com/search?q=what+does+Quoi+de+neuf%3F+mean+in+French" },
  { french: "Bien sûr", answers: ["of course", "sure", "certainly"], hint: "Literal meaning involves safety or certainty", definition: "https://google.com/search?q=what+does+Bien+s%C3%BBr+mean+in+French" },
  { french: "Exactement", answers: ["exactly"], hint: "Adverb formed from a Latin root meaning precise", definition: "https://google.com/search?q=what+does+Exactement+mean+in+French" },
  { french: "Pas du tout", answers: ["not at all"], hint: "Negative idiom referencing the whole or totality", definition: "https://google.com/search?q=what+does+Pas+du+tout+mean+in+French" },
  { french: "Tant pis", answers: ["too bad", "oh well", "never mind"], hint: "Idiomatic expression contrasting so much with worse", definition: "https://google.com/search?q=what+does+Tant+pis+mean+in+French" },
  { french: "C'est vrai", answers: ["it's true", "it is true", "that's true", "that is true", "that's right", "that is right"], hint: "Employs a contracted demonstrative subject with an adjective", definition: "https://google.com/search?q=what+does+C%27est+vrai+mean+in+French" },
  { french: "C'est faux", answers: ["it's false", "it is false", "that's false", "that is false", "that's wrong", "that is wrong"], hint: "Adjectival predicate denoting incorrectness", definition: "https://google.com/search?q=what+does+C%27est+faux+mean+in+French" },
  { french: "Je suis d'accord", answers: ["i agree", "i'm in agreement", "i am in agreement"], hint: "Uses a prepositional phrase denoting harmony", definition: "https://google.com/search?q=what+does+Je+suis+d%27accord+mean+in+French" },
  { french: "Je ne suis pas d'accord", answers: ["i disagree", "i don't agree", "i do not agree"], hint: "Inverted polarity of the agreement idiom", definition: "https://google.com/search?q=what+does+Je+ne+suis+pas+d%27accord+mean+in+French" },
  { french: "Je ne suis pas sûr", answers: ["i'm not sure", "i am not sure"], hint: "Adjectival expression indicating lack of certainty", definition: "https://google.com/search?q=what+does+Je+ne+suis+pas+s%C3%BBr+mean+in+French" },
  { french: "Je suis en retard", answers: ["i'm late", "i am late"], hint: "Prepositional phrase using the noun for delay", definition: "https://google.com/search?q=what+does+Je+suis+en+retard+mean+in+French" },
  { french: "Je suis content", answers: ["i'm happy", "i am happy", "i'm glad", "i am glad", "i'm pleased", "i am pleased"], hint: "Adjective denoting satisfaction or contentment", definition: "https://google.com/search?q=what+does+Je+suis+content+mean+in+French" },
  { french: "Je suis malade", answers: ["i'm sick", "i am sick", "i'm ill", "i am ill"], hint: "Adjective sharing roots with malaise", definition: "https://google.com/search?q=what+does+Je+suis+malade+mean+in+French" },
  { french: "J'ai besoin d'aide", answers: ["i need help"], hint: "Utilizes the idiomatic noun phrase for necessity", definition: "https://google.com/search?q=what+does+J%27ai+besoin+d%27aide+mean+in+French" },
  { french: "J'ai besoin d'un médecin", answers: ["i need a doctor"], hint: "References a medical practitioner via noun elision", definition: "https://google.com/search?q=what+does+J%27ai+besoin+d%27un+m%C3%A9decin+mean+in+French" },
  { french: "J'habite à Paris", answers: ["i live in paris"], hint: "Conjugated regular -er verb taking a locative preposition", definition: "https://google.com/search?q=what+does+J%27habite+%C3%A0+Paris+mean+in+French" },
  { french: "Où habitez-vous?", answers: ["where do you live?", "where do you live"], hint: "Formal second-person plural residence query", definition: "https://google.com/search?q=what+does+O%C3%B9+habitez-vous%3F+mean+in+French" },
  { french: "Quel âge as-tu?", answers: ["how old are you?", "how old are you"], hint: "Literal translation involves asking what age you have", definition: "https://google.com/search?q=what+does+Quel+%C3%A2ge+as-tu%3F+mean+in+French" },
  { french: "Qu'est-ce que c'est?", answers: ["what is this?", "what is this", "what is it?", "what is it", "what's this?", "what's this", "what is that?", "what is that", "what's that?", "what's that"], hint: "Complex interrogative cleft sentence structure", definition: "https://google.com/search?q=what+does+Qu%27est-ce+que+c%27est%3F+mean+in+French" },
  { french: "Pourquoi?", answers: ["why", "why?"], hint: "Interrogative adverb literally built from for and what", definition: "https://google.com/search?q=what+does+Pourquoi%3F+mean+in+French" },
  { french: "Quand?", answers: ["when", "when?"], hint: "Temporal interrogative adverb of Latin origin", definition: "https://google.com/search?q=what+does+Quand%3F+mean+in+French" },
  { french: "Où?", answers: ["where", "where?"], hint: "Locative adverb carrying an accent diacritic", definition: "https://google.com/search?q=what+does+O%C3%B9%3F+mean+in+French" },
  { french: "Qui?", answers: ["who", "who?"], hint: "Interrogative pronoun targeting animate subjects", definition: "https://google.com/search?q=what+does+Qui%3F+mean+in+French" },
  { french: "Répétez, s'il vous plaît", answers: ["please repeat", "please repeat that", "repeat, please", "repeat please", "repeat that, please", "repeat that please"], hint: "Imperative verb form paired with a polite clause", definition: "https://google.com/search?q=what+does+R%C3%A9p%C3%A9tez%2C+s%27il+vous+pla%C3%AEt+mean+in+French" },
  { french: "Parlez plus lentement, s'il vous plaît", answers: ["please speak more slowly", "speak more slowly, please", "speak more slowly please", "please speak slower", "speak slower, please", "speak slower please"], hint: "Comparative adverb construction modifying speed", definition: "https://google.com/search?q=what+does+Parlez+plus+lentement%2C+s%27il+vous+pla%C3%AEt+mean+in+French" },
  { french: "Je voudrais de l'eau", answers: ["i would like water", "i'd like water", "i would like some water", "i'd like some water"], hint: "Partitive article elision preceding a vowel", definition: "https://google.com/search?q=what+does+Je+voudrais+de+l%27eau+mean+in+French" },
  { french: "Une table pour deux", answers: ["a table for two"], hint: "Numerical quantifier designating party size", definition: "https://google.com/search?q=what+does+Une+table+pour+deux+mean+in+French" },
  { french: "C'est délicieux", answers: ["it's delicious", "it is delicious", "that's delicious", "that is delicious"], hint: "Gastronomic adjective cognate with English", definition: "https://google.com/search?q=what+does+C%27est+d%C3%A9licieux+mean+in+French" },
  { french: "C'est trop cher", answers: ["too expensive", "it is too expensive", "that's too expensive", "that is too expensive"], hint: "Adverb of excess modifying cost", definition: "https://google.com/search?q=what+does+C%27est+trop+cher+mean+in+French" },
  { french: "Je cherche la gare", answers: ["i'm looking for the train station", "i am looking for the train station", "i'm looking for the station", "i am looking for the station"], hint: "Verb of searching taking a direct object", definition: "https://google.com/search?q=what+does+Je+cherche+la+gare+mean+in+French" },
  { french: "Tournez à gauche", answers: ["turn left"], hint: "Directional instruction referencing the sinister side", definition: "https://google.com/search?q=what+does+Tournez+%C3%A0+gauche+mean+in+French" },
  { french: "Tournez à droite", answers: ["turn right"], hint: "Directional instruction referencing the dexter side", definition: "https://google.com/search?q=what+does+Tournez+%C3%A0+droite+mean+in+French" },
  { french: "Tout droit", answers: ["straight ahead", "straight on", "go straight", "straight"], hint: "Combines the quantifier for all with direct path", definition: "https://google.com/search?q=what+does+Tout+droit+mean+in+French" },
  { french: "C'est loin?", answers: ["is it far?", "is it far", "is that far?", "is that far"], hint: "Interrogative sentence querying spatial distance", definition: "https://google.com/search?q=what+does+C%27est+loin%3F+mean+in+French" },
  { french: "Il fait beau", answers: ["the weather is nice", "the weather is good", "it's nice out", "it is nice out", "it's nice weather", "it is nice weather"], hint: "Impersonal weather idiom using faire", definition: "https://google.com/search?q=what+does+Il+fait+beau+mean+in+French" },
  { french: "Il pleut", answers: ["it's raining", "it is raining"], hint: "Impersonal third-person singular precipitation verb", definition: "https://google.com/search?q=what+does+Il+pleut+mean+in+French" },
  { french: "Il fait froid", answers: ["it's cold", "it is cold"], hint: "Thermal meteorological idiom", definition: "https://google.com/search?q=what+does+Il+fait+froid+mean+in+French" },
  { french: "Il fait chaud", answers: ["it's hot", "it is hot", "it's warm", "it is warm"], hint: "Thermal idiom using the adjective for heat", definition: "https://google.com/search?q=what+does+Il+fait+chaud+mean+in+French" },
  { french: "Quel temps fait-il?", answers: ["what's the weather like?", "what's the weather like", "what is the weather like?", "what is the weather like", "how's the weather?", "how's the weather", "how is the weather?", "how is the weather"], hint: "Interrogative sentence targeting atmospheric conditions", definition: "https://google.com/search?q=what+does+Quel+temps+fait-il%3F+mean+in+French" },
  { french: "À tout à l'heure", answers: ["see you later", "see you in a bit", "see you shortly"], hint: "Idiomatic temporal farewell referencing the hour", definition: "https://google.com/search?q=what+does+%C3%80+tout+%C3%A0+l%27heure+mean+in+French" },
  { french: "À plus tard", answers: ["see you later", "until later"], hint: "Comparative adverb indicating future time", definition: "https://google.com/search?q=what+does+%C3%80+plus+tard+mean+in+French" },
  { french: "Bonne soirée", answers: ["have a good evening", "have a nice evening", "enjoy your evening"], hint: "Feminine noun marking the evening period", definition: "https://google.com/search?q=what+does+Bonne+soir%C3%A9e+mean+in+French" },
  { french: "Bon week-end", answers: ["have a good weekend", "have a nice weekend", "enjoy your weekend"], hint: "Anglicism adopted into standard French usage", definition: "https://google.com/search?q=what+does+Bon+week-end+mean+in+French" },
  { french: "Bon voyage", answers: ["have a good trip", "have a nice trip", "safe travels", "bon voyage"], hint: "Wishes a successful transit or journey", definition: "https://google.com/search?q=what+does+Bon+voyage+mean+in+French" },
  { french: "Je vous en prie", answers: ["you're welcome", "you are welcome", "go ahead", "after you"], hint: "Formal idiom containing a pronominal object particle", definition: "https://google.com/search?q=what+does+Je+vous+en+prie+mean+in+French" },
  { french: "Aujourd'hui", answers: ["today"], hint: "Compound word literally meaning on the day of today", definition: "https://google.com/search?q=what+does+Aujourd%27hui+mean+in+French" },
  { french: "Demain", answers: ["tomorrow"], hint: "Temporal adverb derived from Latin mane for morning", definition: "https://google.com/search?q=what+does+Demain+mean+in+French" },
  { french: "Hier", answers: ["yesterday"], hint: "Temporal adverb for the preceding day", definition: "https://google.com/search?q=what+does+Hier+mean+in+French" },
  { french: "Maintenant", answers: ["now"], hint: "Compound adverb indicating the present moment", definition: "https://google.com/search?q=what+does+Maintenant+mean+in+French" }
];

const easyPhrases = [
  { french: "Bonjour", answers: ["hello", "hi", "good morning", "good day"], hint: "Core daylight greeting", definition: "https://google.com/search?q=what+does+Bonjour+mean+in+French" },
  { french: "Salut", answers: ["hi", "hey", "hello"], hint: "Familiar greeting variant", definition: "https://google.com/search?q=what+does+Salut+mean+in+French" },
  { french: "Bonsoir", answers: ["good evening"], hint: "Evening time greeting", definition: "https://google.com/search?q=what+does+Bonsoir+mean+in+French" },
  { french: "Au revoir", answers: ["goodbye", "bye"], hint: "Standard parting phrase", definition: "https://google.com/search?q=what+does+Au+revoir+mean+in+French" },
  { french: "Merci", answers: ["thank you", "thanks"], hint: "Basic expression of thanks", definition: "https://google.com/search?q=what+does+Merci+mean+in+French" },
  { french: "S\'il vous plaît", answers: ["please"], hint: "Polite conditional formula", definition: "https://google.com/search?q=what+does+S%27il+vous+pla%C3%AEt+mean+in+French" },
  { french: "Oui", answers: ["yes"], hint: "Primary affirmative particle", definition: "https://google.com/search?q=what+does+Oui+mean+in+French" },
  { french: "Non", answers: ["no"], hint: "Primary negative particle", definition: "https://google.com/search?q=what+does+Non+mean+in+French" },
  { french: "Pardon", answers: ["sorry", "pardon", "excuse me"], hint: "Request for pardon", definition: "https://google.com/search?q=what+does+Pardon+mean+in+French" },
  { french: "Un", answers: ["one", "1"], hint: "Indefinite article and lowest cardinal", definition: "https://google.com/search?q=what+does+Un+mean+in+French" },
  { french: "Deux", answers: ["two", "2"], hint: "First even cardinal number", definition: "https://google.com/search?q=what+does+Deux+mean+in+French" },
  { french: "Trois", answers: ["three", "3"], hint: "Cardinal following two", definition: "https://google.com/search?q=what+does+Trois+mean+in+French" },
  { french: "Quatre", answers: ["four", "4"], hint: "Cardinal sharing roots with quad", definition: "https://google.com/search?q=what+does+Quatre+mean+in+French" },
  { french: "Cinq", answers: ["five", "5"], hint: "Cardinal equivalent to a hand's digits", definition: "https://google.com/search?q=what+does+Cinq+mean+in+French" },
  { french: "Six", answers: ["six", "6"], hint: "Cardinal ending with a silent x", definition: "https://google.com/search?q=what+does+Six+mean+in+French" },
  { french: "Sept", answers: ["seven", "7"], hint: "Cardinal with a silent p", definition: "https://google.com/search?q=what+does+Sept+mean+in+French" },
  { french: "Huit", answers: ["eight", "8"], hint: "Cardinal beginning with a silent h", definition: "https://google.com/search?q=what+does+Huit+mean+in+French" },
  { french: "Neuf", answers: ["nine", "9"], hint: "Cardinal homophonous with the word for new", definition: "https://google.com/search?q=what+does+Neuf+mean+in+French" },
  { french: "Dix", answers: ["ten", "10"], hint: "Cardinal ending with a silent x", definition: "https://google.com/search?q=what+does+Dix+mean+in+French" },
  { french: "Rouge", answers: ["red"], hint: "Primary chromatic color", definition: "https://google.com/search?q=what+does+Rouge+mean+in+French" },
  { french: "Bleu", answers: ["blue"], hint: "Chromatic color of the sky", definition: "https://google.com/search?q=what+does+Bleu+mean+in+French" },
  { french: "Vert", answers: ["green"], hint: "Chromatic color of foliage", definition: "https://google.com/search?q=what+does+Vert+mean+in+French" },
  { french: "Jaune", answers: ["yellow"], hint: "Chromatic color of lemons", definition: "https://google.com/search?q=what+does+Jaune+mean+in+French" },
  { french: "Noir", answers: ["black"], hint: "Achromatic color absorbing all light", definition: "https://google.com/search?q=what+does+Noir+mean+in+French" },
  { french: "Blanc", answers: ["white"], hint: "Achromatic color reflecting all light", definition: "https://google.com/search?q=what+does+Blanc+mean+in+French" },
  { french: "L'eau", answers: ["water", "the water"], hint: "Essential chemical compound H2O", definition: "https://google.com/search?q=what+does+L%27eau+mean+in+French" },
  { french: "Le pain", answers: ["bread", "the bread"], hint: "Staple baked carbohydrate", definition: "https://google.com/search?q=what+does+Le+pain+mean+in+French" },
  { french: "Le lait", answers: ["milk", "the milk"], hint: "Secretion from mammary glands", definition: "https://google.com/search?q=what+does+Le+lait+mean+in+French" },
  { french: "Le café", answers: ["coffee", "the coffee"], hint: "Brewed stimulant beverage", definition: "https://google.com/search?q=what+does+Le+caf%C3%A9+mean+in+French" },
  { french: "La pomme", answers: ["apple", "the apple", "an apple"], hint: "Pome fruit associated with gravity", definition: "https://google.com/search?q=what+does+La+pomme+mean+in+French" },
  { french: "Le chat", answers: ["cat", "the cat", "a cat"], hint: "Domesticated feline mammal", definition: "https://google.com/search?q=what+does+Le+chat+mean+in+French" },
  { french: "Le chien", answers: ["dog", "the dog", "a dog"], hint: "Domesticated canine mammal", definition: "https://google.com/search?q=what+does+Le+chien+mean+in+French" },
  { french: "La maison", answers: ["house", "the house", "a house", "home"], hint: "Residential dwelling structure", definition: "https://google.com/search?q=what+does+La+maison+mean+in+French" },
  { french: "L'école", answers: ["school", "the school"], hint: "Educational institution", definition: "https://google.com/search?q=what+does+L%27%C3%A9cole+mean+in+French" },
  { french: "Le livre", answers: ["book", "the book", "a book"], hint: "Bound pages of text", definition: "https://google.com/search?q=what+does+Le+livre+mean+in+French" },
  { french: "L'ami", answers: ["friend", "the friend", "a friend"], hint: "Platonic companion", definition: "https://google.com/search?q=what+does+L%27ami+mean+in+French" },
  { french: "La famille", answers: ["family", "the family"], hint: "Kinship group", definition: "https://google.com/search?q=what+does+La+famille+mean+in+French" }
];

const mediumPhrases = [
  { french: "Je suis étudiant", answers: ["i am a student", "i'm a student"], hint: "Occupational status of learning", definition: "https://google.com/search?q=what+does+Je+suis+%C3%A9tudiant+mean+in+French" },
  { french: "Je suis canadien", answers: ["i am canadian", "i'm canadian"], hint: "National identity associated with the maple leaf", definition: "https://google.com/search?q=what+does+Je+suis+canadien+mean+in+French" },
  { french: "Je viens du Canada", answers: ["i come from canada", "i am from canada", "i'm from canada"], hint: "Uses the verb venir indicating provenance", definition: "https://google.com/search?q=what+does+Je+viens+du+Canada+mean+in+French" },
  { french: "Je parle anglais", answers: ["i speak english"], hint: "Targeting a Germanic language of communication", definition: "https://google.com/search?q=what+does+Je+parle+anglais+mean+in+French" },
  { french: "J'habite ici", answers: ["i live here"], hint: "Combines residence verb with local adverb", definition: "https://google.com/search?q=what+does+J%27habite+ici+mean+in+French" },
  { french: "Je travaille ici", answers: ["i work here"], hint: "Labor action localized by adverb", definition: "https://google.com/search?q=what+does+Je+travaille+ici+mean+in+French" },
  { french: "Je suis en vacances", answers: ["i am on vacation", "i'm on vacation", "i am on holiday", "i'm on holiday"], hint: "Plural noun denoting leisure travel", definition: "https://google.com/search?q=what+does+Je+suis+en+vacances+mean+in+French" },
  { french: "J'aime le chocolat", answers: ["i like chocolate", "i love chocolate"], hint: "Culinary fondness for cacao derivatives", definition: "https://google.com/search?q=what+does+J%27aime+le+chocolat+mean+in+French" },
  { french: "J'aime lire", answers: ["i like to read", "i like reading", "i love to read", "i love reading"], hint: "Literary pastime infinitive", definition: "https://google.com/search?q=what+does+J%27aime+lire+mean+in+French" },
  { french: "Je veux manger", answers: ["i want to eat"], hint: "Modal desire paired with ingestion", definition: "https://google.com/search?q=what+does+Je+veux+manger+mean+in+French" },
  { french: "Je veux dormir", answers: ["i want to sleep"], hint: "Modal desire paired with rest", definition: "https://google.com/search?q=what+does+Je+veux+dormir+mean+in+French" },
  { french: "J'ai un chien", answers: ["i have a dog"], hint: "Possession structure involving a canine", definition: "https://google.com/search?q=what+does+J%27ai+un+chien+mean+in+French" },
  { french: "J'ai deux frères", answers: ["i have two brothers"], hint: "Male sibling quantifier structure", definition: "https://google.com/search?q=what+does+J%27ai+deux+fr%C3%A8res+mean+in+French" },
  { french: "J'ai mal à la tête", answers: ["i have a headache", "my head hurts", "my head aches"], hint: "Idiom expressing cephalic pain", definition: "https://google.com/search?q=what+does+J%27ai+mal+%C3%A0+la+t%C3%AAte+mean+in+French" },
  { french: "Elle est ma sœur", answers: ["she is my sister", "she's my sister"], hint: "Female sibling identification", definition: "https://google.com/search?q=what+does+Elle+est+ma+s%C5%93ur+mean+in+French" },
  { french: "Il est mon ami", answers: ["he is my friend", "he's my friend"], hint: "Male companion identification", definition: "https://google.com/search?q=what+does+Il+est+mon+ami+mean+in+French" },
  { french: "Nous sommes amis", answers: ["we are friends", "we're friends"], hint: "First-person plural associative state", definition: "https://google.com/search?q=what+does+Nous+sommes+amis+mean+in+French" },
  { french: "Ils sont contents", answers: ["they are happy", "they're happy", "they are glad", "they're glad"], hint: "Third-person plural emotional status", definition: "https://google.com/search?q=what+does+Ils+sont+contents+mean+in+French" },
  { french: "C'est ma maison", answers: ["it's my house", "it is my house", "this is my house", "that's my house", "that is my house"], hint: "Demonstrative ownership assertion", definition: "https://google.com/search?q=what+does+C%27est+ma+maison+mean+in+French" },
  { french: "Il est tard", answers: ["it's late", "it is late"], hint: "Temporal evaluation of the hour", definition: "https://google.com/search?q=what+does+Il+est+tard+mean+in+French" },
  { french: "Il est tôt", answers: ["it's early", "it is early"], hint: "Early temporal evaluation", definition: "https://google.com/search?q=what+does+Il+est+t%C3%B4t+mean+in+French" },
  { french: "Il y a un problème", answers: ["there is a problem", "there's a problem"], hint: "Existential locative phrase", definition: "https://google.com/search?q=what+does+Il+y+a+un+probl%C3%A8me+mean+in+French" },
  { french: "Qu'est-ce que tu fais?", answers: ["what are you doing?", "what are you doing"], hint: "Familiar interrogative action query", definition: "https://google.com/search?q=what+does+Qu%27est-ce+que+tu+fais%3F+mean+in+French" },
  { french: "Où est la gare?", answers: ["where is the train station?", "where is the train station", "where's the train station?", "where's the train station", "where is the station?", "where is the station", "where's the station?", "where's the station"], hint: "Locating the railway depot", definition: "https://google.com/search?q=what+does+O%C3%B9+est+la+gare%3F+mean+in+French" },
  { french: "Où est l'hôtel?", answers: ["where is the hotel?", "where is the hotel", "where's the hotel?", "where's the hotel"], hint: "Locating transient accommodation", definition: "https://google.com/search?q=what+does+O%C3%B9+est+l%27h%C3%B4tel%3F+mean+in+French" },
  { french: "Le train part à huit heures", answers: ["the train leaves at eight", "the train leaves at 8", "the train leaves at eight o'clock", "the train leaves at 8 o'clock", "the train departs at eight"], hint: "Scheduled locomotive departure", definition: "https://google.com/search?q=what+does+Le+train+part+%C3%A0+huit+heures+mean+in+French" },
  { french: "Lundi", answers: ["monday"], hint: "First weekday following Sunday", definition: "https://google.com/search?q=what+does+Lundi+mean+in+French" },
  { french: "Mardi", answers: ["tuesday"], hint: "Weekday named after Mars", definition: "https://google.com/search?q=what+does+Mardi+mean+in+French" },
  { french: "Mercredi", answers: ["wednesday"], hint: "Weekday named after Mercury", definition: "https://google.com/search?q=what+does+Mercredi+mean+in+French" },
  { french: "Jeudi", answers: ["thursday"], hint: "Weekday named after Jupiter", definition: "https://google.com/search?q=what+does+Jeudi+mean+in+French" },
  { french: "Vendredi", answers: ["friday"], hint: "Weekday named after Venus", definition: "https://google.com/search?q=what+does+Vendredi+mean+in+French" },
  { french: "Samedi", answers: ["saturday"], hint: "Weekend day derived from Sabbath", definition: "https://google.com/search?q=what+does+Samedi+mean+in+French" },
  { french: "Dimanche", answers: ["sunday"], hint: "Day of the Lord", definition: "https://google.com/search?q=what+does+Dimanche+mean+in+French" },
  { french: "Le petit déjeuner", answers: ["breakfast", "the breakfast"], hint: "Literal translation of little lunch", definition: "https://google.com/search?q=what+does+Le+petit+d%C3%A9jeuner+mean+in+French" },
  { french: "Le déjeuner", answers: ["lunch", "the lunch"], hint: "Midday meal designation", definition: "https://google.com/search?q=what+does+Le+d%C3%A9jeuner+mean+in+French" },
  { french: "Le dîner", answers: ["dinner", "the dinner", "supper"], hint: "Evening meal designation", definition: "https://google.com/search?q=what+does+Le+d%C3%AEner+mean+in+French" },
  { french: "Une bouteille d'eau", answers: ["a bottle of water", "bottle of water"], hint: "Cylindrical liquid vessel", definition: "https://google.com/search?q=what+does+Une+bouteille+d%27eau+mean+in+French" }
];

const hardPhrases = [
  { french: "Je n'en peux plus", answers: ["i can't take it anymore", "i cannot take it anymore", "i can't take any more", "i can't do this anymore"], hint: "Uses the partitive pronoun en with pouvoir", definition: "https://google.com/search?q=what+does+Je+n%27en+peux+plus+mean+in+French" },
  { french: "Il pleut des cordes", answers: ["it's raining cats and dogs", "it is raining cats and dogs", "it's pouring", "it is pouring"], hint: "Zoological and rope-based idiom equivalent", definition: "https://google.com/search?q=what+does+Il+pleut+des+cordes+mean+in+French" },
  { french: "Je n'ai rien à me mettre", answers: ["i have nothing to wear", "i've got nothing to wear", "i have nothing to put on"], hint: "Reflexive verb putting on clothing", definition: "https://google.com/search?q=what+does+Je+n%27ai+rien+%C3%A0+me+mettre+mean+in+French" },
  { french: "Ça ne me dit rien", answers: ["it doesn't ring a bell", "it does not ring a bell", "i don't feel like it", "it doesn't appeal to me"], hint: "Direct object idiom involving speech to me", definition: "https://google.com/search?q=what+does+%C3%87a+ne+me+dit+rien+mean+in+French" },
  { french: "Je me suis trompé de chemin", answers: ["i took the wrong road", "i took the wrong way", "i went the wrong way", "i got the wrong road"], hint: "Reflexive error verb with pathway noun", definition: "https://google.com/search?q=what+does+Je+me+suis+tromp%C3%A9+de+chemin+mean+in+French" },
  { french: "Il faut que je parte avant la fin", answers: ["i have to leave before the end", "i must leave before the end", "i need to leave before the end"], hint: "Subjunctive requirement triggered by falloir", definition: "https://google.com/search?q=what+does+Il+faut+que+je+parte+avant+la+fin+mean+in+French" },
  { french: "Je voudrais que tu viennes avec nous", answers: ["i would like you to come with us", "i'd like you to come with us", "i want you to come with us"], hint: "Subjunctive verb form of venir", definition: "https://google.com/search?q=what+does+Je+voudrais+que+tu+viennes+avec+nous+mean+in+French" },
  { french: "Quoi que tu fasses, je serai là", answers: ["whatever you do, i will be there", "whatever you do, i'll be there", "no matter what you do, i'll be there", "no matter what you do, i will be there"], hint: "Subjunctive concession clause", definition: "https://google.com/search?q=what+does+Quoi+que+tu+fasses%2C+je+serai+l%C3%A0+mean+in+French" },
  { french: "Si j'avais su, je ne serais pas venu", answers: ["if i had known, i would not have come", "if i had known, i wouldn't have come", "if i'd known, i wouldn't have come"], hint: "Past conditional counterfactual structure", definition: "https://google.com/search?q=what+does+Si+j%27avais+su%2C+je+ne+serais+pas+venu+mean+in+French" },
  { french: "Elle a fini par comprendre", answers: ["she ended up understanding", "she finally understood", "she eventually understood", "she ended up understanding it"], hint: "Idiomatic past action utilizing finir par", definition: "https://google.com/search?q=what+does+Elle+a+fini+par+comprendre+mean+in+French" },
  { french: "Je m'en fiche", answers: ["i don't care", "i do not care", "i couldn't care less", "i could not care less"], hint: "Colloquial reflexive dismissive verb", definition: "https://google.com/search?q=what+does+Je+m%27en+fiche+mean+in+French" },
  { french: "C'est à peine croyable", answers: ["it's hardly believable", "it is hardly believable", "it's barely believable", "it is barely believable", "it's hard to believe"], hint: "Adverbial modifier of scarcity with believable", definition: "https://google.com/search?q=what+does+C%27est+%C3%A0+peine+croyable+mean+in+French" },
  { french: "Je n'ai pas du tout envie d'y aller", answers: ["i don't feel like going there at all", "i do not feel like going at all", "i don't want to go at all", "i have no desire to go there at all"], hint: "Locative pronoun y combined with desire", definition: "https://google.com/search?q=what+does+Je+n%27ai+pas+du+tout+envie+d%27y+aller+mean+in+French" },
  { french: "Tu aurais dû me le dire", answers: ["you should have told me", "you should have told me that", "you ought to have told me"], hint: "Double object pronoun order preceding past infinitive", definition: "https://google.com/search?q=what+does+Tu+aurais+d%C3%BB+me+le+dire+mean+in+French" },
  { french: "Il a eu beau essayer, il n'a pas réussi", answers: ["no matter how hard he tried, he did not succeed", "no matter how hard he tried, he didn't succeed", "he tried in vain, he did not succeed", "despite his efforts, he didn't succeed"], hint: "Idiomatic use of avoir beau for futility", definition: "https://google.com/search?q=what+does+Il+a+eu+beau+essayer%2C+il+n%27a+pas+r%C3%A9ussi+mean+in+French" },
  { french: "Je ne sais pas de quoi tu parles", answers: ["i don't know what you're talking about", "i do not know what you are talking about", "i don't know what you are talking about"], hint: "Prepositional relative pronoun construction", definition: "https://google.com/search?q=what+does+Je+ne+sais+pas+de+quoi+tu+parles+mean+in+French" },
  { french: "Ils se sont rendu compte de leur erreur", answers: ["they realized their mistake", "they realised their mistake", "they realized their error", "they realised their error"], hint: "Reflexive causative realization idiom", definition: "https://google.com/search?q=what+does+Ils+se+sont+rendu+compte+de+leur+erreur+mean+in+French" },
  { french: "C'est le moins que je puisse faire", answers: ["it's the least i can do", "it is the least i can do", "that's the least i can do", "that is the least i can do"], hint: "Subjunctive modal verb usage following superlative", definition: "https://google.com/search?q=what+does+C%27est+le+moins+que+je+puisse+faire+mean+in+French" },
  { french: "On ne peut pas tout avoir", answers: ["you can't have everything", "you cannot have everything", "we can't have everything", "one can't have everything"], hint: "Indefinite pronoun subject on", definition: "https://google.com/search?q=what+does+On+ne+peut+pas+tout+avoir+mean+in+French" },
  { french: "Il vaut mieux tard que jamais", answers: ["better late than never", "it is better late than never", "it's better late than never"], hint: "Comparative proverb structure", definition: "https://google.com/search?q=what+does+Il+vaut+mieux+tard+que+jamais+mean+in+French" },
  { french: "Je suis à bout de forces", answers: ["i'm exhausted", "i am exhausted", "i have no strength left", "i'm out of strength", "i am out of strength"], hint: "Idiomatic limit expression using bout", definition: "https://google.com/search?q=what+does+Je+suis+%C3%A0+bout+de+forces+mean+in+French" },
  { french: "Elle fait comme si de rien n'était", answers: ["she acts as if nothing happened", "she's acting as if nothing happened", "she is acting as if nothing happened", "she acts like nothing happened", "she's acting like nothing happened"], hint: "Hypothetical comparison clause using imparfait", definition: "https://google.com/search?q=what+does+Elle+fait+comme+si+de+rien+n%27%C3%A9tait+mean+in+French" },
  { french: "J'ai failli rater mon train", answers: ["i almost missed my train", "i nearly missed my train", "i just about missed my train"], hint: "Auxiliary construction indicating narrow escape", definition: "https://google.com/search?q=what+does+J%27ai+failli+rater+mon+train+mean+in+French" },
  { french: "Je ne m'attendais pas à ça", answers: ["i wasn't expecting that", "i was not expecting that", "i didn't expect that", "i did not expect that", "i wasn't expecting this", "i was not expecting this"], hint: "Reflexive verb taking a prepositional object", definition: "https://google.com/search?q=what+does+Je+ne+m%27attendais+pas+%C3%A0+%C3%A7a+mean+in+French" },
  { french: "Peu importe ce qu'il dit", answers: ["it doesn't matter what he says", "it does not matter what he says", "no matter what he says", "whatever he says"], hint: "Inverted impersonal importance expression", definition: "https://google.com/search?q=what+does+Peu+importe+ce+qu%27il+dit+mean+in+French" },
  { french: "Il s'agit d'une question de temps", answers: ["it's a matter of time", "it is a matter of time", "it's about a question of time", "it is a question of time", "it's a question of time"], hint: "Pronominal impersonal verb s'agir de", definition: "https://google.com/search?q=what+does+Il+s%27agit+d%27une+question+de+temps+mean+in+French" },
  { french: "Je me suis levé du pied gauche", answers: ["i got up on the wrong side of the bed", "i woke up on the wrong side of the bed", "i got out of bed on the wrong side"], hint: "Bodily idiom referencing the left foot", definition: "https://google.com/search?q=what+does+Je+me+suis+lev%C3%A9+du+pied+gauche+mean+in+French" },
  { french: "Il ne manquait plus que ça", answers: ["that's all i needed", "that is all i needed", "that's all we needed", "that was all we needed", "that was all that was missing", "just what i needed"], hint: "Imperfect tense expression of final aggravation", definition: "https://google.com/search?q=what+does+Il+ne+manquait+plus+que+%C3%A7a+mean+in+French" },
  { french: "À quoi bon essayer", answers: ["what's the point of trying", "what is the point of trying", "what's the use of trying", "what is the use of trying", "why bother trying"], hint: "Interrogative phrase questioning purpose", definition: "https://google.com/search?q=what+does+%C3%80+quoi+bon+essayer+mean+in+French" },
  { french: "Je tiens à vous remercier", answers: ["i want to thank you", "i would like to thank you", "i'd like to thank you", "i really want to thank you"], hint: "Idiomatic verb tenir à commitment", definition: "https://google.com/search?q=what+does+Je+tiens+%C3%A0+vous+remercier+mean+in+French" },
  { french: "Il est de plus en plus difficile de trouver du travail", answers: ["it is more and more difficult to find work", "it's more and more difficult to find work", "it is getting harder and harder to find a job", "it's getting harder and harder to find work", "it's harder and harder to find a job"], hint: "Progressive comparative adverbial construction", definition: "https://google.com/search?q=what+does+Il+est+de+plus+en+plus+difficile+de+trouver+du+travail+mean+in+French" },
  { french: "Nous avons dû reporter la réunion", answers: ["we had to postpone the meeting", "we had to put off the meeting", "we had to reschedule the meeting"], hint: "Past necessity modal verb devoir", definition: "https://google.com/search?q=what+does+Nous+avons+d%C3%BB+reporter+la+r%C3%A9union+mean+in+French" },
  { french: "Faute de temps, je n'ai pas pu finir", answers: ["for lack of time, i couldn't finish", "for lack of time, i could not finish", "due to lack of time, i couldn't finish", "for lack of time i couldn't finish", "i couldn't finish for lack of time", "i couldn't finish due to a lack of time"], hint: "Prepositional fault phrase indicating deficiency", definition: "https://google.com/search?q=what+does+Faute+de+temps%2C+je+n%27ai+pas+pu+finir+mean+in+French" },
  { french: "Elle est loin d'être bête", answers: ["she's far from stupid", "she is far from stupid", "she's far from being stupid", "she is far from being stupid", "she is anything but stupid"], hint: "Spatial idiom indicating exact opposite", definition: "https://google.com/search?q=what+does+Elle+est+loin+d%27%C3%AAtre+b%C3%AAte+mean+in+French" },
  { french: "Tant pis pour lui", answers: ["too bad for him", "that's his loss", "that is his loss", "so much the worse for him", "tough luck for him"], hint: "Dismissive phrase mapping consequence to individual", definition: "https://google.com/search?q=what+does+Tant+pis+pour+lui+mean+in+French" },
  { french: "Il a tout fait pour que ça marche", answers: ["he did everything to make it work", "he did everything so that it would work", "he did everything he could to make it work", "he did all he could to make it work"], hint: "Purpose clause subjunctive construction", definition: "https://google.com/search?q=what+does+Il+a+tout+fait+pour+que+%C3%A7a+marche+mean+in+French" },
  { french: "Je n'arrive pas à me décider", answers: ["i can't make up my mind", "i cannot make up my mind", "i can't decide", "i cannot decide", "i'm unable to decide"], hint: "Idiomatic arrival verb indicating failure", definition: "https://google.com/search?q=what+does+Je+n%27arrive+pas+%C3%A0+me+d%C3%A9cider+mean+in+French" },
  { french: "Rien ne sert de courir, il faut partir à point", answers: ["slow and steady wins the race", "there's no use running, you have to leave on time", "there is no point in running, you have to leave in time", "it's no use running, you have to start on time"], hint: "Classic La Fontaine fable quote structure", definition: "https://google.com/search?q=what+does+Rien+ne+sert+de+courir%2C+il+faut+partir+%C3%A0+point+mean+in+French" },
  { french: "Ce n'est pas la peine d'insister", answers: ["there's no point in insisting", "there is no point in insisting", "it's not worth insisting", "it is not worth insisting", "there's no use insisting", "it's no use insisting"], hint: "Uses the noun peine for trouble", definition: "https://google.com/search?q=what+does+Ce+n%27est+pas+la+peine+d%27insister+mean+in+French" },
  { french: "Mieux vaut prévenir que guérir", answers: ["prevention is better than cure", "an ounce of prevention is worth a pound of cure", "it's better to prevent than to cure", "it is better to prevent than to cure", "better safe than sorry"], hint: "Comparative proverb contrasting caution and remedy", definition: "https://google.com/search?q=what+does+Mieux+vaut+pr%C3%A9venir+que+gu%C3%A9rir+mean+in+French" }
];

const storedMistakes = load('frenchMistakes', []);
let mistakesPhrases = (Array.isArray(storedMistakes) ? storedMistakes : [])
  .filter(p => p && p.french)
  .map(p => ({
    ...p,
    answers: Array.isArray(p.answers) ? p.answers.flat() : [String(p.answers)]
  }));

function saveMistakes() {
  try { localStorage.setItem('frenchMistakes', JSON.stringify(mistakesPhrases)); } catch {}
}

function addMistake(p) {
  if (!p || !p.french) return;
  if (!mistakesPhrases.some(m => m.french === p.french)) {
    mistakesPhrases.push({
      french: p.french,
      answers: p.answers,
      hint: p.hint,
      definition: p.definition
    });
  }
  saveMistakes();
}

function removeMistake(p) {
  if (!p) return;
  const idx = mistakesPhrases.findIndex(m => m.french === p.french);
  if (idx !== -1) mistakesPhrases.splice(idx, 1);
  saveMistakes();
}

const christmasPhrases = [
  { french: "Joyeux Noël", answers: ["merry christmas",  "happy christmas"], hint: "Classic December 25th greeting", definition: "https://google.com/search?q=what+does+Joyeux+No%C3%ABl+mean+in+French" },
  { french: "Bonne année", answers: ["happy new year"], hint: "January 1st wish", definition: "https://google.com/search?q=what+does+Bonne+ann%C3%A9e+mean+in+French" },
  { french: "Joyeuses fêtes", answers: ["happy holidays",  "happy festivities"], hint: "Inclusive winter greeting", definition: "https://google.com/search?q=what+does+Joyeuses+f%C3%AAtes+mean+in+French" },
  { french: "Meilleurs vœux", answers: ["best wishes"], hint: "Card-closing wish", definition: "https://google.com/search?q=what+does+Meilleurs+v%C5%93ux+mean+in+French" },
  { french: "Le père Noël", answers: ["santa claus",  "father christmas",  "santa"], hint: "Bearded gift bringer", definition: "https://google.com/search?q=what+does+Le+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "La mère Noël", answers: ["mrs claus",  "mother christmas"], hint: "Santa's spouse", definition: "https://google.com/search?q=what+does+La+m%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "Le sapin de Noël", answers: ["the christmas tree",  "christmas tree"], hint: "Decorated evergreen", definition: "https://google.com/search?q=what+does+Le+sapin+de+No%C3%ABl+mean+in+French" },
  { french: "Le sapin", answers: ["the fir tree",  "fir tree",  "the christmas tree"], hint: "Evergreen conifer", definition: "https://google.com/search?q=what+does+Le+sapin+mean+in+French" },
  { french: "Les guirlandes", answers: ["the garlands",  "garlands",  "the tinsel"], hint: "Strung decorations", definition: "https://google.com/search?q=what+does+Les+guirlandes+mean+in+French" },
  { french: "La guirlande lumineuse", answers: ["the string lights",  "string lights",  "fairy lights",  "christmas lights"], hint: "Glowing strand", definition: "https://google.com/search?q=what+does+La+guirlande+lumineuse+mean+in+French" },
  { french: "Les boules de Noël", answers: ["christmas baubles",  "the christmas ornaments",  "christmas ornaments",  "the baubles"], hint: "Round tree hangings", definition: "https://google.com/search?q=what+does+Les+boules+de+No%C3%ABl+mean+in+French" },
  { french: "L'étoile", answers: ["the star",  "star"], hint: "Treetop shape", definition: "https://google.com/search?q=what+does+L%27%C3%A9toile+mean+in+French" },
  { french: "L'étoile au sommet du sapin", answers: ["the star on top of the tree",  "the star at the top of the tree"], hint: "Highest decoration", definition: "https://google.com/search?q=what+does+L%27%C3%A9toile+au+sommet+du+sapin+mean+in+French" },
  { french: "Le cadeau", answers: ["the gift",  "the present",  "gift",  "present"], hint: "Wrapped surprise", definition: "https://google.com/search?q=what+does+Le+cadeau+mean+in+French" },
  { french: "Les cadeaux", answers: ["the gifts",  "the presents",  "gifts",  "presents"], hint: "Plural surprises", definition: "https://google.com/search?q=what+does+Les+cadeaux+mean+in+French" },
  { french: "Le papier cadeau", answers: ["wrapping paper",  "the wrapping paper",  "gift wrap"], hint: "Present covering", definition: "https://google.com/search?q=what+does+Le+papier+cadeau+mean+in+French" },
  { french: "Le ruban", answers: ["the ribbon",  "ribbon"], hint: "Tied finishing touch", definition: "https://google.com/search?q=what+does+Le+ruban+mean+in+French" },
  { french: "Le nœud", answers: ["the bow",  "bow",  "the knot"], hint: "Looped decoration", definition: "https://google.com/search?q=what+does+Le+n%C5%93ud+mean+in+French" },
  { french: "La chaussette de Noël", answers: ["the christmas stocking",  "christmas stocking"], hint: "Fireplace sock", definition: "https://google.com/search?q=what+does+La+chaussette+de+No%C3%ABl+mean+in+French" },
  { french: "La cheminée", answers: ["the chimney",  "the fireplace",  "chimney",  "fireplace"], hint: "Santa's entrance", definition: "https://google.com/search?q=what+does+La+chemin%C3%A9e+mean+in+French" },
  { french: "Le traîneau", answers: ["the sleigh",  "the sled",  "sleigh",  "sled"], hint: "Flying vehicle", definition: "https://google.com/search?q=what+does+Le+tra%C3%AEneau+mean+in+French" },
  { french: "Les rennes", answers: ["the reindeer",  "reindeer"], hint: "Sleigh pullers", definition: "https://google.com/search?q=what+does+Les+rennes+mean+in+French" },
  { french: "Le renne au nez rouge", answers: ["the red nosed reindeer",  "the reindeer with the red nose"], hint: "Glowing-snout leader", definition: "https://google.com/search?q=what+does+Le+renne+au+nez+rouge+mean+in+French" },
  { french: "Le lutin", answers: ["the elf",  "elf",  "the goblin"], hint: "Workshop helper", definition: "https://google.com/search?q=what+does+Le+lutin+mean+in+French" },
  { french: "Les lutins", answers: ["the elves",  "elves"], hint: "Toy-making team", definition: "https://google.com/search?q=what+does+Les+lutins+mean+in+French" },
  { french: "L'atelier du père Noël", answers: ["santa's workshop",  "the workshop of santa"], hint: "Toy factory", definition: "https://google.com/search?q=what+does+L%27atelier+du+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "Le pôle Nord", answers: ["the north pole",  "north pole"], hint: "Santa's home", definition: "https://google.com/search?q=what+does+Le+p%C3%B4le+Nord+mean+in+French" },
  { french: "La neige", answers: ["the snow",  "snow"], hint: "Frozen flakes", definition: "https://google.com/search?q=what+does+La+neige+mean+in+French" },
  { french: "Il neige", answers: ["it is snowing",  "it's snowing",  "it snows"], hint: "Weather report", definition: "https://google.com/search?q=what+does+Il+neige+mean+in+French" },
  { french: "Le flocon de neige", answers: ["the snowflake",  "snowflake"], hint: "Unique ice crystal", definition: "https://google.com/search?q=what+does+Le+flocon+de+neige+mean+in+French" },
  { french: "Les flocons", answers: ["the flakes",  "the snowflakes",  "snowflakes",  "flakes"], hint: "Falling crystals", definition: "https://google.com/search?q=what+does+Les+flocons+mean+in+French" },
  { french: "Le bonhomme de neige", answers: ["the snowman",  "snowman"], hint: "Carrot-nosed figure", definition: "https://google.com/search?q=what+does+Le+bonhomme+de+neige+mean+in+French" },
  { french: "La boule de neige", answers: ["the snowball",  "snowball"], hint: "Packed throwable", definition: "https://google.com/search?q=what+does+La+boule+de+neige+mean+in+French" },
  { french: "La bataille de boules de neige", answers: ["the snowball fight",  "snowball fight"], hint: "Winter battle", definition: "https://google.com/search?q=what+does+La+bataille+de+boules+de+neige+mean+in+French" },
  { french: "La luge", answers: ["the sled",  "the toboggan",  "sled",  "toboggan"], hint: "Downhill ride", definition: "https://google.com/search?q=what+does+La+luge+mean+in+French" },
  { french: "Faire de la luge", answers: ["to go sledding",  "go sledding",  "sledding"], hint: "Hill activity", definition: "https://google.com/search?q=what+does+Faire+de+la+luge+mean+in+French" },
  { french: "Le patin à glace", answers: ["ice skating",  "the ice skate",  "ice skate"], hint: "Rink activity", definition: "https://google.com/search?q=what+does+Le+patin+%C3%A0+glace+mean+in+French" },
  { french: "La patinoire", answers: ["the skating rink",  "the ice rink",  "skating rink",  "ice rink"], hint: "Frozen arena", definition: "https://google.com/search?q=what+does+La+patinoire+mean+in+French" },
  { french: "Le gel", answers: ["the frost",  "frost"], hint: "Cold coating", definition: "https://google.com/search?q=what+does+Le+gel+mean+in+French" },
  { french: "Il fait froid", answers: ["it is cold",  "it's cold"], hint: "Chilly weather", definition: "https://google.com/search?q=what+does+Il+fait+froid+mean+in+French" },
  { french: "Il gèle", answers: ["it is freezing",  "it's freezing"], hint: "Below zero", definition: "https://google.com/search?q=what+does+Il+g%C3%A8le+mean+in+French" },
  { french: "L'hiver", answers: ["winter",  "the winter"], hint: "Coldest season", definition: "https://google.com/search?q=what+does+L%27hiver+mean+in+French" },
  { french: "En hiver", answers: ["in winter",  "in the winter"], hint: "Seasonal timing", definition: "https://google.com/search?q=what+does+En+hiver+mean+in+French" },
  { french: "Le solstice d'hiver", answers: ["the winter solstice",  "winter solstice"], hint: "Shortest day", definition: "https://google.com/search?q=what+does+Le+solstice+d%27hiver+mean+in+French" },
  { french: "La veille de Noël", answers: ["christmas eve"], hint: "December 24th", definition: "https://google.com/search?q=what+does+La+veille+de+No%C3%ABl+mean+in+French" },
  { french: "Le réveillon", answers: ["christmas eve dinner",  "the christmas eve dinner",  "new year's eve dinner"], hint: "Late-night feast", definition: "https://google.com/search?q=what+does+Le+r%C3%A9veillon+mean+in+French" },
  { french: "Le réveillon de Noël", answers: ["christmas eve dinner",  "christmas eve celebration"], hint: "Festive evening meal", definition: "https://google.com/search?q=what+does+Le+r%C3%A9veillon+de+No%C3%ABl+mean+in+French" },
  { french: "Le réveillon du Nouvel An", answers: ["new year's eve",  "new year's eve party",  "new year's eve celebration"], hint: "Year-end party", definition: "https://google.com/search?q=what+does+Le+r%C3%A9veillon+du+Nouvel+An+mean+in+French" },
  { french: "Le jour de Noël", answers: ["christmas day"], hint: "December 25th", definition: "https://google.com/search?q=what+does+Le+jour+de+No%C3%ABl+mean+in+French" },
  { french: "Le lendemain de Noël", answers: ["boxing day",  "the day after christmas"], hint: "December 26th", definition: "https://google.com/search?q=what+does+Le+lendemain+de+No%C3%ABl+mean+in+French" },
  { french: "La Saint-Sylvestre", answers: ["new year's eve"], hint: "December 31st", definition: "https://google.com/search?q=what+does+La+Saint-Sylvestre+mean+in+French" },
  { french: "Le Nouvel An", answers: ["new year",  "the new year",  "new year's day"], hint: "Fresh start", definition: "https://google.com/search?q=what+does+Le+Nouvel+An+mean+in+French" },
  { french: "Les vacances de Noël", answers: ["the christmas holidays",  "christmas holidays",  "christmas vacation",  "christmas break"], hint: "School break", definition: "https://google.com/search?q=what+does+Les+vacances+de+No%C3%ABl+mean+in+French" },
  { french: "Le calendrier de l'Avent", answers: ["the advent calendar",  "advent calendar"], hint: "Daily countdown", definition: "https://google.com/search?q=what+does+Le+calendrier+de+l%27Avent+mean+in+French" },
  { french: "L'Avent", answers: ["advent"], hint: "Pre-Christmas period", definition: "https://google.com/search?q=what+does+L%27Avent+mean+in+French" },
  { french: "La crèche", answers: ["the nativity scene",  "the crib",  "nativity scene",  "the manger"], hint: "Stable display", definition: "https://google.com/search?q=what+does+La+cr%C3%A8che+mean+in+French" },
  { french: "Les santons", answers: ["the nativity figurines",  "nativity figurines",  "santons"], hint: "Provençal clay figures", definition: "https://google.com/search?q=what+does+Les+santons+mean+in+French" },
  { french: "L'enfant Jésus", answers: ["baby jesus",  "the baby jesus",  "the christ child"], hint: "Manger occupant", definition: "https://google.com/search?q=what+does+L%27enfant+J%C3%A9sus+mean+in+French" },
  { french: "Les rois mages", answers: ["the three wise men",  "the wise men",  "the magi",  "the three kings"], hint: "Gift-bearing travellers", definition: "https://google.com/search?q=what+does+Les+rois+mages+mean+in+French" },
  { french: "L'ange", answers: ["the angel",  "angel"], hint: "Winged messenger", definition: "https://google.com/search?q=what+does+L%27ange+mean+in+French" },
  { french: "La messe de minuit", answers: ["midnight mass"], hint: "Late church service", definition: "https://google.com/search?q=what+does+La+messe+de+minuit+mean+in+French" },
  { french: "Le chant de Noël", answers: ["the christmas carol",  "christmas carol",  "the christmas song"], hint: "Festive tune", definition: "https://google.com/search?q=what+does+Le+chant+de+No%C3%ABl+mean+in+French" },
  { french: "Chanter des chants de Noël", answers: ["to sing christmas carols",  "sing christmas carols",  "caroling"], hint: "Door-to-door music", definition: "https://google.com/search?q=what+does+Chanter+des+chants+de+No%C3%ABl+mean+in+French" },
  { french: "La chorale", answers: ["the choir",  "choir"], hint: "Singing group", definition: "https://google.com/search?q=what+does+La+chorale+mean+in+French" },
  { french: "Les cloches", answers: ["the bells",  "bells"], hint: "Ringing metal", definition: "https://google.com/search?q=what+does+Les+cloches+mean+in+French" },
  { french: "Vive le vent", answers: ["jingle bells"], hint: "French version of a jingly song", definition: "https://google.com/search?q=what+does+Vive+le+vent+mean+in+French" },
  { french: "Douce nuit", answers: ["silent night"], hint: "Calm carol title", definition: "https://google.com/search?q=what+does+Douce+nuit+mean+in+French" },
  { french: "Mon beau sapin", answers: ["o christmas tree",  "oh christmas tree"], hint: "Tree carol title", definition: "https://google.com/search?q=what+does+Mon+beau+sapin+mean+in+French" },
  { french: "Petit papa Noël", answers: ["little father christmas"], hint: "Famous French Santa song", definition: "https://google.com/search?q=what+does+Petit+papa+No%C3%ABl+mean+in+French" },
  { french: "Le gui", answers: ["the mistletoe",  "mistletoe"], hint: "Kissing plant", definition: "https://google.com/search?q=what+does+Le+gui+mean+in+French" },
  { french: "Le houx", answers: ["the holly",  "holly"], hint: "Spiky red-berried plant", definition: "https://google.com/search?q=what+does+Le+houx+mean+in+French" },
  { french: "La couronne de Noël", answers: ["the christmas wreath",  "christmas wreath",  "the wreath"], hint: "Door circle", definition: "https://google.com/search?q=what+does+La+couronne+de+No%C3%ABl+mean+in+French" },
  { french: "La bougie", answers: ["the candle",  "candle"], hint: "Wax light", definition: "https://google.com/search?q=what+does+La+bougie+mean+in+French" },
  { french: "Les bougies", answers: ["the candles",  "candles"], hint: "Plural wax lights", definition: "https://google.com/search?q=what+does+Les+bougies+mean+in+French" },
  { french: "La lumière", answers: ["the light",  "light"], hint: "Brightness", definition: "https://google.com/search?q=what+does+La+lumi%C3%A8re+mean+in+French" },
  { french: "Les lumières de Noël", answers: ["the christmas lights",  "christmas lights"], hint: "Festive glow", definition: "https://google.com/search?q=what+does+Les+lumi%C3%A8res+de+No%C3%ABl+mean+in+French" },
  { french: "La bûche de Noël", answers: ["the yule log",  "yule log",  "christmas log cake"], hint: "Rolled cake", definition: "https://google.com/search?q=what+does+La+b%C3%BBche+de+No%C3%ABl+mean+in+French" },
  { french: "La dinde", answers: ["the turkey",  "turkey"], hint: "Big roasted bird", definition: "https://google.com/search?q=what+does+La+dinde+mean+in+French" },
  { french: "La dinde aux marrons", answers: ["turkey with chestnuts",  "the turkey with chestnuts"], hint: "Stuffed roast", definition: "https://google.com/search?q=what+does+La+dinde+aux+marrons+mean+in+French" },
  { french: "Les marrons chauds", answers: ["hot chestnuts",  "roasted chestnuts",  "warm chestnuts"], hint: "Street snack", definition: "https://google.com/search?q=what+does+Les+marrons+chauds+mean+in+French" },
  { french: "Le foie gras", answers: ["foie gras"], hint: "Rich French appetizer", definition: "https://google.com/search?q=what+does+Le+foie+gras+mean+in+French" },
  { french: "Les huîtres", answers: ["the oysters",  "oysters"], hint: "Shellfish starter", definition: "https://google.com/search?q=what+does+Les+hu%C3%AEtres+mean+in+French" },
  { french: "Le saumon fumé", answers: ["smoked salmon",  "the smoked salmon"], hint: "Cured fish", definition: "https://google.com/search?q=what+does+Le+saumon+fum%C3%A9+mean+in+French" },
  { french: "Le chocolat chaud", answers: ["hot chocolate",  "the hot chocolate"], hint: "Warm cocoa", definition: "https://google.com/search?q=what+does+Le+chocolat+chaud+mean+in+French" },
  { french: "Le vin chaud", answers: ["mulled wine",  "the mulled wine"], hint: "Spiced warm drink", definition: "https://google.com/search?q=what+does+Le+vin+chaud+mean+in+French" },
  { french: "Le lait de poule", answers: ["eggnog",  "the eggnog"], hint: "Creamy holiday drink", definition: "https://google.com/search?q=what+does+Le+lait+de+poule+mean+in+French" },
  { french: "Le pain d'épices", answers: ["gingerbread",  "the gingerbread"], hint: "Spiced cake", definition: "https://google.com/search?q=what+does+Le+pain+d%27%C3%A9pices+mean+in+French" },
  { french: "Le bonhomme en pain d'épices", answers: ["the gingerbread man",  "gingerbread man"], hint: "Cookie figure", definition: "https://google.com/search?q=what+does+Le+bonhomme+en+pain+d%27%C3%A9pices+mean+in+French" },
  { french: "La maison en pain d'épices", answers: ["the gingerbread house",  "gingerbread house"], hint: "Edible dwelling", definition: "https://google.com/search?q=what+does+La+maison+en+pain+d%27%C3%A9pices+mean+in+French" },
  { french: "Les biscuits de Noël", answers: ["christmas cookies",  "the christmas cookies"], hint: "Festive baked treats", definition: "https://google.com/search?q=what+does+Les+biscuits+de+No%C3%ABl+mean+in+French" },
  { french: "Le sucre d'orge", answers: ["the candy cane",  "candy cane",  "barley sugar"], hint: "Striped sweet", definition: "https://google.com/search?q=what+does+Le+sucre+d%27orge+mean+in+French" },
  { french: "Les friandises", answers: ["the treats",  "treats",  "the sweets",  "sweets"], hint: "Little goodies", definition: "https://google.com/search?q=what+does+Les+friandises+mean+in+French" },
  { french: "Les chocolats", answers: ["the chocolates",  "chocolates"], hint: "Boxed sweets", definition: "https://google.com/search?q=what+does+Les+chocolats+mean+in+French" },
  { french: "Les clémentines", answers: ["the clementines",  "clementines"], hint: "Small citrus", definition: "https://google.com/search?q=what+does+Les+cl%C3%A9mentines+mean+in+French" },
  { french: "Les treize desserts", answers: ["the thirteen desserts",  "thirteen desserts"], hint: "Provençal tradition", definition: "https://google.com/search?q=what+does+Les+treize+desserts+mean+in+French" },
  { french: "La galette des rois", answers: ["the king cake",  "king cake"], hint: "Epiphany pastry", definition: "https://google.com/search?q=what+does+La+galette+des+rois+mean+in+French" },
  { french: "La fève", answers: ["the charm",  "the bean",  "the fava bean"], hint: "Hidden cake prize", definition: "https://google.com/search?q=what+does+La+f%C3%A8ve+mean+in+French" },
  { french: "Le champagne", answers: ["champagne",  "the champagne"], hint: "Bubbly toast drink", definition: "https://google.com/search?q=what+does+Le+champagne+mean+in+French" },
  { french: "Trinquer", answers: ["to toast",  "toast",  "to clink glasses"], hint: "Glass clinking", definition: "https://google.com/search?q=what+does+Trinquer+mean+in+French" },
  { french: "Santé", answers: ["cheers",  "health"], hint: "Toasting word", definition: "https://google.com/search?q=what+does+Sant%C3%A9+mean+in+French" },
  { french: "Le repas de Noël", answers: ["the christmas meal",  "christmas dinner",  "the christmas dinner"], hint: "Festive feast", definition: "https://google.com/search?q=what+does+Le+repas+de+No%C3%ABl+mean+in+French" },
  { french: "Le festin", answers: ["the feast",  "feast"], hint: "Big banquet", definition: "https://google.com/search?q=what+does+Le+festin+mean+in+French" },
  { french: "La table de fête", answers: ["the holiday table",  "the festive table"], hint: "Decorated dining", definition: "https://google.com/search?q=what+does+La+table+de+f%C3%AAte+mean+in+French" },
  { french: "Mettre la table", answers: ["to set the table",  "set the table"], hint: "Pre-meal chore", definition: "https://google.com/search?q=what+does+Mettre+la+table+mean+in+French" },
  { french: "La famille", answers: ["the family",  "family"], hint: "Relatives", definition: "https://google.com/search?q=what+does+La+famille+mean+in+French" },
  { french: "Les grands-parents", answers: ["the grandparents",  "grandparents"], hint: "Mom's and dad's parents", definition: "https://google.com/search?q=what+does+Les+grands-parents+mean+in+French" },
  { french: "Les cousins", answers: ["the cousins",  "cousins"], hint: "Aunt's kids", definition: "https://google.com/search?q=what+does+Les+cousins+mean+in+French" },
  { french: "Réunir la famille", answers: ["to gather the family",  "gather the family",  "bring the family together"], hint: "Holiday reunion", definition: "https://google.com/search?q=what+does+R%C3%A9unir+la+famille+mean+in+French" },
  { french: "Passer Noël en famille", answers: ["to spend christmas with family",  "spend christmas with the family"], hint: "Family holiday plan", definition: "https://google.com/search?q=what+does+Passer+No%C3%ABl+en+famille+mean+in+French" },
  { french: "Ouvrir les cadeaux", answers: ["to open the presents",  "open the presents",  "to open the gifts",  "open the gifts"], hint: "Morning tradition", definition: "https://google.com/search?q=what+does+Ouvrir+les+cadeaux+mean+in+French" },
  { french: "Emballer les cadeaux", answers: ["to wrap the presents",  "wrap the presents",  "to wrap the gifts",  "wrap the gifts"], hint: "Paper-and-tape task", definition: "https://google.com/search?q=what+does+Emballer+les+cadeaux+mean+in+French" },
  { french: "Décorer le sapin", answers: ["to decorate the tree",  "decorate the tree",  "to decorate the christmas tree"], hint: "Festive activity", definition: "https://google.com/search?q=what+does+D%C3%A9corer+le+sapin+mean+in+French" },
  { french: "Accrocher les décorations", answers: ["to hang the decorations",  "hang the decorations",  "to hang up the decorations"], hint: "Putting up ornaments", definition: "https://google.com/search?q=what+does+Accrocher+les+d%C3%A9corations+mean+in+French" },
  { french: "Les décorations", answers: ["the decorations",  "decorations", "decor"], hint: "Festive adornments", definition: "https://google.com/search?q=what+does+Les+d%C3%A9corations+mean+in+French" },
  { french: "La liste de cadeaux", answers: ["the gift list",  "gift list",  "the wish list"], hint: "Wanted items", definition: "https://google.com/search?q=what+does+La+liste+de+cadeaux+mean+in+French" },
  { french: "La lettre au père Noël", answers: ["the letter to santa",  "letter to santa"], hint: "North Pole mail", definition: "https://google.com/search?q=what+does+La+lettre+au+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "Écrire au père Noël", answers: ["to write to santa",  "write to santa"], hint: "Childhood tradition", definition: "https://google.com/search?q=what+does+%C3%89crire+au+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "Sage", answers: ["good",  "well behaved",  "wise"], hint: "Nice-list trait", definition: "https://google.com/search?q=what+does+Sage+mean+in+French" },
  { french: "Être sage", answers: ["to be good",  "be good",  "to behave"], hint: "Avoid the naughty list", definition: "https://google.com/search?q=what+does+%C3%8Atre+sage+mean+in+French" },
  { french: "Le père Noël arrive", answers: ["santa is coming",  "santa arrives",  "santa is arriving"], hint: "Exciting news", definition: "https://google.com/search?q=what+does+Le+p%C3%A8re+No%C3%ABl+arrive+mean+in+French" },
  { french: "Le père Noël est passé", answers: ["santa came",  "santa has come",  "santa has been"], hint: "Morning discovery", definition: "https://google.com/search?q=what+does+Le+p%C3%A8re+No%C3%ABl+est+pass%C3%A9+mean+in+French" },
  { french: "Sous le sapin", answers: ["under the tree",  "under the christmas tree"], hint: "Where gifts sit", definition: "https://google.com/search?q=what+does+Sous+le+sapin+mean+in+French" },
  { french: "Au coin du feu", answers: ["by the fire",  "by the fireside"], hint: "Cozy spot", definition: "https://google.com/search?q=what+does+Au+coin+du+feu+mean+in+French" },
  { french: "Le feu de cheminée", answers: ["the fire in the fireplace",  "the fireplace fire",  "the log fire"], hint: "Crackling warmth", definition: "https://google.com/search?q=what+does+Le+feu+de+chemin%C3%A9e+mean+in+French" },
  { french: "La bûche", answers: ["the log",  "log"], hint: "Burnable wood", definition: "https://google.com/search?q=what+does+La+b%C3%BBche+mean+in+French" },
  { french: "Le pull de Noël", answers: ["the christmas sweater",  "christmas sweater",  "the christmas jumper"], hint: "Ugly festive knit", definition: "https://google.com/search?q=what+does+Le+pull+de+No%C3%ABl+mean+in+French" },
  { french: "L'écharpe", answers: ["the scarf",  "scarf"], hint: "Neck warmer", definition: "https://google.com/search?q=what+does+L%27%C3%A9charpe+mean+in+French" },
  { french: "Les moufles", answers: ["the mittens",  "mittens"], hint: "Fingerless-ish gloves", definition: "https://google.com/search?q=what+does+Les+moufles+mean+in+French" },
  { french: "Le bonnet", answers: ["the hat",  "the beanie",  "the toque",  "hat",  "beanie",  "toque"], hint: "Knitted head warmer", definition: "https://google.com/search?q=what+does+Le+bonnet+mean+in+French" },
  { french: "Les gants", answers: ["the gloves",  "gloves"], hint: "Hand warmers", definition: "https://google.com/search?q=what+does+Les+gants+mean+in+French" },
  { french: "Le manteau", answers: ["the coat",  "coat"], hint: "Winter outerwear", definition: "https://google.com/search?q=what+does+Le+manteau+mean+in+French" },
  { french: "Les bottes", answers: ["the boots",  "boots"], hint: "Snow footwear", definition: "https://google.com/search?q=what+does+Les+bottes+mean+in+French" },
  { french: "Les pantoufles", answers: ["the slippers",  "slippers"], hint: "Cozy house shoes", definition: "https://google.com/search?q=what+does+Les+pantoufles+mean+in+French" },
  { french: "Le pyjama", answers: ["the pajamas",  "pajamas",  "the pyjamas"], hint: "Sleepwear", definition: "https://google.com/search?q=what+does+Le+pyjama+mean+in+French" },
  { french: "Le marché de Noël", answers: ["the christmas market",  "christmas market"], hint: "Festive outdoor stalls", definition: "https://google.com/search?q=what+does+Le+march%C3%A9+de+No%C3%ABl+mean+in+French" },
  { french: "La vitrine", answers: ["the shop window",  "the window display",  "shop window"], hint: "Store display", definition: "https://google.com/search?q=what+does+La+vitrine+mean+in+French" },
  { french: "Les achats de Noël", answers: ["christmas shopping",  "the christmas shopping"], hint: "Gift hunting", definition: "https://google.com/search?q=what+does+Les+achats+de+No%C3%ABl+mean+in+French" },
  { french: "Faire les courses de Noël", answers: ["to do the christmas shopping",  "do the christmas shopping"], hint: "Store errands", definition: "https://google.com/search?q=what+does+Faire+les+courses+de+No%C3%ABl+mean+in+French" },
  { french: "Le jouet", answers: ["the toy",  "toy"], hint: "Plaything", definition: "https://google.com/search?q=what+does+Le+jouet+mean+in+French" },
  { french: "Les jouets", answers: ["the toys",  "toys"], hint: "Playthings", definition: "https://google.com/search?q=what+does+Les+jouets+mean+in+French" },
  { french: "La poupée", answers: ["the doll",  "doll"], hint: "Toy figure", definition: "https://google.com/search?q=what+does+La+poup%C3%A9e+mean+in+French" },
  { french: "L'ours en peluche", answers: ["the teddy bear",  "teddy bear"], hint: "Stuffed animal", definition: "https://google.com/search?q=what+does+L%27ours+en+peluche+mean+in+French" },
  { french: "Le train électrique", answers: ["the electric train",  "electric train",  "the toy train"], hint: "Track toy", definition: "https://google.com/search?q=what+does+Le+train+%C3%A9lectrique+mean+in+French" },
  { french: "Le jeu de société", answers: ["the board game",  "board game"], hint: "Family game night", definition: "https://google.com/search?q=what+does+Le+jeu+de+soci%C3%A9t%C3%A9+mean+in+French" },
  { french: "Le casse-noisette", answers: ["the nutcracker",  "nutcracker"], hint: "Shell breaker", definition: "https://google.com/search?q=what+does+Le+casse-noisette+mean+in+French" },
  { french: "La surprise", answers: ["the surprise",  "surprise"], hint: "Unexpected delight", definition: "https://google.com/search?q=what+does+La+surprise+mean+in+French" },
  { french: "La carte de Noël", answers: ["the christmas card",  "christmas card"], hint: "Mailed greeting", definition: "https://google.com/search?q=what+does+La+carte+de+No%C3%ABl+mean+in+French" },
  { french: "Envoyer des cartes", answers: ["to send cards",  "send cards"], hint: "Holiday mail", definition: "https://google.com/search?q=what+does+Envoyer+des+cartes+mean+in+French" },
  { french: "Le timbre", answers: ["the stamp",  "stamp"], hint: "Postage", definition: "https://google.com/search?q=what+does+Le+timbre+mean+in+French" },
  { french: "La joie", answers: ["joy",  "the joy"], hint: "Happiness", definition: "https://google.com/search?q=what+does+La+joie+mean+in+French" },
  { french: "La paix", answers: ["peace",  "the peace"], hint: "Calm harmony", definition: "https://google.com/search?q=what+does+La+paix+mean+in+French" },
  { french: "Paix sur la terre", answers: ["peace on earth"], hint: "Angelic message", definition: "https://google.com/search?q=what+does+Paix+sur+la+terre+mean+in+French" },
  { french: "L'amour", answers: ["love",  "the love"], hint: "Deep affection", definition: "https://google.com/search?q=what+does+L%27amour+mean+in+French" },
  { french: "Le partage", answers: ["sharing",  "the sharing"], hint: "Giving to others", definition: "https://google.com/search?q=what+does+Le+partage+mean+in+French" },
  { french: "La générosité", answers: ["generosity",  "the generosity"], hint: "Giving spirit", definition: "https://google.com/search?q=what+does+La+g%C3%A9n%C3%A9rosit%C3%A9+mean+in+French" },
  { french: "L'esprit de Noël", answers: ["the christmas spirit",  "christmas spirit",  "the spirit of christmas"], hint: "Festive feeling", definition: "https://google.com/search?q=what+does+L%27esprit+de+No%C3%ABl+mean+in+French" },
  { french: "La magie de Noël", answers: ["the magic of christmas",  "christmas magic"], hint: "Wonder of the season", definition: "https://google.com/search?q=what+does+La+magie+de+No%C3%ABl+mean+in+French" },
  { french: "Un Noël blanc", answers: ["a white christmas",  "white christmas"], hint: "Snowy holiday", definition: "https://google.com/search?q=what+does+Un+No%C3%ABl+blanc+mean+in+French" },
  { french: "Le conte de Noël", answers: ["the christmas story",  "the christmas tale",  "a christmas carol"], hint: "Festive tale", definition: "https://google.com/search?q=what+does+Le+conte+de+No%C3%ABl+mean+in+French" },
  { french: "Le miracle de Noël", answers: ["the christmas miracle",  "christmas miracle"], hint: "Holiday wonder", definition: "https://google.com/search?q=what+does+Le+miracle+de+No%C3%ABl+mean+in+French" },
  { french: "Le cerf", answers: ["the deer",  "the stag",  "deer",  "stag"], hint: "Antlered forest animal", definition: "https://google.com/search?q=what+does+Le+cerf+mean+in+French" },
  { french: "Le hibou", answers: ["the owl",  "owl"], hint: "Night bird", definition: "https://google.com/search?q=what+does+Le+hibou+mean+in+French" },
  { french: "L'ours polaire", answers: ["the polar bear",  "polar bear"], hint: "Arctic animal", definition: "https://google.com/search?q=what+does+L%27ours+polaire+mean+in+French" },
  { french: "Le rouge-gorge", answers: ["the robin",  "robin"], hint: "Red-breasted bird", definition: "https://google.com/search?q=what+does+Le+rouge-gorge+mean+in+French" },
  { french: "La forêt enneigée", answers: ["the snowy forest",  "snowy forest"], hint: "White woodland", definition: "https://google.com/search?q=what+does+La+for%C3%AAt+enneig%C3%A9e+mean+in+French" },
  { french: "Le paysage d'hiver", answers: ["the winter landscape",  "winter landscape",  "the winter scenery"], hint: "Seasonal view", definition: "https://google.com/search?q=what+does+Le+paysage+d%27hiver+mean+in+French" },
  { french: "La montagne", answers: ["the mountain",  "mountain"], hint: "High peak", definition: "https://google.com/search?q=what+does+La+montagne+mean+in+French" },
  { french: "Le chalet", answers: ["the chalet",  "the cabin",  "chalet",  "cabin"], hint: "Mountain lodge", definition: "https://google.com/search?q=what+does+Le+chalet+mean+in+French" },
  { french: "Les sports d'hiver", answers: ["winter sports"], hint: "Snowy activities", definition: "https://google.com/search?q=what+does+Les+sports+d%27hiver+mean+in+French" },
  { french: "Le ski", answers: ["skiing",  "the ski"], hint: "Slope sport", definition: "https://google.com/search?q=what+does+Le+ski+mean+in+French" },
  { french: "La tempête de neige", answers: ["the snowstorm",  "the blizzard",  "snowstorm",  "blizzard"], hint: "Heavy snowfall", definition: "https://google.com/search?q=what+does+La+temp%C3%AAte+de+neige+mean+in+French" },
  { french: "Le verglas", answers: ["black ice",  "the black ice"], hint: "Slippery road hazard", definition: "https://google.com/search?q=what+does+Le+verglas+mean+in+French" },
  { french: "Le froid glacial", answers: ["the freezing cold",  "freezing cold",  "the icy cold"], hint: "Bitter chill", definition: "https://google.com/search?q=what+does+Le+froid+glacial+mean+in+French" },
  { french: "Les nuits d'hiver", answers: ["winter nights",  "the winter nights"], hint: "Long darkness", definition: "https://google.com/search?q=what+does+Les+nuits+d%27hiver+mean+in+French" },
  { french: "Le ciel étoilé", answers: ["the starry sky",  "starry sky"], hint: "Night view", definition: "https://google.com/search?q=what+does+Le+ciel+%C3%A9toil%C3%A9+mean+in+French" },
  { french: "Le clair de lune", answers: ["the moonlight",  "moonlight"], hint: "Night glow", definition: "https://google.com/search?q=what+does+Le+clair+de+lune+mean+in+French" },
  { french: "Minuit", answers: ["midnight"], hint: "Twelve o'clock night", definition: "https://google.com/search?q=what+does+Minuit+mean+in+French" },
  { french: "À minuit", answers: ["at midnight"], hint: "Time of the kiss", definition: "https://google.com/search?q=what+does+%C3%80+minuit+mean+in+French" },
  { french: "Le compte à rebours", answers: ["the countdown",  "countdown"], hint: "Ten, nine, eight...", definition: "https://google.com/search?q=what+does+Le+compte+%C3%A0+rebours+mean+in+French" },
  { french: "Les feux d'artifice", answers: ["the fireworks",  "fireworks"], hint: "Sky explosions", definition: "https://google.com/search?q=what+does+Les+feux+d%27artifice+mean+in+French" },
  { french: "Les bonnes résolutions", answers: ["new year's resolutions",  "resolutions",  "the resolutions",  "good resolutions"], hint: "January promises", definition: "https://google.com/search?q=what+does+Les+bonnes+r%C3%A9solutions+mean+in+French" },
  { french: "Bonne et heureuse année", answers: ["happy and prosperous new year",  "a good and happy new year",  "happy new year"], hint: "Full year wish", definition: "https://google.com/search?q=what+does+Bonne+et+heureuse+ann%C3%A9e+mean+in+French" },
  { french: "Bonne santé", answers: ["good health"], hint: "Accompanying wish", definition: "https://google.com/search?q=what+does+Bonne+sant%C3%A9+mean+in+French" },
  { french: "Je vous souhaite un joyeux Noël", answers: ["i wish you a merry christmas"], hint: "Formal holiday wish", definition: "https://google.com/search?q=what+does+Je+vous+souhaite+un+joyeux+No%C3%ABl+mean+in+French" },
  { french: "Je te souhaite un joyeux Noël", answers: ["i wish you a merry christmas"], hint: "Informal holiday wish", definition: "https://google.com/search?q=what+does+Je+te+souhaite+un+joyeux+No%C3%ABl+mean+in+French" },
  { french: "Nous vous souhaitons un joyeux Noël", answers: ["we wish you a merry christmas"], hint: "Group carol line", definition: "https://google.com/search?q=what+does+Nous+vous+souhaitons+un+joyeux+No%C3%ABl+mean+in+French" },
  { french: "Passe de bonnes fêtes", answers: ["have a good holiday",  "have happy holidays",  "have a good holiday season"], hint: "Informal parting wish", definition: "https://google.com/search?q=what+does+Passe+de+bonnes+f%C3%AAtes+mean+in+French" },
  { french: "Passez de bonnes fêtes", answers: ["have a good holiday",  "have happy holidays",  "have a good holiday season"], hint: "Formal parting wish", definition: "https://google.com/search?q=what+does+Passez+de+bonnes+f%C3%AAtes+mean+in+French" },
  { french: "Bonnes fêtes de fin d'année", answers: ["happy holidays",  "season's greetings",  "happy end of year holidays"], hint: "Year-end card wish", definition: "https://google.com/search?q=what+does+Bonnes+f%C3%AAtes+de+fin+d%27ann%C3%A9e+mean+in+French" },
  { french: "Joyeux Noël à tous", answers: ["merry christmas to all",  "merry christmas everyone",  "merry christmas to everyone"], hint: "Group greeting", definition: "https://google.com/search?q=what+does+Joyeux+No%C3%ABl+%C3%A0+tous+mean+in+French" },
  { french: "Joyeux Noël et bonne année", answers: ["merry christmas and happy new year"], hint: "Combo wish", definition: "https://google.com/search?q=what+does+Joyeux+No%C3%ABl+et+bonne+ann%C3%A9e+mean+in+French" },
  { french: "Que fais-tu pour Noël", answers: ["what are you doing for christmas"], hint: "Holiday plans question", definition: "https://google.com/search?q=what+does+Que+fais-tu+pour+No%C3%ABl+mean+in+French" },
  { french: "Qu'est-ce que tu veux pour Noël", answers: ["what do you want for christmas"], hint: "Wish list question", definition: "https://google.com/search?q=what+does+Qu%27est-ce+que+tu+veux+pour+No%C3%ABl+mean+in+French" },
  { french: "Je veux un chiot pour Noël", answers: ["i want a puppy for christmas"], hint: "Furry wish", definition: "https://google.com/search?q=what+does+Je+veux+un+chiot+pour+No%C3%ABl+mean+in+French" },
  { french: "J'adore Noël", answers: ["i love christmas"], hint: "Festive enthusiasm", definition: "https://google.com/search?q=what+does+J%27adore+No%C3%ABl+mean+in+French" },
  { french: "Noël est ma fête préférée", answers: ["christmas is my favorite holiday",  "christmas is my favourite holiday"], hint: "Top celebration", definition: "https://google.com/search?q=what+does+No%C3%ABl+est+ma+f%C3%AAte+pr%C3%A9f%C3%A9r%C3%A9e+mean+in+French" },
  { french: "C'est bientôt Noël", answers: ["christmas is coming soon",  "it's almost christmas",  "it is almost christmas"], hint: "Approaching holiday", definition: "https://google.com/search?q=what+does+C%27est+bient%C3%B4t+No%C3%ABl+mean+in+French" },
  { french: "Plus que trois jours avant Noël", answers: ["only three days until christmas",  "just three days before christmas",  "only three days before christmas"], hint: "Short countdown", definition: "https://google.com/search?q=what+does+Plus+que+trois+jours+avant+No%C3%ABl+mean+in+French" },
  { french: "Le père Noël existe", answers: ["santa exists",  "santa is real"], hint: "Believer's claim", definition: "https://google.com/search?q=what+does+Le+p%C3%A8re+No%C3%ABl+existe+mean+in+French" },
  { french: "Tu crois au père Noël", answers: ["do you believe in santa",  "you believe in santa"], hint: "Belief question", definition: "https://google.com/search?q=what+does+Tu+crois+au+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "Il a été sage cette année", answers: ["he was good this year",  "he has been good this year"], hint: "Nice-list verdict", definition: "https://google.com/search?q=what+does+Il+a+%C3%A9t%C3%A9+sage+cette+ann%C3%A9e+mean+in+French" },
  { french: "Elle a reçu un vélo", answers: ["she got a bike",  "she received a bike",  "she received a bicycle"], hint: "New two-wheeler", definition: "https://google.com/search?q=what+does+Elle+a+re%C3%A7u+un+v%C3%A9lo+mean+in+French" },
  { french: "Merci pour le cadeau", answers: ["thank you for the gift",  "thanks for the gift",  "thank you for the present",  "thanks for the present"], hint: "Polite gratitude", definition: "https://google.com/search?q=what+does+Merci+pour+le+cadeau+mean+in+French" },
  { french: "C'est exactement ce que je voulais", answers: ["it's exactly what i wanted",  "that's exactly what i wanted",  "it is exactly what i wanted"], hint: "Perfect gift reaction", definition: "https://google.com/search?q=what+does+C%27est+exactement+ce+que+je+voulais+mean+in+French" },
  { french: "Tu n'aurais pas dû", answers: ["you shouldn't have",  "you should not have"], hint: "Modest gift reply", definition: "https://google.com/search?q=what+does+Tu+n%27aurais+pas+d%C3%BB+mean+in+French" },
  { french: "Il ne fallait pas", answers: ["you shouldn't have",  "you didn't have to"], hint: "Polite gift reply", definition: "https://google.com/search?q=what+does+Il+ne+fallait+pas+mean+in+French" },
  { french: "Qu'est-ce que c'est", answers: ["what is it",  "what is this"], hint: "Unwrapping question", definition: "https://google.com/search?q=what+does+Qu%27est-ce+que+c%27est+mean+in+French" },
  { french: "Ouvre ton cadeau", answers: ["open your present",  "open your gift"], hint: "Encouraging command", definition: "https://google.com/search?q=what+does+Ouvre+ton+cadeau+mean+in+French" },
  { french: "Les enfants dorment", answers: ["the children are sleeping",  "the kids are sleeping"], hint: "Quiet household", definition: "https://google.com/search?q=what+does+Les+enfants+dorment+mean+in+French" },
  { french: "Les enfants sont excités", answers: ["the children are excited",  "the kids are excited"], hint: "Pre-Christmas energy", definition: "https://google.com/search?q=what+does+Les+enfants+sont+excit%C3%A9s+mean+in+French" },
  { french: "Laisser des biscuits pour le père Noël", answers: ["to leave cookies for santa",  "leave cookies for santa"], hint: "Bedtime offering", definition: "https://google.com/search?q=what+does+Laisser+des+biscuits+pour+le+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "Un verre de lait", answers: ["a glass of milk"], hint: "Santa's drink", definition: "https://google.com/search?q=what+does+Un+verre+de+lait+mean+in+French" },
  { french: "Des carottes pour les rennes", answers: ["carrots for the reindeer"], hint: "Snack for flyers", definition: "https://google.com/search?q=what+does+Des+carottes+pour+les+rennes+mean+in+French" },
  { french: "Le père Noël descend par la cheminée", answers: ["santa comes down the chimney",  "santa goes down the chimney"], hint: "Sooty entrance", definition: "https://google.com/search?q=what+does+Le+p%C3%A8re+No%C3%ABl+descend+par+la+chemin%C3%A9e+mean+in+French" },
  { french: "Il fait nuit", answers: ["it is dark",  "it's dark",  "it is night"], hint: "Evening sky", definition: "https://google.com/search?q=what+does+Il+fait+nuit+mean+in+French" },
  { french: "Le traîneau vole", answers: ["the sleigh flies",  "the sleigh is flying"], hint: "Airborne transport", definition: "https://google.com/search?q=what+does+Le+tra%C3%AEneau+vole+mean+in+French" },
  { french: "Ho ho ho", answers: ["ho ho ho"], hint: "Santa's laugh", definition: "https://google.com/search?q=what+does+Ho+ho+ho+mean+in+French" },
  { french: "La hotte du père Noël", answers: ["santa's sack",  "santa's bag"], hint: "Gift bag", definition: "https://google.com/search?q=what+does+La+hotte+du+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "La barbe blanche", answers: ["the white beard",  "white beard"], hint: "Santa's chin feature", definition: "https://google.com/search?q=what+does+La+barbe+blanche+mean+in+French" },
  { french: "Le costume rouge", answers: ["the red suit",  "red suit"], hint: "Santa's outfit", definition: "https://google.com/search?q=what+does+Le+costume+rouge+mean+in+French" },
  { french: "Le chapeau de père Noël", answers: ["the santa hat",  "santa hat"], hint: "Red pointy cap", definition: "https://google.com/search?q=what+does+Le+chapeau+de+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "Le centre commercial", answers: ["the mall",  "the shopping centre",  "the shopping center",  "mall"], hint: "Busy shopping place", definition: "https://google.com/search?q=what+does+Le+centre+commercial+mean+in+French" },
  { french: "Faire la queue", answers: ["to wait in line",  "wait in line",  "to queue",  "queue"], hint: "Patience required", definition: "https://google.com/search?q=what+does+Faire+la+queue+mean+in+French" },
  { french: "La photo avec le père Noël", answers: ["the photo with santa",  "photo with santa",  "the picture with santa"], hint: "Mall tradition", definition: "https://google.com/search?q=what+does+La+photo+avec+le+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "Le défilé du père Noël", answers: ["the santa claus parade",  "the santa parade",  "santa claus parade"], hint: "Street procession", definition: "https://google.com/search?q=what+does+Le+d%C3%A9fil%C3%A9+du+p%C3%A8re+No%C3%ABl+mean+in+French" },
  { french: "Les étrennes", answers: ["new year's gifts",  "the new year's gifts",  "new year's money"], hint: "Traditional January gift", definition: "https://google.com/search?q=what+does+Les+%C3%A9trennes+mean+in+French" },
  { french: "La dinde est au four", answers: ["the turkey is in the oven"], hint: "Cooking status", definition: "https://google.com/search?q=what+does+La+dinde+est+au+four+mean+in+French" },
  { french: "La dinde est trop cuite", answers: ["the turkey is overcooked"], hint: "Kitchen disaster", definition: "https://google.com/search?q=what+does+La+dinde+est+trop+cuite+mean+in+French" },
  { french: "La purée de pommes de terre", answers: ["mashed potatoes",  "the mashed potatoes"], hint: "Creamy side", definition: "https://google.com/search?q=what+does+La+pur%C3%A9e+de+pommes+de+terre+mean+in+French" },
  { french: "La sauce aux canneberges", answers: ["cranberry sauce",  "the cranberry sauce"], hint: "Tart condiment", definition: "https://google.com/search?q=what+does+La+sauce+aux+canneberges+mean+in+French" },
  { french: "La farce", answers: ["the stuffing",  "stuffing"], hint: "Bird filling", definition: "https://google.com/search?q=what+does+La+farce+mean+in+French" },
  { french: "Les légumes rôtis", answers: ["roasted vegetables",  "the roasted vegetables",  "roast vegetables"], hint: "Oven side dish", definition: "https://google.com/search?q=what+does+Les+l%C3%A9gumes+r%C3%B4tis+mean+in+French" },
  { french: "Le dessert", answers: ["the dessert",  "dessert"], hint: "Sweet course", definition: "https://google.com/search?q=what+does+Le+dessert+mean+in+French" },
  { french: "La tarte au sucre", answers: ["sugar pie",  "the sugar pie"], hint: "Québécois dessert", definition: "https://google.com/search?q=what+does+La+tarte+au+sucre+mean+in+French" },
  { french: "La tourtière", answers: ["meat pie",  "the meat pie"], hint: "Québécois réveillon dish", definition: "https://google.com/search?q=what+does+La+tourti%C3%A8re+mean+in+French" },
  { french: "Le pudding de Noël", answers: ["christmas pudding",  "the christmas pudding"], hint: "British plum dessert", definition: "https://google.com/search?q=what+does+Le+pudding+de+No%C3%ABl+mean+in+French" },
  { french: "La cannelle", answers: ["cinnamon",  "the cinnamon"], hint: "Warm spice", definition: "https://google.com/search?q=what+does+La+cannelle+mean+in+French" },
  { french: "La muscade", answers: ["nutmeg",  "the nutmeg"], hint: "Eggnog spice", definition: "https://google.com/search?q=what+does+La+muscade+mean+in+French" },
  { french: "Le clou de girofle", answers: ["the clove",  "clove"], hint: "Studded spice", definition: "https://google.com/search?q=what+does+Le+clou+de+girofle+mean+in+French" },
  { french: "L'orange", answers: ["the orange",  "orange"], hint: "Stocking fruit", definition: "https://google.com/search?q=what+does+L%27orange+mean+in+French" },
  { french: "Les fruits secs", answers: ["dried fruit",  "the dried fruit"], hint: "Raisins and dates", definition: "https://google.com/search?q=what+does+Les+fruits+secs+mean+in+French" },
  { french: "La boîte de chocolats", answers: ["the box of chocolates",  "box of chocolates"], hint: "Sweet gift", definition: "https://google.com/search?q=what+does+La+bo%C3%AEte+de+chocolats+mean+in+French" },
  { french: "Le panier garni", answers: ["the gift basket",  "gift basket",  "the hamper"], hint: "Filled hamper", definition: "https://google.com/search?q=what+does+Le+panier+garni+mean+in+French" },
  { french: "L'échange de cadeaux", answers: ["the gift exchange",  "gift exchange"], hint: "Office tradition", definition: "https://google.com/search?q=what+does+L%27%C3%A9change+de+cadeaux+mean+in+French" },
  { french: "Le père Noël secret", answers: ["secret santa"], hint: "Anonymous gift exchange", definition: "https://google.com/search?q=what+does+Le+p%C3%A8re+No%C3%ABl+secret+mean+in+French" },
  { french: "Tirer au sort", answers: ["to draw names",  "draw names",  "to draw lots",  "draw lots"], hint: "Random picking", definition: "https://google.com/search?q=what+does+Tirer+au+sort+mean+in+French" },
  { french: "La fête de Noël au bureau", answers: ["the office christmas party",  "office christmas party"], hint: "Workplace celebration", definition: "https://google.com/search?q=what+does+La+f%C3%AAte+de+No%C3%ABl+au+bureau+mean+in+French" },
  { french: "La soirée", answers: ["the party",  "the evening",  "party",  "evening"], hint: "Night gathering", definition: "https://google.com/search?q=what+does+La+soir%C3%A9e+mean+in+French" },
  { french: "Les invités", answers: ["the guests",  "guests"], hint: "Visitors", definition: "https://google.com/search?q=what+does+Les+invit%C3%A9s+mean+in+French" },
  { french: "Accueillir les invités", answers: ["to welcome the guests",  "welcome the guests"], hint: "Host duty", definition: "https://google.com/search?q=what+does+Accueillir+les+invit%C3%A9s+mean+in+French" },
  { french: "Bienvenue", answers: ["welcome"], hint: "Doorway greeting", definition: "https://google.com/search?q=what+does+Bienvenue+mean+in+French" },
  { french: "Entrez", answers: ["come in",  "enter"], hint: "Invitation inside", definition: "https://google.com/search?q=what+does+Entrez+mean+in+French" },
  { french: "Il fait chaud ici", answers: ["it's warm in here",  "it is warm here",  "it's warm here"], hint: "Cozy indoors", definition: "https://google.com/search?q=what+does+Il+fait+chaud+ici+mean+in+French" },
  { french: "Le cadeau fait à la main", answers: ["the handmade gift",  "handmade gift",  "the homemade gift"], hint: "Crafted present", definition: "https://google.com/search?q=what+does+Le+cadeau+fait+%C3%A0+la+main+mean+in+French" },
  { french: "Le cadeau de dernière minute", answers: ["the last minute gift",  "last minute gift"], hint: "Rushed present", definition: "https://google.com/search?q=what+does+Le+cadeau+de+derni%C3%A8re+minute+mean+in+French" },
  { french: "Le reçu", answers: ["the receipt",  "receipt"], hint: "Proof of purchase", definition: "https://google.com/search?q=what+does+Le+re%C3%A7u+mean+in+French" },
  { french: "Échanger un cadeau", answers: ["to exchange a gift",  "exchange a gift",  "to return a gift"], hint: "Post-holiday swap", definition: "https://google.com/search?q=what+does+%C3%89changer+un+cadeau+mean+in+French" },
  { french: "Les soldes", answers: ["the sales",  "sales"], hint: "Post-holiday discounts", definition: "https://google.com/search?q=what+does+Les+soldes+mean+in+French" },
  { french: "Ranger les décorations", answers: ["to put away the decorations",  "put away the decorations"], hint: "January chore", definition: "https://google.com/search?q=what+does+Ranger+les+d%C3%A9corations+mean+in+French" },
  { french: "Démonter le sapin", answers: ["to take down the tree",  "take down the tree"], hint: "End of the season", definition: "https://google.com/search?q=what+does+D%C3%A9monter+le+sapin+mean+in+French" },
  { french: "Noël approche", answers: ["christmas is approaching",  "christmas is coming",  "christmas is near"], hint: "Getting closer", definition: "https://google.com/search?q=what+does+No%C3%ABl+approche+mean+in+French" },
  { french: "Le temps des fêtes", answers: ["the holiday season",  "holiday season",  "the festive season"], hint: "Québécois term for the season", definition: "https://google.com/search?q=what+does+Le+temps+des+f%C3%AAtes+mean+in+French" },
  { french: "La fête", answers: ["the party",  "the celebration",  "the holiday",  "party"], hint: "Celebration", definition: "https://google.com/search?q=what+does+La+f%C3%AAte+mean+in+French" },
  { french: "Fêter Noël", answers: ["to celebrate christmas",  "celebrate christmas"], hint: "Mark the holiday", definition: "https://google.com/search?q=what+does+F%C3%AAter+No%C3%ABl+mean+in+French" },
  { french: "Célébrer", answers: ["to celebrate",  "celebrate"], hint: "Festive verb", definition: "https://google.com/search?q=what+does+C%C3%A9l%C3%A9brer+mean+in+French" },
  { french: "Le souhait", answers: ["the wish",  "wish"], hint: "Hoped-for thing", definition: "https://google.com/search?q=what+does+Le+souhait+mean+in+French" },
  { french: "Faire un vœu", answers: ["to make a wish",  "make a wish"], hint: "Hopeful act", definition: "https://google.com/search?q=what+does+Faire+un+v%C5%93u+mean+in+French" },
  { french: "La tradition", answers: ["the tradition",  "tradition"], hint: "Repeated custom", definition: "https://google.com/search?q=what+does+La+tradition+mean+in+French" },
  { french: "Une tradition familiale", answers: ["a family tradition",  "family tradition"], hint: "Inherited custom", definition: "https://google.com/search?q=what+does+Une+tradition+familiale+mean+in+French" },
  { french: "Les souvenirs", answers: ["the memories",  "memories",  "the souvenirs"], hint: "Recollections", definition: "https://google.com/search?q=what+does+Les+souvenirs+mean+in+French" },
  { french: "Le bas de Noël", answers: ["the christmas stocking",  "christmas stocking"], hint: "Québécois sock term", definition: "https://google.com/search?q=what+does+Le+bas+de+No%C3%ABl+mean+in+French" },
  { french: "Les bas sont accrochés", answers: ["the stockings are hung",  "the stockings are hanging"], hint: "Mantel display", definition: "https://google.com/search?q=what+does+Les+bas+sont+accroch%C3%A9s+mean+in+French" },
  { french: "La lumière des bougies", answers: ["the candlelight",  "candlelight"], hint: "Soft flame glow", definition: "https://google.com/search?q=what+does+La+lumi%C3%A8re+des+bougies+mean+in+French" },
  { french: "Le cantique", answers: ["the hymn",  "hymn",  "the carol"], hint: "Church song", definition: "https://google.com/search?q=what+does+Le+cantique+mean+in+French" },
  { french: "Il est né le divin enfant", answers: ["he is born the divine child"], hint: "Traditional French carol", definition: "https://google.com/search?q=what+does+Il+est+n%C3%A9+le+divin+enfant+mean+in+French" },
  { french: "Minuit, chrétiens", answers: ["o holy night"], hint: "French carol title", definition: "https://google.com/search?q=what+does+Minuit%2C+chr%C3%A9tiens+mean+in+French" },
  { french: "L'église", answers: ["the church",  "church"], hint: "Place of worship", definition: "https://google.com/search?q=what+does+L%27%C3%A9glise+mean+in+French" },
  { french: "La nuit de Noël", answers: ["christmas night",  "the night of christmas"], hint: "Holy evening", definition: "https://google.com/search?q=what+does+La+nuit+de+No%C3%ABl+mean+in+French" },
  { french: "Les vœux de bonheur", answers: ["wishes of happiness",  "best wishes for happiness"], hint: "Joyful wishes", definition: "https://google.com/search?q=what+does+Les+v%C5%93ux+de+bonheur+mean+in+French" },
  { french: "Le bonheur", answers: ["happiness",  "the happiness"], hint: "Joyful feeling", definition: "https://google.com/search?q=what+does+Le+bonheur+mean+in+French" },
  { french: "Croire en la magie", answers: ["to believe in magic",  "believe in magic"], hint: "Childlike faith", definition: "https://google.com/search?q=what+does+Croire+en+la+magie+mean+in+French" },
  { french: "Le grenier", answers: ["the attic",  "attic"], hint: "Decoration storage", definition: "https://google.com/search?q=what+does+Le+grenier+mean+in+French" },
  { french: "La boîte de décorations", answers: ["the box of decorations",  "the decoration box"], hint: "Stored ornaments", definition: "https://google.com/search?q=what+does+La+bo%C3%AEte+de+d%C3%A9corations+mean+in+French" },
  { french: "Le sapin artificiel", answers: ["the artificial tree",  "artificial tree",  "the fake tree"], hint: "Plastic evergreen", definition: "https://google.com/search?q=what+does+Le+sapin+artificiel+mean+in+French" },
  { french: "Le vrai sapin", answers: ["the real tree",  "real tree"], hint: "Living evergreen", definition: "https://google.com/search?q=what+does+Le+vrai+sapin+mean+in+French" },
  { french: "Les aiguilles de pin", answers: ["the pine needles",  "pine needles"], hint: "Falling greenery", definition: "https://google.com/search?q=what+does+Les+aiguilles+de+pin+mean+in+French" },
  { french: "Ça sent le sapin", answers: ["it smells like pine",  "it smells like fir"], hint: "Forest aroma", definition: "https://google.com/search?q=what+does+%C3%87a+sent+le+sapin+mean+in+French" },
  { french: "L'odeur de la cannelle", answers: ["the smell of cinnamon",  "smell of cinnamon"], hint: "Spicy aroma", definition: "https://google.com/search?q=what+does+L%27odeur+de+la+cannelle+mean+in+French" },
  { french: "Les biscuits sortent du four", answers: ["the cookies are coming out of the oven",  "the cookies come out of the oven"], hint: "Fresh baking", definition: "https://google.com/search?q=what+does+Les+biscuits+sortent+du+four+mean+in+French" },
  { french: "Les restes", answers: ["the leftovers",  "leftovers"], hint: "Next-day food", definition: "https://google.com/search?q=what+does+Les+restes+mean+in+French" },
  { french: "J'ai trop mangé", answers: ["i ate too much",  "i have eaten too much"], hint: "Post-feast regret", definition: "https://google.com/search?q=what+does+J%27ai+trop+mang%C3%A9+mean+in+French" },
  { french: "Je suis plein", answers: ["i am full",  "i'm full"], hint: "Stuffed feeling", definition: "https://google.com/search?q=what+does+Je+suis+plein+mean+in+French" },
  { french: "La sieste", answers: ["the nap",  "nap"], hint: "Afternoon rest", definition: "https://google.com/search?q=what+does+La+sieste+mean+in+French" },
  { french: "Regarder un film de Noël", answers: ["to watch a christmas movie",  "watch a christmas movie"], hint: "Couch activity", definition: "https://google.com/search?q=what+does+Regarder+un+film+de+No%C3%ABl+mean+in+French" },
  { french: "Le film de Noël", answers: ["the christmas movie",  "christmas movie",  "the christmas film"], hint: "Festive cinema", definition: "https://google.com/search?q=what+does+Le+film+de+No%C3%ABl+mean+in+French" },
  { french: "Maman j'ai raté l'avion", answers: ["home alone"], hint: "Famous movie title in French", definition: "https://google.com/search?q=what+does+Maman+j%27ai+rat%C3%A9+l%27avion+mean+in+French" },
  { french: "Le Pôle Express", answers: ["the polar express"], hint: "Train movie title", definition: "https://google.com/search?q=what+does+Le+P%C3%B4le+Express+mean+in+French" },
  { french: "La Reine des neiges", answers: ["frozen",  "the snow queen"], hint: "Icy princess film", definition: "https://google.com/search?q=what+does+La+Reine+des+neiges+mean+in+French" },
  { french: "Les fêtes sont finies", answers: ["the holidays are over"], hint: "Back to routine", definition: "https://google.com/search?q=what+does+Les+f%C3%AAtes+sont+finies+mean+in+French" },
  { french: "À l'année prochaine", answers: ["see you next year",  "until next year"], hint: "Year-end goodbye", definition: "https://google.com/search?q=what+does+%C3%80+l%27ann%C3%A9e+prochaine+mean+in+French" }
];

const newYearsPhrases = [
  { french: "Bonne année", answers: ["happy new year"], hint: "Said when the new year begins", definition: "https://google.com/search?q=what+does+Bonne+ann%C3%A9e+mean+in+French" },
  { french: "Bonne année et bonne santé", answers: ["happy new year and good health"], hint: "A very common wish, literally \"good year and good health\"", definition: "https://google.com/search?q=what+does+Bonne+ann%C3%A9e+et+bonne+sant%C3%A9+mean+in+French" },
  { french: "Je vous souhaite une bonne année", answers: ["i wish you a happy new year"], hint: "Formal: vous + souhaiter", definition: "https://google.com/search?q=what+does+Je+vous+souhaite+une+bonne+ann%C3%A9e+mean+in+French" },
  { french: "Je te souhaite une bonne année", answers: ["i wish you a happy new year"], hint: "Informal: te + souhaiter", definition: "https://google.com/search?q=what+does+Je+te+souhaite+une+bonne+ann%C3%A9e+mean+in+French" },
  { french: "Meilleurs vœux", answers: ["best wishes"], hint: "Often written on greeting cards", definition: "https://google.com/search?q=what+does+Meilleurs+v%C5%93ux+mean+in+French" },
  { french: "Meilleurs vœux pour la nouvelle année", answers: ["best wishes for the new year"], hint: "Vœux is plural and spelled with a ligature", definition: "https://google.com/search?q=what+does+Meilleurs+v%C5%93ux+pour+la+nouvelle+ann%C3%A9e+mean+in+French" },
  { french: "Tous mes vœux de bonheur", answers: ["all my wishes for happiness"], hint: "Tous agrees with the plural vœux", definition: "https://google.com/search?q=what+does+Tous+mes+v%C5%93ux+de+bonheur+mean+in+French" },
  { french: "Que cette année soit merveilleuse", answers: ["may this year be wonderful"], hint: "Que + subjunctive (soit)", definition: "https://google.com/search?q=what+does+Que+cette+ann%C3%A9e+soit+merveilleuse+mean+in+French" },
  { french: "Que tous tes rêves se réalisent", answers: ["may all your dreams come true"], hint: "Subjunctive after que", definition: "https://google.com/search?q=what+does+Que+tous+tes+r%C3%AAves+se+r%C3%A9alisent+mean+in+French" },
  { french: "Je vous présente mes vœux", answers: ["i offer you my best wishes"], hint: "Présenter les vœux is a set phrase", definition: "https://google.com/search?q=what+does+Je+vous+pr%C3%A9sente+mes+v%C5%93ux+mean+in+French" },
  { french: "Bonne et heureuse année", answers: ["a good and happy new year"], hint: "Heureuse means happy", definition: "https://google.com/search?q=what+does+Bonne+et+heureuse+ann%C3%A9e+mean+in+French" },
  { french: "Une année pleine de bonheur", answers: ["a year full of happiness"], hint: "Pleine de means full of", definition: "https://google.com/search?q=what+does+Une+ann%C3%A9e+pleine+de+bonheur+mean+in+French" },
  { french: "Je te souhaite beaucoup de joie", answers: ["i wish you a lot of joy"], hint: "Beaucoup de means a lot of", definition: "https://google.com/search?q=what+does+Je+te+souhaite+beaucoup+de+joie+mean+in+French" },
  { french: "Santé, joie et prospérité", answers: ["health joy and prosperity"], hint: "A classic trio of wishes", definition: "https://google.com/search?q=what+does+Sant%C3%A9%2C+joie+et+prosp%C3%A9rit%C3%A9+mean+in+French" },
  { french: "Que la nouvelle année vous apporte la paix", answers: ["may the new year bring you peace"], hint: "Apporter means to bring", definition: "https://google.com/search?q=what+does+Que+la+nouvelle+ann%C3%A9e+vous+apporte+la+paix+mean+in+French" },
  { french: "Bonne année à toute la famille", answers: ["happy new year to the whole family"], hint: "Toute la agrees with the singular famille", definition: "https://google.com/search?q=what+does+Bonne+ann%C3%A9e+%C3%A0+toute+la+famille+mean+in+French" },
  { french: "Je vous souhaite tout le meilleur", answers: ["i wish you all the best"], hint: "Le meilleur means the best", definition: "https://google.com/search?q=what+does+Je+vous+souhaite+tout+le+meilleur+mean+in+French" },
  { french: "Que l'année soit douce avec toi", answers: ["may the year be kind to you"], hint: "Doux means soft or gentle", definition: "https://google.com/search?q=what+does+Que+l%27ann%C3%A9e+soit+douce+avec+toi+mean+in+French" },
  { french: "Tous mes meilleurs vœux", answers: ["all my best wishes"], hint: "Meilleurs is the plural of meilleur", definition: "https://google.com/search?q=what+does+Tous+mes+meilleurs+v%C5%93ux+mean+in+French" },
  { french: "Bonne année à tous", answers: ["happy new year everyone"], hint: "Tous is pronounced \"tous\" here", definition: "https://google.com/search?q=what+does+Bonne+ann%C3%A9e+%C3%A0+tous+mean+in+French" },
  { french: "Bonne année, mon ami", answers: ["happy new year my friend"], hint: "Mon ami for a male friend", definition: "https://google.com/search?q=what+does+Bonne+ann%C3%A9e%2C+mon+ami+mean+in+French" },
  { french: "Bonne année, ma chérie", answers: ["happy new year my darling"], hint: "Chérie is a term of endearment", definition: "https://google.com/search?q=what+does+Bonne+ann%C3%A9e%2C+ma+ch%C3%A9rie+mean+in+French" },
  { french: "Je pense à vous en cette nouvelle année", answers: ["i am thinking of you in this new year", "i'm thinking of you in this new year"], hint: "Penser à means to think of", definition: "https://google.com/search?q=what+does+Je+pense+%C3%A0+vous+en+cette+nouvelle+ann%C3%A9e+mean+in+French" },
  { french: "Que le bonheur soit avec vous", answers: ["may happiness be with you"], hint: "Que + subjunctive", definition: "https://google.com/search?q=what+does+Que+le+bonheur+soit+avec+vous+mean+in+French" },
  { french: "Une bonne année pleine de surprises", answers: ["a good year full of surprises"], hint: "Surprises is feminine plural", definition: "https://google.com/search?q=what+does+Une+bonne+ann%C3%A9e+pleine+de+surprises+mean+in+French" },
  { french: "Je vous adresse mes meilleurs vœux", answers: ["i send you my best wishes"], hint: "Adresser means to address or send", definition: "https://google.com/search?q=what+does+Je+vous+adresse+mes+meilleurs+v%C5%93ux+mean+in+French" },
  { french: "Une année de santé et de bonheur", answers: ["a year of health and happiness"], hint: "De repeated before each noun", definition: "https://google.com/search?q=what+does+Une+ann%C3%A9e+de+sant%C3%A9+et+de+bonheur+mean+in+French" },
  { french: "Bonne année à vous aussi", answers: ["happy new year to you too"], hint: "Aussi means too", definition: "https://google.com/search?q=what+does+Bonne+ann%C3%A9e+%C3%A0+vous+aussi+mean+in+French" },
  { french: "Je vous souhaite de belles fêtes", answers: ["i wish you happy holidays"], hint: "Fêtes means celebrations or holidays", definition: "https://google.com/search?q=what+does+Je+vous+souhaite+de+belles+f%C3%AAtes+mean+in+French" },
  { french: "Que cette année vous soit favorable", answers: ["may this year be favourable to you"], hint: "Favorable means favourable", definition: "https://google.com/search?q=what+does+Que+cette+ann%C3%A9e+vous+soit+favorable+mean+in+French" },
  { french: "Le compte à rebours commence", answers: ["the countdown begins"], hint: "Un compte à rebours is a countdown", definition: "https://google.com/search?q=what+does+Le+compte+%C3%A0+rebours+commence+mean+in+French" },
  { french: "Dix, neuf, huit, sept, six", answers: ["ten nine eight seven six"], hint: "Counting down from ten", definition: "https://google.com/search?q=what+does+Dix%2C+neuf%2C+huit%2C+sept%2C+six+mean+in+French" },
  { french: "Cinq, quatre, trois, deux, un", answers: ["five four three two one"], hint: "The end of the countdown", definition: "https://google.com/search?q=what+does+Cinq%2C+quatre%2C+trois%2C+deux%2C+un+mean+in+French" },
  { french: "Il est presque minuit", answers: ["it is almost midnight", "it's almost midnight"], hint: "Presque means almost", definition: "https://google.com/search?q=what+does+Il+est+presque+minuit+mean+in+French" },
  { french: "Il reste dix secondes", answers: ["there are ten seconds left"], hint: "Rester means to remain", definition: "https://google.com/search?q=what+does+Il+reste+dix+secondes+mean+in+French" },
  { french: "Il ne reste que cinq minutes", answers: ["there are only five minutes left"], hint: "Ne reste que means only remains", definition: "https://google.com/search?q=what+does+Il+ne+reste+que+cinq+minutes+mean+in+French" },
  { french: "Minuit sonne", answers: ["midnight is striking"], hint: "Sonner means to ring or strike", definition: "https://google.com/search?q=what+does+Minuit+sonne+mean+in+French" },
  { french: "C'est minuit pile", answers: ["it is exactly midnight", "it's exactly midnight"], hint: "Pile means exactly", definition: "https://google.com/search?q=what+does+C%27est+minuit+pile+mean+in+French" },
  { french: "Plus que quelques secondes", answers: ["only a few seconds left"], hint: "Plus que means only", definition: "https://google.com/search?q=what+does+Plus+que+quelques+secondes+mean+in+French" },
  { french: "Tout le monde compte à voix haute", answers: ["everyone is counting out loud"], hint: "À voix haute means out loud", definition: "https://google.com/search?q=what+does+Tout+le+monde+compte+%C3%A0+voix+haute+mean+in+French" },
  { french: "Trois, deux, un, bonne année", answers: ["three two one happy new year"], hint: "The shout at midnight", definition: "https://google.com/search?q=what+does+Trois%2C+deux%2C+un%2C+bonne+ann%C3%A9e+mean+in+French" },
  { french: "L'horloge sonne les douze coups", answers: ["the clock strikes twelve"], hint: "Les douze coups are the twelve strokes", definition: "https://google.com/search?q=what+does+L%27horloge+sonne+les+douze+coups+mean+in+French" },
  { french: "Nous attendons minuit", answers: ["we are waiting for midnight", "we're waiting for midnight"], hint: "Attendre means to wait", definition: "https://google.com/search?q=what+does+Nous+attendons+minuit+mean+in+French" },
  { french: "On regarde le compte à rebours à la télé", answers: ["we are watching the countdown on tv", "we're watching the countdown on tv"], hint: "On often replaces nous", definition: "https://google.com/search?q=what+does+On+regarde+le+compte+%C3%A0+rebours+%C3%A0+la+t%C3%A9l%C3%A9+mean+in+French" },
  { french: "Il est vingt-trois heures cinquante-neuf", answers: ["it is eleven fifty-nine pm", "it's eleven fifty-nine pm"], hint: "23:59 in 24-hour time", definition: "https://google.com/search?q=what+does+Il+est+vingt-trois+heures+cinquante-neuf+mean+in+French" },
  { french: "Le temps passe vite", answers: ["time passes quickly"], hint: "Vite means quickly", definition: "https://google.com/search?q=what+does+Le+temps+passe+vite+mean+in+French" },
  { french: "Plus qu'une minute avant la nouvelle année", answers: ["only one minute until the new year"], hint: "Avant means before", definition: "https://google.com/search?q=what+does+Plus+qu%27une+minute+avant+la+nouvelle+ann%C3%A9e+mean+in+French" },
  { french: "Tout le monde est prêt pour minuit", answers: ["everyone is ready for midnight"], hint: "Prêt means ready", definition: "https://google.com/search?q=what+does+Tout+le+monde+est+pr%C3%AAt+pour+minuit+mean+in+French" },
  { french: "Les douze coups de minuit", answers: ["the twelve strokes of midnight"], hint: "A set phrase for midnight", definition: "https://google.com/search?q=what+does+Les+douze+coups+de+minuit+mean+in+French" },
  { french: "La balle descend sur la place", answers: ["the ball is dropping in the square"], hint: "Descendre means to go down", definition: "https://google.com/search?q=what+does+La+balle+descend+sur+la+place+mean+in+French" },
  { french: "Attendez le décompte", answers: ["wait for the countdown"], hint: "Imperative of attendre", definition: "https://google.com/search?q=what+does+Attendez+le+d%C3%A9compte+mean+in+French" },
  { french: "Le décompte final commence", answers: ["the final countdown begins"], hint: "Final is the same in both languages", definition: "https://google.com/search?q=what+does+Le+d%C3%A9compte+final+commence+mean+in+French" },
  { french: "On y est presque", answers: ["we are almost there", "we're almost there"], hint: "Y refers to the moment", definition: "https://google.com/search?q=what+does+On+y+est+presque+mean+in+French" },
  { french: "C'est l'heure", answers: ["it is time", "it's time"], hint: "L'heure means the hour or time", definition: "https://google.com/search?q=what+does+C%27est+l%27heure+mean+in+French" },
  { french: "Il est minuit passé", answers: ["it is just past midnight", "it's just past midnight"], hint: "Passé means past", definition: "https://google.com/search?q=what+does+Il+est+minuit+pass%C3%A9+mean+in+French" },
  { french: "Nous voilà en nouvelle année", answers: ["here we are in the new year", "here we're in the new year"], hint: "Nous voilà means here we are", definition: "https://google.com/search?q=what+does+Nous+voil%C3%A0+en+nouvelle+ann%C3%A9e+mean+in+French" },
  { french: "L'année vient de commencer", answers: ["the year has just begun"], hint: "Venir de + infinitive means to have just", definition: "https://google.com/search?q=what+does+L%27ann%C3%A9e+vient+de+commencer+mean+in+French" },
  { french: "Une nouvelle année vient de naître", answers: ["a new year has just been born"], hint: "Naître means to be born", definition: "https://google.com/search?q=what+does+Une+nouvelle+ann%C3%A9e+vient+de+na%C3%AEtre+mean+in+French" },
  { french: "Je prends de bonnes résolutions", answers: ["i am making good resolutions", "i'm making good resolutions"], hint: "Prendre une résolution means to make a resolution", definition: "https://google.com/search?q=what+does+Je+prends+de+bonnes+r%C3%A9solutions+mean+in+French" },
  { french: "Cette année, j'arrête de fumer", answers: ["this year i am quitting smoking", "this year i'm quitting smoking"], hint: "Arrêter de + infinitive means to stop", definition: "https://google.com/search?q=what+does+Cette+ann%C3%A9e%2C+j%27arr%C3%AAte+de+fumer+mean+in+French" },
  { french: "Je vais faire plus de sport", answers: ["i am going to exercise more", "i'm going to exercise more"], hint: "Aller + infinitive is the near future", definition: "https://google.com/search?q=what+does+Je+vais+faire+plus+de+sport+mean+in+French" },
  { french: "Je vais manger plus sainement", answers: ["i am going to eat more healthily", "i'm going to eat more healthily"], hint: "Sainement means healthily", definition: "https://google.com/search?q=what+does+Je+vais+manger+plus+sainement+mean+in+French" },
  { french: "Je veux apprendre le français", answers: ["i want to learn french"], hint: "Vouloir + infinitive", definition: "https://google.com/search?q=what+does+Je+veux+apprendre+le+fran%C3%A7ais+mean+in+French" },
  { french: "Je vais lire un livre par mois", answers: ["i am going to read a book a month", "i'm going to read a book a month"], hint: "Par mois means per month", definition: "https://google.com/search?q=what+does+Je+vais+lire+un+livre+par+mois+mean+in+French" },
  { french: "Je vais dormir plus tôt", answers: ["i am going to sleep earlier", "i'm going to sleep earlier"], hint: "Plus tôt means earlier", definition: "https://google.com/search?q=what+does+Je+vais+dormir+plus+t%C3%B4t+mean+in+French" },
  { french: "Je vais boire plus d'eau", answers: ["i am going to drink more water", "i'm going to drink more water"], hint: "Plus de means more of", definition: "https://google.com/search?q=what+does+Je+vais+boire+plus+d%27eau+mean+in+French" },
  { french: "Je veux voyager davantage", answers: ["i want to travel more"], hint: "Davantage means more", definition: "https://google.com/search?q=what+does+Je+veux+voyager+davantage+mean+in+French" },
  { french: "Je veux économiser de l'argent", answers: ["i want to save money"], hint: "Économiser means to save", definition: "https://google.com/search?q=what+does+Je+veux+%C3%A9conomiser+de+l%27argent+mean+in+French" },
  { french: "Je vais passer plus de temps avec ma famille", answers: ["i am going to spend more time with my family", "i'm going to spend more time with my family"], hint: "Passer du temps means to spend time", definition: "https://google.com/search?q=what+does+Je+vais+passer+plus+de+temps+avec+ma+famille+mean+in+French" },
  { french: "Je vais arrêter de procrastiner", answers: ["i am going to stop procrastinating", "i'm going to stop procrastinating"], hint: "Arrêter de + infinitive", definition: "https://google.com/search?q=what+does+Je+vais+arr%C3%AAter+de+procrastiner+mean+in+French" },
  { french: "Cette année, je change de vie", answers: ["this year i am changing my life", "this year i'm changing my life"], hint: "Changer de takes no article", definition: "https://google.com/search?q=what+does+Cette+ann%C3%A9e%2C+je+change+de+vie+mean+in+French" },
  { french: "Je me suis fixé des objectifs", answers: ["i have set goals for myself", "i've set goals for myself"], hint: "Se fixer des objectifs means to set goals", definition: "https://google.com/search?q=what+does+Je+me+suis+fix%C3%A9+des+objectifs+mean+in+French" },
  { french: "Mon objectif est de courir un marathon", answers: ["my goal is to run a marathon"], hint: "Courir means to run", definition: "https://google.com/search?q=what+does+Mon+objectif+est+de+courir+un+marathon+mean+in+French" },
  { french: "Je veux être en meilleure santé", answers: ["i want to be in better health"], hint: "Meilleure agrees with santé", definition: "https://google.com/search?q=what+does+Je+veux+%C3%AAtre+en+meilleure+sant%C3%A9+mean+in+French" },
  { french: "Je vais me coucher avant minuit", answers: ["i am going to go to bed before midnight", "i'm going to go to bed before midnight"], hint: "Se coucher means to go to bed", definition: "https://google.com/search?q=what+does+Je+vais+me+coucher+avant+minuit+mean+in+French" },
  { french: "Je vais passer moins de temps sur mon téléphone", answers: ["i am going to spend less time on my phone", "i'm going to spend less time on my phone"], hint: "Moins de means less", definition: "https://google.com/search?q=what+does+Je+vais+passer+moins+de+temps+sur+mon+t%C3%A9l%C3%A9phone+mean+in+French" },
  { french: "Je veux trouver un nouvel emploi", answers: ["i want to find a new job"], hint: "Nouvel is used before a vowel sound", definition: "https://google.com/search?q=what+does+Je+veux+trouver+un+nouvel+emploi+mean+in+French" },
  { french: "Je vais me remettre au sport", answers: ["i am going to get back into sports", "i'm going to get back into sports"], hint: "Se remettre à means to get back to", definition: "https://google.com/search?q=what+does+Je+vais+me+remettre+au+sport+mean+in+French" },
  { french: "Je vais apprendre à jouer de la guitare", answers: ["i am going to learn to play the guitar", "i'm going to learn to play the guitar"], hint: "Jouer de for instruments", definition: "https://google.com/search?q=what+does+Je+vais+apprendre+%C3%A0+jouer+de+la+guitare+mean+in+French" },
  { french: "Je tiendrai mes résolutions cette fois", answers: ["i will keep my resolutions this time", "i'll keep my resolutions this time"], hint: "Tiendrai is future of tenir", definition: "https://google.com/search?q=what+does+Je+tiendrai+mes+r%C3%A9solutions+cette+fois+mean+in+French" },
  { french: "Je n'abandonnerai pas", answers: ["i will not give up", "i'll not give up"], hint: "Abandonner means to give up", definition: "https://google.com/search?q=what+does+Je+n%27abandonnerai+pas+mean+in+French" },
  { french: "Je vais commencer un régime", answers: ["i am going to start a diet", "i'm going to start a diet"], hint: "Un régime means a diet", definition: "https://google.com/search?q=what+does+Je+vais+commencer+un+r%C3%A9gime+mean+in+French" },
  { french: "Je vais être plus patient", answers: ["i am going to be more patient", "i'm going to be more patient"], hint: "Patient is masculine here", definition: "https://google.com/search?q=what+does+Je+vais+%C3%AAtre+plus+patient+mean+in+French" },
  { french: "Je vais prendre soin de moi", answers: ["i am going to take care of myself", "i'm going to take care of myself"], hint: "Prendre soin de means to take care of", definition: "https://google.com/search?q=what+does+Je+vais+prendre+soin+de+moi+mean+in+French" },
  { french: "Cette année sera la bonne", answers: ["this year will be the one"], hint: "Literally \"this year will be the good one\"", definition: "https://google.com/search?q=what+does+Cette+ann%C3%A9e+sera+la+bonne+mean+in+French" },
  { french: "Je me promets de ne plus mentir", answers: ["i promise myself not to lie anymore"], hint: "Ne plus means no longer", definition: "https://google.com/search?q=what+does+Je+me+promets+de+ne+plus+mentir+mean+in+French" },
  { french: "Je vais enfin ranger ma chambre", answers: ["i am finally going to tidy my room", "i'm finally going to tidy my room"], hint: "Ranger means to tidy", definition: "https://google.com/search?q=what+does+Je+vais+enfin+ranger+ma+chambre+mean+in+French" },
  { french: "Quelle est ta résolution", answers: ["what is your resolution", "what's your resolution"], hint: "Quelle agrees with résolution", definition: "https://google.com/search?q=what+does+Quelle+est+ta+r%C3%A9solution+mean+in+French" },
  { french: "Quelles sont tes bonnes résolutions", answers: ["what are your good resolutions"], hint: "Quelles is feminine plural", definition: "https://google.com/search?q=what+does+Quelles+sont+tes+bonnes+r%C3%A9solutions+mean+in+French" },
  { french: "As-tu pris de bonnes résolutions", answers: ["have you made any good resolutions"], hint: "Passé composé with avoir", definition: "https://google.com/search?q=what+does+As-tu+pris+de+bonnes+r%C3%A9solutions+mean+in+French" },
  { french: "Les résolutions ne durent jamais longtemps", answers: ["resolutions never last long"], hint: "Durer means to last", definition: "https://google.com/search?q=what+does+Les+r%C3%A9solutions+ne+durent+jamais+longtemps+mean+in+French" },
  { french: "On fait la fête ce soir", answers: ["we are partying tonight", "we're partying tonight"], hint: "Faire la fête means to party", definition: "https://google.com/search?q=what+does+On+fait+la+f%C3%AAte+ce+soir+mean+in+French" },
  { french: "Nous organisons une soirée", answers: ["we are hosting a party", "we're hosting a party"], hint: "Organiser means to organize", definition: "https://google.com/search?q=what+does+Nous+organisons+une+soir%C3%A9e+mean+in+French" },
  { french: "La fête commence à vingt heures", answers: ["the party starts at eight pm"], hint: "Commencer à means to start at", definition: "https://google.com/search?q=what+does+La+f%C3%AAte+commence+%C3%A0+vingt+heures+mean+in+French" },
  { french: "Qui apporte le gâteau", answers: ["who is bringing the cake", "who's bringing the cake"], hint: "Apporter means to bring", definition: "https://google.com/search?q=what+does+Qui+apporte+le+g%C3%A2teau+mean+in+French" },
  { french: "J'apporte une bouteille de champagne", answers: ["i am bringing a bottle of champagne", "i'm bringing a bottle of champagne"], hint: "Une bouteille is feminine", definition: "https://google.com/search?q=what+does+J%27apporte+une+bouteille+de+champagne+mean+in+French" },
  { french: "Le champagne est au frais", answers: ["the champagne is chilled"], hint: "Au frais means in the cool", definition: "https://google.com/search?q=what+does+Le+champagne+est+au+frais+mean+in+French" },
  { french: "Trinquons à la nouvelle année", answers: ["let's toast to the new year"], hint: "Trinquer means to clink glasses", definition: "https://google.com/search?q=what+does+Trinquons+%C3%A0+la+nouvelle+ann%C3%A9e+mean+in+French" },
  { french: "À votre santé", answers: ["to your health"], hint: "A classic toast", definition: "https://google.com/search?q=what+does+%C3%80+votre+sant%C3%A9+mean+in+French" },
  { french: "À la tienne", answers: ["cheers"], hint: "Said to one person informally", definition: "https://google.com/search?q=what+does+%C3%80+la+tienne+mean+in+French" },
  { french: "Santé", answers: ["cheers"], hint: "Literally \"health\"", definition: "https://google.com/search?q=what+does+Sant%C3%A9+mean+in+French" },
  { french: "Levons nos verres", answers: ["let's raise our glasses"], hint: "Lever means to raise", definition: "https://google.com/search?q=what+does+Levons+nos+verres+mean+in+French" },
  { french: "Je lève mon verre à l'année qui commence", answers: ["i raise my glass to the year that is beginning"], hint: "Qui commence is a relative clause", definition: "https://google.com/search?q=what+does+Je+l%C3%A8ve+mon+verre+%C3%A0+l%27ann%C3%A9e+qui+commence+mean+in+French" },
  { french: "Qui veut du champagne", answers: ["who wants some champagne"], hint: "Du is a partitive article", definition: "https://google.com/search?q=what+does+Qui+veut+du+champagne+mean+in+French" },
  { french: "Je prendrais un verre de vin", answers: ["i would have a glass of wine"], hint: "Conditional of prendre", definition: "https://google.com/search?q=what+does+Je+prendrais+un+verre+de+vin+mean+in+French" },
  { french: "Le repas du réveillon est prêt", answers: ["the new year's eve dinner is ready"], hint: "Le réveillon is the festive eve meal", definition: "https://google.com/search?q=what+does+Le+repas+du+r%C3%A9veillon+est+pr%C3%AAt+mean+in+French" },
  { french: "Au menu ce soir, du foie gras", answers: ["on the menu tonight foie gras"], hint: "Au menu means on the menu", definition: "https://google.com/search?q=what+does+Au+menu+ce+soir%2C+du+foie+gras+mean+in+French" },
  { french: "Nous mangeons des huîtres", answers: ["we are eating oysters", "we're eating oysters"], hint: "Huître has a circumflex", definition: "https://google.com/search?q=what+does+Nous+mangeons+des+hu%C3%AEtres+mean+in+French" },
  { french: "Il y a du saumon fumé", answers: ["there is smoked salmon", "there's smoked salmon"], hint: "Fumé means smoked", definition: "https://google.com/search?q=what+does+Il+y+a+du+saumon+fum%C3%A9+mean+in+French" },
  { french: "Le dessert est une bûche glacée", answers: ["dessert is an ice cream log cake"], hint: "Une bûche means a log", definition: "https://google.com/search?q=what+does+Le+dessert+est+une+b%C3%BBche+glac%C3%A9e+mean+in+French" },
  { french: "Servez-vous", answers: ["help yourselves"], hint: "Imperative of se servir", definition: "https://google.com/search?q=what+does+Servez-vous+mean+in+French" },
  { french: "Reprenez un peu de gâteau", answers: ["have a little more cake"], hint: "Reprendre means to have more", definition: "https://google.com/search?q=what+does+Reprenez+un+peu+de+g%C3%A2teau+mean+in+French" },
  { french: "Je n'ai plus faim", answers: ["i am not hungry anymore", "i'm not hungry anymore"], hint: "Ne plus means no longer", definition: "https://google.com/search?q=what+does+Je+n%27ai+plus+faim+mean+in+French" },
  { french: "J'ai trop mangé", answers: ["i ate too much"], hint: "Passé composé of manger", definition: "https://google.com/search?q=what+does+J%27ai+trop+mang%C3%A9+mean+in+French" },
  { french: "Qui a fait ce gâteau", answers: ["who made this cake"], hint: "Passé composé of faire", definition: "https://google.com/search?q=what+does+Qui+a+fait+ce+g%C3%A2teau+mean+in+French" },
  { french: "Les canapés sont délicieux", answers: ["the canapés are delicious"], hint: "Délicieux means delicious", definition: "https://google.com/search?q=what+does+Les+canap%C3%A9s+sont+d%C3%A9licieux+mean+in+French" },
  { french: "La musique est trop forte", answers: ["the music is too loud"], hint: "Fort means loud or strong", definition: "https://google.com/search?q=what+does+La+musique+est+trop+forte+mean+in+French" },
  { french: "Mettez de la musique", answers: ["put some music on"], hint: "Mettre means to put", definition: "https://google.com/search?q=what+does+Mettez+de+la+musique+mean+in+French" },
  { french: "On danse toute la nuit", answers: ["we are dancing all night", "we're dancing all night"], hint: "Toute la nuit means all night", definition: "https://google.com/search?q=what+does+On+danse+toute+la+nuit+mean+in+French" },
  { french: "Allons danser", answers: ["let's go dance"], hint: "Nous form of aller in the imperative", definition: "https://google.com/search?q=what+does+Allons+danser+mean+in+French" },
  { french: "Tu veux danser avec moi", answers: ["do you want to dance with me"], hint: "Avec moi means with me", definition: "https://google.com/search?q=what+does+Tu+veux+danser+avec+moi+mean+in+French" },
  { french: "Quelle belle soirée", answers: ["what a lovely evening"], hint: "Quelle belle is an exclamation", definition: "https://google.com/search?q=what+does+Quelle+belle+soir%C3%A9e+mean+in+French" },
  { french: "Les invités arrivent", answers: ["the guests are arriving"], hint: "Invité means guest", definition: "https://google.com/search?q=what+does+Les+invit%C3%A9s+arrivent+mean+in+French" },
  { french: "Les feux d'artifice sont magnifiques", answers: ["the fireworks are magnificent"], hint: "Feux d'artifice means fireworks", definition: "https://google.com/search?q=what+does+Les+feux+d%27artifice+sont+magnifiques+mean+in+French" },
  { french: "Regarde le ciel", answers: ["look at the sky"], hint: "Imperative of regarder", definition: "https://google.com/search?q=what+does+Regarde+le+ciel+mean+in+French" },
  { french: "Quel beau feu d'artifice", answers: ["what a beautiful firework"], hint: "Quel agrees with feu", definition: "https://google.com/search?q=what+does+Quel+beau+feu+d%27artifice+mean+in+French" },
  { french: "Le ciel est plein d'étoiles", answers: ["the sky is full of stars"], hint: "Une étoile is a star", definition: "https://google.com/search?q=what+does+Le+ciel+est+plein+d%27%C3%A9toiles+mean+in+French" },
  { french: "Ça explose de partout", answers: ["it is exploding everywhere", "it's exploding everywhere"], hint: "De partout means from everywhere", definition: "https://google.com/search?q=what+does+%C3%87a+explose+de+partout+mean+in+French" },
  { french: "Les enfants adorent les pétards", answers: ["children love firecrackers"], hint: "Un pétard is a firecracker", definition: "https://google.com/search?q=what+does+Les+enfants+adorent+les+p%C3%A9tards+mean+in+French" },
  { french: "Attention aux pétards", answers: ["watch out for the firecrackers"], hint: "Attention à means beware of", definition: "https://google.com/search?q=what+does+Attention+aux+p%C3%A9tards+mean+in+French" },
  { french: "Les confettis tombent du plafond", answers: ["confetti is falling from the ceiling"], hint: "Le plafond is the ceiling", definition: "https://google.com/search?q=what+does+Les+confettis+tombent+du+plafond+mean+in+French" },
  { french: "Mets ton chapeau de fête", answers: ["put on your party hat"], hint: "Un chapeau is a hat", definition: "https://google.com/search?q=what+does+Mets+ton+chapeau+de+f%C3%AAte+mean+in+French" },
  { french: "Je souffle dans le mirliton", answers: ["i am blowing the party horn", "i'm blowing the party horn"], hint: "Un mirliton is a noisemaker", definition: "https://google.com/search?q=what+does+Je+souffle+dans+le+mirliton+mean+in+French" },
  { french: "Il y a des serpentins partout", answers: ["there are streamers everywhere"], hint: "Un serpentin is a streamer", definition: "https://google.com/search?q=what+does+Il+y+a+des+serpentins+partout+mean+in+French" },
  { french: "La salle est décorée de ballons", answers: ["the room is decorated with balloons"], hint: "Décorer de means to decorate with", definition: "https://google.com/search?q=what+does+La+salle+est+d%C3%A9cor%C3%A9e+de+ballons+mean+in+French" },
  { french: "Les guirlandes brillent", answers: ["the garlands are shining"], hint: "Une guirlande is a string of lights or garland", definition: "https://google.com/search?q=what+does+Les+guirlandes+brillent+mean+in+French" },
  { french: "Les lumières scintillent", answers: ["the lights are sparkling"], hint: "Scintiller means to sparkle", definition: "https://google.com/search?q=what+does+Les+lumi%C3%A8res+scintillent+mean+in+French" },
  { french: "La décoration est dorée et argentée", answers: ["the decoration is gold and silver"], hint: "Doré means golden", definition: "https://google.com/search?q=what+does+La+d%C3%A9coration+est+dor%C3%A9e+et+argent%C3%A9e+mean+in+French" },
  { french: "Les paillettes sont partout", answers: ["there is glitter everywhere", "there's glitter everywhere"], hint: "Une paillette is a sequin or glitter", definition: "https://google.com/search?q=what+does+Les+paillettes+sont+partout+mean+in+French" },
  { french: "Les gens crient de joie", answers: ["people are shouting for joy"], hint: "Crier means to shout", definition: "https://google.com/search?q=what+does+Les+gens+crient+de+joie+mean+in+French" },
  { french: "Tout le monde applaudit", answers: ["everyone is applauding"], hint: "Applaudir means to clap", definition: "https://google.com/search?q=what+does+Tout+le+monde+applaudit+mean+in+French" },
  { french: "Les cloches sonnent", answers: ["the bells are ringing"], hint: "Une cloche is a bell", definition: "https://google.com/search?q=what+does+Les+cloches+sonnent+mean+in+French" },
  { french: "On entend les klaxons dans la rue", answers: ["we can hear the horns in the street"], hint: "Un klaxon is a car horn", definition: "https://google.com/search?q=what+does+On+entend+les+klaxons+dans+la+rue+mean+in+French" },
  { french: "La rue est pleine de monde", answers: ["the street is full of people"], hint: "Plein de monde means crowded", definition: "https://google.com/search?q=what+does+La+rue+est+pleine+de+monde+mean+in+French" },
  { french: "Il y a un grand spectacle au centre-ville", answers: ["there is a big show downtown", "there's a big show downtown"], hint: "Le centre-ville means downtown", definition: "https://google.com/search?q=what+does+Il+y+a+un+grand+spectacle+au+centre-ville+mean+in+French" },
  { french: "Le feu d'artifice dure vingt minutes", answers: ["the fireworks last twenty minutes"], hint: "Durer means to last", definition: "https://google.com/search?q=what+does+Le+feu+d%27artifice+dure+vingt+minutes+mean+in+French" },
  { french: "La foule chante", answers: ["the crowd is singing"], hint: "La foule means the crowd", definition: "https://google.com/search?q=what+does+La+foule+chante+mean+in+French" },
  { french: "Nous chantons tous ensemble", answers: ["we are all singing together", "we're all singing together"], hint: "Ensemble means together", definition: "https://google.com/search?q=what+does+Nous+chantons+tous+ensemble+mean+in+French" },
  { french: "Cette année a passé trop vite", answers: ["this year went by too fast"], hint: "Passer means to pass", definition: "https://google.com/search?q=what+does+Cette+ann%C3%A9e+a+pass%C3%A9+trop+vite+mean+in+French" },
  { french: "Quelle année incroyable", answers: ["what an incredible year"], hint: "Incroyable means incredible", definition: "https://google.com/search?q=what+does+Quelle+ann%C3%A9e+incroyable+mean+in+French" },
  { french: "Je repense à cette année", answers: ["i am thinking back on this year", "i'm thinking back on this year"], hint: "Repenser à means to think back on", definition: "https://google.com/search?q=what+does+Je+repense+%C3%A0+cette+ann%C3%A9e+mean+in+French" },
  { french: "L'année dernière était difficile", answers: ["last year was difficult"], hint: "Dernier means last", definition: "https://google.com/search?q=what+does+L%27ann%C3%A9e+derni%C3%A8re+%C3%A9tait+difficile+mean+in+French" },
  { french: "J'ai appris beaucoup de choses cette année", answers: ["i learned a lot of things this year"], hint: "Appris is the past participle of apprendre", definition: "https://google.com/search?q=what+does+J%27ai+appris+beaucoup+de+choses+cette+ann%C3%A9e+mean+in+French" },
  { french: "J'ai rencontré des gens formidables", answers: ["i met some great people"], hint: "Rencontrer means to meet", definition: "https://google.com/search?q=what+does+J%27ai+rencontr%C3%A9+des+gens+formidables+mean+in+French" },
  { french: "Cette année, j'ai beaucoup voyagé", answers: ["this year i traveled a lot"], hint: "Voyager is a regular -er verb", definition: "https://google.com/search?q=what+does+Cette+ann%C3%A9e%2C+j%27ai+beaucoup+voyag%C3%A9+mean+in+French" },
  { french: "J'ai changé de travail cette année", answers: ["i changed jobs this year"], hint: "Changer de means to change", definition: "https://google.com/search?q=what+does+J%27ai+chang%C3%A9+de+travail+cette+ann%C3%A9e+mean+in+French" },
  { french: "Nous avons déménagé en juin", answers: ["we moved in june"], hint: "Déménager means to move house", definition: "https://google.com/search?q=what+does+Nous+avons+d%C3%A9m%C3%A9nag%C3%A9+en+juin+mean+in+French" },
  { french: "Mon plus beau souvenir de l'année", answers: ["my best memory of the year"], hint: "Un souvenir is a memory", definition: "https://google.com/search?q=what+does+Mon+plus+beau+souvenir+de+l%27ann%C3%A9e+mean+in+French" },
  { french: "Ce fut une année riche en émotions", answers: ["it was a year rich in emotions"], hint: "Fut is the passé simple of être", definition: "https://google.com/search?q=what+does+Ce+fut+une+ann%C3%A9e+riche+en+%C3%A9motions+mean+in+French" },
  { french: "C'était une année exceptionnelle", answers: ["it was an exceptional year"], hint: "Imparfait of être", definition: "https://google.com/search?q=what+does+C%27%C3%A9tait+une+ann%C3%A9e+exceptionnelle+mean+in+French" },
  { french: "Quelle a été ta meilleure surprise", answers: ["what was your best surprise"], hint: "Passé composé of être", definition: "https://google.com/search?q=what+does+Quelle+a+%C3%A9t%C3%A9+ta+meilleure+surprise+mean+in+French" },
  { french: "Je suis fier de moi", answers: ["i am proud of myself", "i'm proud of myself"], hint: "Fier means proud", definition: "https://google.com/search?q=what+does+Je+suis+fier+de+moi+mean+in+French" },
  { french: "Je tourne la page", answers: ["i am turning the page", "i'm turning the page"], hint: "Tourner la page means to move on", definition: "https://google.com/search?q=what+does+Je+tourne+la+page+mean+in+French" },
  { french: "Adieu l'ancienne année", answers: ["goodbye old year"], hint: "Ancien before a noun means former", definition: "https://google.com/search?q=what+does+Adieu+l%27ancienne+ann%C3%A9e+mean+in+French" },
  { french: "Je laisse le passé derrière moi", answers: ["i am leaving the past behind me", "i'm leaving the past behind me"], hint: "Derrière means behind", definition: "https://google.com/search?q=what+does+Je+laisse+le+pass%C3%A9+derri%C3%A8re+moi+mean+in+French" },
  { french: "Un an de plus", answers: ["one more year"], hint: "De plus means more", definition: "https://google.com/search?q=what+does+Un+an+de+plus+mean+in+French" },
  { french: "J'ai un an de plus", answers: ["i am a year older", "i'm a year older"], hint: "Avoir un an de plus", definition: "https://google.com/search?q=what+does+J%27ai+un+an+de+plus+mean+in+French" },
  { french: "Les mois ont filé", answers: ["the months flew by"], hint: "Filer means to fly by", definition: "https://google.com/search?q=what+does+Les+mois+ont+fil%C3%A9+mean+in+French" },
  { french: "C'était la meilleure année de ma vie", answers: ["it was the best year of my life"], hint: "Superlative with la meilleure", definition: "https://google.com/search?q=what+does+C%27%C3%A9tait+la+meilleure+ann%C3%A9e+de+ma+vie+mean+in+French" },
  { french: "Qu'est-ce que tu retiens de cette année", answers: ["what do you take away from this year"], hint: "Retenir means to retain", definition: "https://google.com/search?q=what+does+Qu%27est-ce+que+tu+retiens+de+cette+ann%C3%A9e+mean+in+French" },
  { french: "Je garde de beaux souvenirs", answers: ["i am keeping beautiful memories", "i'm keeping beautiful memories"], hint: "Garder means to keep", definition: "https://google.com/search?q=what+does+Je+garde+de+beaux+souvenirs+mean+in+French" },
  { french: "Tout a changé en douze mois", answers: ["everything changed in twelve months"], hint: "Douze mois means twelve months", definition: "https://google.com/search?q=what+does+Tout+a+chang%C3%A9+en+douze+mois+mean+in+French" },
  { french: "Le premier janvier est un jour férié", answers: ["the first of january is a public holiday"], hint: "Férié means a public holiday", definition: "https://google.com/search?q=what+does+Le+premier+janvier+est+un+jour+f%C3%A9ri%C3%A9+mean+in+French" },
  { french: "Le Jour de l'An", answers: ["new year's day"], hint: "Literally \"day of the year\"", definition: "https://google.com/search?q=what+does+Le+Jour+de+l%27An+mean+in+French" },
  { french: "Le réveillon du Nouvel An", answers: ["new year's eve"], hint: "Réveillon comes from réveiller", definition: "https://google.com/search?q=what+does+Le+r%C3%A9veillon+du+Nouvel+An+mean+in+French" },
  { french: "La Saint-Sylvestre", answers: ["new year's eve"], hint: "The saint's day for December 31", definition: "https://google.com/search?q=what+does+La+Saint-Sylvestre+mean+in+French" },
  { french: "Nous fêtons le réveillon en famille", answers: ["we celebrate new year's eve with family"], hint: "Fêter means to celebrate", definition: "https://google.com/search?q=what+does+Nous+f%C3%AAtons+le+r%C3%A9veillon+en+famille+mean+in+French" },
  { french: "Les grands-parents nous rendent visite", answers: ["the grandparents are visiting us"], hint: "Rendre visite à means to visit someone", definition: "https://google.com/search?q=what+does+Les+grands-parents+nous+rendent+visite+mean+in+French" },
  { french: "On se fait la bise à minuit", answers: ["we kiss each other on the cheek at midnight"], hint: "La bise is the cheek kiss", definition: "https://google.com/search?q=what+does+On+se+fait+la+bise+%C3%A0+minuit+mean+in+French" },
  { french: "On s'embrasse à minuit", answers: ["we kiss each other at midnight"], hint: "S'embrasser means to kiss", definition: "https://google.com/search?q=what+does+On+s%27embrasse+%C3%A0+minuit+mean+in+French" },
  { french: "Je reçois mes étrennes", answers: ["i am getting my new year's gift", "i'm getting my new year's gift"], hint: "Les étrennes are new year's gifts", definition: "https://google.com/search?q=what+does+Je+re%C3%A7ois+mes+%C3%A9trennes+mean+in+French" },
  { french: "Les enfants reçoivent des étrennes", answers: ["the children receive new year's gifts"], hint: "Recevoir means to receive", definition: "https://google.com/search?q=what+does+Les+enfants+re%C3%A7oivent+des+%C3%A9trennes+mean+in+French" },
  { french: "Papa raconte des blagues", answers: ["dad tells jokes"], hint: "Une blague is a joke", definition: "https://google.com/search?q=what+does+Papa+raconte+des+blagues+mean+in+French" },
  { french: "Maman prépare le repas depuis ce matin", answers: ["mom has been preparing the meal since this morning"], hint: "Depuis means since", definition: "https://google.com/search?q=what+does+Maman+pr%C3%A9pare+le+repas+depuis+ce+matin+mean+in+French" },
  { french: "On appelle ses amis pour leur souhaiter une bonne année", answers: ["we call our friends to wish them a happy new year"], hint: "Leur is an indirect object pronoun", definition: "https://google.com/search?q=what+does+On+appelle+ses+amis+pour+leur+souhaiter+une+bonne+ann%C3%A9e+mean+in+French" },
  { french: "J'envoie des cartes de vœux", answers: ["i am sending greeting cards", "i'm sending greeting cards"], hint: "Une carte de vœux is a greeting card", definition: "https://google.com/search?q=what+does+J%27envoie+des+cartes+de+v%C5%93ux+mean+in+French" },
  { french: "J'ai reçu une carte de ma tante", answers: ["i received a card from my aunt"], hint: "Reçu is the past participle of recevoir", definition: "https://google.com/search?q=what+does+J%27ai+re%C3%A7u+une+carte+de+ma+tante+mean+in+French" },
  { french: "Nous rendons visite à nos voisins", answers: ["we are visiting our neighbours", "we're visiting our neighbours"], hint: "Un voisin is a neighbour", definition: "https://google.com/search?q=what+does+Nous+rendons+visite+%C3%A0+nos+voisins+mean+in+French" },
  { french: "La famille se réunit autour de la table", answers: ["the family gathers around the table"], hint: "Se réunir means to gather", definition: "https://google.com/search?q=what+does+La+famille+se+r%C3%A9unit+autour+de+la+table+mean+in+French" },
  { french: "Tout le monde est de bonne humeur", answers: ["everyone is in a good mood"], hint: "De bonne humeur means in a good mood", definition: "https://google.com/search?q=what+does+Tout+le+monde+est+de+bonne+humeur+mean+in+French" },
  { french: "Nous jouons aux cartes", answers: ["we are playing cards", "we're playing cards"], hint: "Jouer à for games", definition: "https://google.com/search?q=what+does+Nous+jouons+aux+cartes+mean+in+French" },
  { french: "On joue à des jeux de société", answers: ["we are playing board games", "we're playing board games"], hint: "Un jeu de société is a board game", definition: "https://google.com/search?q=what+does+On+joue+%C3%A0+des+jeux+de+soci%C3%A9t%C3%A9+mean+in+French" },
  { french: "Nous regardons un film en famille", answers: ["we are watching a movie as a family", "we're watching a movie as a family"], hint: "En famille means as a family", definition: "https://google.com/search?q=what+does+Nous+regardons+un+film+en+famille+mean+in+French" },
  { french: "Les enfants restent debout jusqu'à minuit", answers: ["the children are staying up until midnight"], hint: "Rester debout means to stay up", definition: "https://google.com/search?q=what+does+Les+enfants+restent+debout+jusqu%27%C3%A0+minuit+mean+in+French" },
  { french: "Le petit s'est endormi sur le canapé", answers: ["the little one fell asleep on the sofa"], hint: "S'endormir means to fall asleep", definition: "https://google.com/search?q=what+does+Le+petit+s%27est+endormi+sur+le+canap%C3%A9+mean+in+French" },
  { french: "Au Québec, on fête le Nouvel An avec des amis", answers: ["in quebec we celebrate new year's with friends"], hint: "Au Québec, not en Québec", definition: "https://google.com/search?q=what+does+Au+Qu%C3%A9bec%2C+on+f%C3%AAte+le+Nouvel+An+avec+des+amis+mean+in+French" },
  { french: "On mange de la tourtière", answers: ["we are eating tourtière", "we're eating tourtière"], hint: "A traditional Québécois meat pie", definition: "https://google.com/search?q=what+does+On+mange+de+la+tourti%C3%A8re+mean+in+French" },
  { french: "Les Français mangent des lentilles pour avoir de la chance", answers: ["the french eat lentils for good luck"], hint: "Une lentille is a lentil", definition: "https://google.com/search?q=what+does+Les+Fran%C3%A7ais+mangent+des+lentilles+pour+avoir+de+la+chance+mean+in+French" },
  { french: "Il faut manger douze grains de raisin", answers: ["you have to eat twelve grapes"], hint: "Un grain de raisin is a grape", definition: "https://google.com/search?q=what+does+Il+faut+manger+douze+grains+de+raisin+mean+in+French" },
  { french: "On porte des vêtements neufs", answers: ["we wear new clothes"], hint: "Neuf means brand new", definition: "https://google.com/search?q=what+does+On+porte+des+v%C3%AAtements+neufs+mean+in+French" },
  { french: "Il faut embrasser quelqu'un à minuit", answers: ["you have to kiss someone at midnight"], hint: "Il faut means it is necessary", definition: "https://google.com/search?q=what+does+Il+faut+embrasser+quelqu%27un+%C3%A0+minuit+mean+in+French" },
  { french: "Il faut commencer l'année du bon pied", answers: ["you have to start the year on the right foot"], hint: "Du bon pied means on the right foot", definition: "https://google.com/search?q=what+does+Il+faut+commencer+l%27ann%C3%A9e+du+bon+pied+mean+in+French" },
  { french: "Le premier de l'an, on rend visite à la famille", answers: ["on new year's day we visit family"], hint: "Le premier de l'an is a name for Jan 1", definition: "https://google.com/search?q=what+does+Le+premier+de+l%27an%2C+on+rend+visite+%C3%A0+la+famille+mean+in+French" },
  { french: "Je rentre tard", answers: ["i am coming home late", "i'm coming home late"], hint: "Rentrer means to go home", definition: "https://google.com/search?q=what+does+Je+rentre+tard+mean+in+French" },
  { french: "Je suis très fatigué", answers: ["i am very tired", "i'm very tired"], hint: "Fatigué means tired", definition: "https://google.com/search?q=what+does+Je+suis+tr%C3%A8s+fatigu%C3%A9+mean+in+French" },
  { french: "J'ai mal à la tête", answers: ["i have a headache", "i've a headache"], hint: "Avoir mal à means to hurt", definition: "https://google.com/search?q=what+does+J%27ai+mal+%C3%A0+la+t%C3%AAte+mean+in+French" },
  { french: "Je ne me sens pas bien", answers: ["i do not feel well", "i don't feel well"], hint: "Se sentir means to feel", definition: "https://google.com/search?q=what+does+Je+ne+me+sens+pas+bien+mean+in+French" },
  { french: "J'ai la gueule de bois", answers: ["i have a hangover", "i've a hangover"], hint: "Informal: literally \"wooden mouth\"", definition: "https://google.com/search?q=what+does+J%27ai+la+gueule+de+bois+mean+in+French" },
  { french: "J'ai besoin de dormir", answers: ["i need to sleep"], hint: "Avoir besoin de means to need", definition: "https://google.com/search?q=what+does+J%27ai+besoin+de+dormir+mean+in+French" },
  { french: "Je dors toute la journée", answers: ["i am sleeping all day", "i'm sleeping all day"], hint: "Toute la journée means all day", definition: "https://google.com/search?q=what+does+Je+dors+toute+la+journ%C3%A9e+mean+in+French" },
  { french: "Il fait très froid dehors", answers: ["it is very cold outside", "it's very cold outside"], hint: "Dehors means outside", definition: "https://google.com/search?q=what+does+Il+fait+tr%C3%A8s+froid+dehors+mean+in+French" },
  { french: "Il neige ce soir", answers: ["it is snowing tonight", "it's snowing tonight"], hint: "Il neige is an impersonal verb", definition: "https://google.com/search?q=what+does+Il+neige+ce+soir+mean+in+French" },
  { french: "La neige tombe doucement", answers: ["the snow is falling gently"], hint: "Doucement means gently", definition: "https://google.com/search?q=what+does+La+neige+tombe+doucement+mean+in+French" },
  { french: "Il y a de la glace sur la route", answers: ["there is ice on the road", "there's ice on the road"], hint: "La glace means ice", definition: "https://google.com/search?q=what+does+Il+y+a+de+la+glace+sur+la+route+mean+in+French" },
  { french: "Mets ton manteau et ton bonnet", answers: ["put on your coat and your hat"], hint: "Un bonnet is a knit hat", definition: "https://google.com/search?q=what+does+Mets+ton+manteau+et+ton+bonnet+mean+in+French" },
  { french: "N'oublie pas ton écharpe", answers: ["don't forget your scarf"], hint: "Une écharpe is a scarf", definition: "https://google.com/search?q=what+does+N%27oublie+pas+ton+%C3%A9charpe+mean+in+French" },
  { french: "Il fait moins vingt degrés", answers: ["it is minus twenty degrees", "it's minus twenty degrees"], hint: "Moins means minus", definition: "https://google.com/search?q=what+does+Il+fait+moins+vingt+degr%C3%A9s+mean+in+French" },
  { french: "Il fait nuit noire", answers: ["it is pitch dark", "it's pitch dark"], hint: "Literally \"black night\"", definition: "https://google.com/search?q=what+does+Il+fait+nuit+noire+mean+in+French" },
  { french: "La lune est pleine", answers: ["the moon is full"], hint: "Plein means full", definition: "https://google.com/search?q=what+does+La+lune+est+pleine+mean+in+French" },
  { french: "Les étoiles brillent dans le ciel", answers: ["the stars are shining in the sky"], hint: "Briller means to shine", definition: "https://google.com/search?q=what+does+Les+%C3%A9toiles+brillent+dans+le+ciel+mean+in+French" },
  { french: "Nous sortons dans la rue", answers: ["we are going out into the street", "we're going out into the street"], hint: "Sortir means to go out", definition: "https://google.com/search?q=what+does+Nous+sortons+dans+la+rue+mean+in+French" },
  { french: "La ville ne dort jamais ce soir", answers: ["the city never sleeps tonight"], hint: "Ne jamais means never", definition: "https://google.com/search?q=what+does+La+ville+ne+dort+jamais+ce+soir+mean+in+French" },
  { french: "On patine sur la patinoire", answers: ["we are skating on the rink", "we're skating on the rink"], hint: "Une patinoire is a skating rink", definition: "https://google.com/search?q=what+does+On+patine+sur+la+patinoire+mean+in+French" },
  { french: "Les routes sont glissantes", answers: ["the roads are slippery"], hint: "Glissant means slippery", definition: "https://google.com/search?q=what+does+Les+routes+sont+glissantes+mean+in+French" },
  { french: "Nous prenons un taxi pour rentrer", answers: ["we are taking a taxi to get home", "we're taking a taxi to get home"], hint: "Prendre un taxi", definition: "https://google.com/search?q=what+does+Nous+prenons+un+taxi+pour+rentrer+mean+in+French" },
  { french: "Le métro est gratuit cette nuit", answers: ["the subway is free tonight"], hint: "Gratuit means free of charge", definition: "https://google.com/search?q=what+does+Le+m%C3%A9tro+est+gratuit+cette+nuit+mean+in+French" },
  { french: "Il y a beaucoup de monde dans le métro", answers: ["there are a lot of people on the subway"], hint: "Beaucoup de monde means many people", definition: "https://google.com/search?q=what+does+Il+y+a+beaucoup+de+monde+dans+le+m%C3%A9tro+mean+in+French" },
  { french: "Je me réchauffe près du feu", answers: ["i am warming up by the fire", "i'm warming up by the fire"], hint: "Se réchauffer means to warm up", definition: "https://google.com/search?q=what+does+Je+me+r%C3%A9chauffe+pr%C3%A8s+du+feu+mean+in+French" },
  { french: "Un chocolat chaud, s'il vous plaît", answers: ["a hot chocolate please"], hint: "Chaud means hot", definition: "https://google.com/search?q=what+does+Un+chocolat+chaud%2C+s%27il+vous+pla%C3%AEt+mean+in+French" },
  { french: "Le chauffage est trop fort", answers: ["the heating is too high"], hint: "Le chauffage is heating", definition: "https://google.com/search?q=what+does+Le+chauffage+est+trop+fort+mean+in+French" },
  { french: "Je veux que cette année soit meilleure", answers: ["i want this year to be better"], hint: "Vouloir que + subjunctive", definition: "https://google.com/search?q=what+does+Je+veux+que+cette+ann%C3%A9e+soit+meilleure+mean+in+French" },
  { french: "J'espère que tout ira bien", answers: ["i hope that everything will go well"], hint: "Ira is future of aller", definition: "https://google.com/search?q=what+does+J%27esp%C3%A8re+que+tout+ira+bien+mean+in+French" },
  { french: "J'ai hâte de voir ce que l'année va apporter", answers: ["i can't wait to see what the year will bring"], hint: "Avoir hâte de means to look forward to", definition: "https://google.com/search?q=what+does+J%27ai+h%C3%A2te+de+voir+ce+que+l%27ann%C3%A9e+va+apporter+mean+in+French" },
  { french: "Tout est possible", answers: ["anything is possible"], hint: "Tout est possible is a hopeful phrase", definition: "https://google.com/search?q=what+does+Tout+est+possible+mean+in+French" },
  { french: "Chaque jour est une nouvelle chance", answers: ["every day is a new chance"], hint: "Chaque means every", definition: "https://google.com/search?q=what+does+Chaque+jour+est+une+nouvelle+chance+mean+in+French" },
  { french: "C'est un nouveau départ", answers: ["it is a fresh start", "it's a fresh start"], hint: "Un départ is a start or departure", definition: "https://google.com/search?q=what+does+C%27est+un+nouveau+d%C3%A9part+mean+in+French" },
  { french: "Je repars à zéro", answers: ["i am starting over from zero", "i'm starting over from zero"], hint: "Repartir à zéro means to start over", definition: "https://google.com/search?q=what+does+Je+repars+%C3%A0+z%C3%A9ro+mean+in+French" },
  { french: "Une page blanche s'ouvre devant moi", answers: ["a blank page is opening before me"], hint: "Une page blanche is a blank page", definition: "https://google.com/search?q=what+does+Une+page+blanche+s%27ouvre+devant+moi+mean+in+French" },
  { french: "Une nouvelle aventure commence", answers: ["a new adventure begins"], hint: "Une aventure is an adventure", definition: "https://google.com/search?q=what+does+Une+nouvelle+aventure+commence+mean+in+French" },
  { french: "Je crois en l'avenir", answers: ["i believe in the future"], hint: "L'avenir means the future", definition: "https://google.com/search?q=what+does+Je+crois+en+l%27avenir+mean+in+French" },
  { french: "Demain est un autre jour", answers: ["tomorrow is another day"], hint: "Demain means tomorrow", definition: "https://google.com/search?q=what+does+Demain+est+un+autre+jour+mean+in+French" },
  { french: "Je suis plein d'espoir", answers: ["i am full of hope", "i'm full of hope"], hint: "L'espoir means hope", definition: "https://google.com/search?q=what+does+Je+suis+plein+d%27espoir+mean+in+French" },
  { french: "Gardons espoir", answers: ["let's keep hope"], hint: "Imperative of garder", definition: "https://google.com/search?q=what+does+Gardons+espoir+mean+in+French" },
  { french: "Il faut toujours croire en ses rêves", answers: ["you must always believe in your dreams"], hint: "Rêve means dream", definition: "https://google.com/search?q=what+does+Il+faut+toujours+croire+en+ses+r%C3%AAves+mean+in+French" },
  { french: "J'ai de grands projets", answers: ["i have big plans", "i've big plans"], hint: "Un projet is a plan or project", definition: "https://google.com/search?q=what+does+J%27ai+de+grands+projets+mean+in+French" },
  { french: "Mes projets pour cette année sont ambitieux", answers: ["my plans for this year are ambitious"], hint: "Ambitieux means ambitious", definition: "https://google.com/search?q=what+does+Mes+projets+pour+cette+ann%C3%A9e+sont+ambitieux+mean+in+French" },
  { french: "Je vais réaliser mes rêves", answers: ["i am going to make my dreams come true", "i'm going to make my dreams come true"], hint: "Réaliser means to achieve", definition: "https://google.com/search?q=what+does+Je+vais+r%C3%A9aliser+mes+r%C3%AAves+mean+in+French" },
  { french: "Cette année, tout va changer", answers: ["this year everything is going to change"], hint: "Aller + infinitive", definition: "https://google.com/search?q=what+does+Cette+ann%C3%A9e%2C+tout+va+changer+mean+in+French" },
  { french: "Je me sens plein d'énergie", answers: ["i feel full of energy"], hint: "Se sentir means to feel", definition: "https://google.com/search?q=what+does+Je+me+sens+plein+d%27%C3%A9nergie+mean+in+French" },
  { french: "La vie est belle", answers: ["life is beautiful"], hint: "A well-known optimistic phrase", definition: "https://google.com/search?q=what+does+La+vie+est+belle+mean+in+French" },
  { french: "Profitons de chaque instant", answers: ["let's enjoy every moment"], hint: "Profiter de means to enjoy", definition: "https://google.com/search?q=what+does+Profitons+de+chaque+instant+mean+in+French" },
  { french: "Le meilleur reste à venir", answers: ["the best is yet to come"], hint: "À venir means to come", definition: "https://google.com/search?q=what+does+Le+meilleur+reste+%C3%A0+venir+mean+in+French" },
  { french: "Je suis prêt pour la nouvelle année", answers: ["i am ready for the new year", "i'm ready for the new year"], hint: "Prêt means ready", definition: "https://google.com/search?q=what+does+Je+suis+pr%C3%AAt+pour+la+nouvelle+ann%C3%A9e+mean+in+French" },
  { french: "Que la chance soit avec nous", answers: ["may luck be with us"], hint: "Que + subjunctive", definition: "https://google.com/search?q=what+does+Que+la+chance+soit+avec+nous+mean+in+French" },
  { french: "Bonne chance pour cette année", answers: ["good luck for this year"], hint: "La chance means luck", definition: "https://google.com/search?q=what+does+Bonne+chance+pour+cette+ann%C3%A9e+mean+in+French" },
  { french: "Je croise les doigts", answers: ["i am crossing my fingers", "i'm crossing my fingers"], hint: "Croiser means to cross", definition: "https://google.com/search?q=what+does+Je+croise+les+doigts+mean+in+French" },
  { french: "Touchons du bois", answers: ["let's knock on wood"], hint: "Literally \"let's touch wood\"", definition: "https://google.com/search?q=what+does+Touchons+du+bois+mean+in+French" },
  { french: "Qu'est-ce que tu fais pour le Nouvel An", answers: ["what are you doing for new year's"], hint: "Faire pour means to do for", definition: "https://google.com/search?q=what+does+Qu%27est-ce+que+tu+fais+pour+le+Nouvel+An+mean+in+French" },
  { french: "Où fêtes-tu le réveillon", answers: ["where are you celebrating new year's eve"], hint: "Inverted question form", definition: "https://google.com/search?q=what+does+O%C3%B9+f%C3%AAtes-tu+le+r%C3%A9veillon+mean+in+French" },
  { french: "Tu viens à la fête de ce soir", answers: ["are you coming to tonight's party"], hint: "Venir means to come", definition: "https://google.com/search?q=what+does+Tu+viens+%C3%A0+la+f%C3%AAte+de+ce+soir+mean+in+French" },
  { french: "À quelle heure commence la fête", answers: ["what time does the party start"], hint: "À quelle heure means at what time", definition: "https://google.com/search?q=what+does+%C3%80+quelle+heure+commence+la+f%C3%AAte+mean+in+French" },
  { french: "Est-ce que je peux apporter quelque chose", answers: ["can i bring something"], hint: "Quelque chose means something", definition: "https://google.com/search?q=what+does+Est-ce+que+je+peux+apporter+quelque+chose+mean+in+French" },
  { french: "Que voulez-vous boire", answers: ["what would you like to drink"], hint: "Vouloir in the vous form", definition: "https://google.com/search?q=what+does+Que+voulez-vous+boire+mean+in+French" },
  { french: "Tu as passé un bon réveillon", answers: ["did you have a good new year's eve"], hint: "Passer means to spend time", definition: "https://google.com/search?q=what+does+Tu+as+pass%C3%A9+un+bon+r%C3%A9veillon+mean+in+French" },
  { french: "Comment as-tu fêté le Nouvel An", answers: ["how did you celebrate new year's"], hint: "Passé composé question", definition: "https://google.com/search?q=what+does+Comment+as-tu+f%C3%AAt%C3%A9+le+Nouvel+An+mean+in+French" },
  { french: "Quelle est la date aujourd'hui", answers: ["what is the date today", "what's the date today"], hint: "La date means the date", definition: "https://google.com/search?q=what+does+Quelle+est+la+date+aujourd%27hui+mean+in+French" },
  { french: "Nous sommes le premier janvier", answers: ["it is the first of january", "it's the first of january"], hint: "Premier is used for the first", definition: "https://google.com/search?q=what+does+Nous+sommes+le+premier+janvier+mean+in+French" },
  { french: "Nous sommes le trente et un décembre", answers: ["it is the thirty-first of december", "it's the thirty-first of december"], hint: "Trente et un means thirty-one", definition: "https://google.com/search?q=what+does+Nous+sommes+le+trente+et+un+d%C3%A9cembre+mean+in+French" },
  { french: "Quel jour sommes-nous", answers: ["what day is it"], hint: "Inverted question form", definition: "https://google.com/search?q=what+does+Quel+jour+sommes-nous+mean+in+French" },
  { french: "Combien de temps reste-t-il", answers: ["how much time is left"], hint: "Combien de temps means how long", definition: "https://google.com/search?q=what+does+Combien+de+temps+reste-t-il+mean+in+French" },
  { french: "Peux-tu m'aider à décorer", answers: ["can you help me decorate"], hint: "Aider à + infinitive", definition: "https://google.com/search?q=what+does+Peux-tu+m%27aider+%C3%A0+d%C3%A9corer+mean+in+French" },
  { french: "Qui a la clé de la salle", answers: ["who has the key to the room"], hint: "Une clé is a key", definition: "https://google.com/search?q=what+does+Qui+a+la+cl%C3%A9+de+la+salle+mean+in+French" },
  { french: "Pouvez-vous baisser la musique", answers: ["can you turn the music down"], hint: "Baisser means to lower", definition: "https://google.com/search?q=what+does+Pouvez-vous+baisser+la+musique+mean+in+French" },
  { french: "Quelqu'un a vu mon manteau", answers: ["has anyone seen my coat"], hint: "Quelqu'un means someone", definition: "https://google.com/search?q=what+does+Quelqu%27un+a+vu+mon+manteau+mean+in+French" },
  { french: "Qu'est-ce que tu as demandé comme vœu", answers: ["what did you wish for"], hint: "Un vœu is a wish", definition: "https://google.com/search?q=what+does+Qu%27est-ce+que+tu+as+demand%C3%A9+comme+v%C5%93u+mean+in+French" },
  { french: "Fais un vœu", answers: ["make a wish"], hint: "Imperative of faire", definition: "https://google.com/search?q=what+does+Fais+un+v%C5%93u+mean+in+French" },
  { french: "Je vais faire un vœu", answers: ["i am going to make a wish", "i'm going to make a wish"], hint: "Faire un vœu", definition: "https://google.com/search?q=what+does+Je+vais+faire+un+v%C5%93u+mean+in+French" },
  { french: "Mon vœu le plus cher est la paix", answers: ["my dearest wish is peace"], hint: "Le plus cher means the dearest", definition: "https://google.com/search?q=what+does+Mon+v%C5%93u+le+plus+cher+est+la+paix+mean+in+French" },
  { french: "Je veux un monde meilleur", answers: ["i want a better world"], hint: "Un monde meilleur", definition: "https://google.com/search?q=what+does+Je+veux+un+monde+meilleur+mean+in+French" },
  { french: "Il y a un calendrier neuf sur le mur", answers: ["there is a new calendar on the wall", "there's a new calendar on the wall"], hint: "Un calendrier is a calendar", definition: "https://google.com/search?q=what+does+Il+y+a+un+calendrier+neuf+sur+le+mur+mean+in+French" },
  { french: "J'ai acheté un nouvel agenda", answers: ["i bought a new planner"], hint: "Un agenda is a planner", definition: "https://google.com/search?q=what+does+J%27ai+achet%C3%A9+un+nouvel+agenda+mean+in+French" },
  { french: "Le mois de janvier commence", answers: ["the month of january is beginning"], hint: "Janvier is not capitalized", definition: "https://google.com/search?q=what+does+Le+mois+de+janvier+commence+mean+in+French" },
  { french: "Décembre est le dernier mois", answers: ["december is the last month"], hint: "Dernier means last", definition: "https://google.com/search?q=what+does+D%C3%A9cembre+est+le+dernier+mois+mean+in+French" },
  { french: "Une nouvelle décennie commence", answers: ["a new decade begins"], hint: "Une décennie is a decade", definition: "https://google.com/search?q=what+does+Une+nouvelle+d%C3%A9cennie+commence+mean+in+French" },
  { french: "Les soldes d'hiver commencent bientôt", answers: ["the winter sales start soon"], hint: "Les soldes are sales", definition: "https://google.com/search?q=what+does+Les+soldes+d%27hiver+commencent+bient%C3%B4t+mean+in+French" },
  { french: "Les magasins sont fermés le premier janvier", answers: ["the shops are closed on january first"], hint: "Fermé means closed", definition: "https://google.com/search?q=what+does+Les+magasins+sont+ferm%C3%A9s+le+premier+janvier+mean+in+French" },
  { french: "Le bureau est fermé jusqu'au deux janvier", answers: ["the office is closed until january second"], hint: "Jusqu'à means until", definition: "https://google.com/search?q=what+does+Le+bureau+est+ferm%C3%A9+jusqu%27au+deux+janvier+mean+in+French" },
  { french: "Je reprends le travail lundi", answers: ["i am going back to work on monday", "i'm going back to work on monday"], hint: "Reprendre means to resume", definition: "https://google.com/search?q=what+does+Je+reprends+le+travail+lundi+mean+in+French" },
  { french: "Les vacances de Noël se terminent", answers: ["the christmas holidays are ending"], hint: "Se terminer means to end", definition: "https://google.com/search?q=what+does+Les+vacances+de+No%C3%ABl+se+terminent+mean+in+French" },
  { french: "Les enfants retournent à l'école bientôt", answers: ["the children are going back to school soon"], hint: "Retourner means to return", definition: "https://google.com/search?q=what+does+Les+enfants+retournent+%C3%A0+l%27%C3%A9cole+bient%C3%B4t+mean+in+French" },
  { french: "Je range les décorations de Noël", answers: ["i am putting away the christmas decorations", "i'm putting away the christmas decorations"], hint: "Ranger means to put away", definition: "https://google.com/search?q=what+does+Je+range+les+d%C3%A9corations+de+No%C3%ABl+mean+in+French" },
  { french: "Le sapin est encore dans le salon", answers: ["the tree is still in the living room"], hint: "Un sapin is a fir tree", definition: "https://google.com/search?q=what+does+Le+sapin+est+encore+dans+le+salon+mean+in+French" },
  { french: "Cette année, je vais être courageux", answers: ["this year i am going to be brave", "this year i'm going to be brave"], hint: "Courageux means brave", definition: "https://google.com/search?q=what+does+Cette+ann%C3%A9e%2C+je+vais+%C3%AAtre+courageux+mean+in+French" },
  { french: "Pour moi, le Nouvel An est un moment de réflexion", answers: ["for me new year's is a time for reflection"], hint: "Un moment de réflexion", definition: "https://google.com/search?q=what+does+Pour+moi%2C+le+Nouvel+An+est+un+moment+de+r%C3%A9flexion+mean+in+French" },
  { french: "Merci pour cette belle année", answers: ["thank you for this wonderful year"], hint: "Merci pour means thank you for", definition: "https://google.com/search?q=what+does+Merci+pour+cette+belle+ann%C3%A9e+mean+in+French" },
  { french: "Merci pour tes vœux", answers: ["thank you for your wishes"], hint: "Merci pour", definition: "https://google.com/search?q=what+does+Merci+pour+tes+v%C5%93ux+mean+in+French" },
  { french: "Je vous remercie de vos vœux", answers: ["i thank you for your wishes"], hint: "Remercier de means to thank for", definition: "https://google.com/search?q=what+does+Je+vous+remercie+de+vos+v%C5%93ux+mean+in+French" },
  { french: "À l'année prochaine", answers: ["until next year"], hint: "L'année prochaine means next year", definition: "https://google.com/search?q=what+does+%C3%80+l%27ann%C3%A9e+prochaine+mean+in+French" },
  { french: "À bientôt, bonne année", answers: ["see you soon happy new year"], hint: "À bientôt means see you soon", definition: "https://google.com/search?q=what+does+%C3%80+bient%C3%B4t%2C+bonne+ann%C3%A9e+mean+in+French" },
  { french: "Je vous embrasse et bonne année", answers: ["love and happy new year"], hint: "Common way to end a letter", definition: "https://google.com/search?q=what+does+Je+vous+embrasse+et+bonne+ann%C3%A9e+mean+in+French" }
];

let blitzInterval = null;
let INITIAL_TIMER_SECONDS = 30;

const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

function boost(audio, gain) {
  const source = audioCtx.createMediaElementSource(audio);
  const gainNode = audioCtx.createGain();
  gainNode.gain.value = gain;
  source.connect(gainNode).connect(audioCtx.destination);
  return gainNode
}

const soundWin = new Audio("Sounds/correct.mp3");
boost(soundWin, 2);
const soundWrong = new Audio("Sounds/wrong.mp3");
boost(soundWrong, 2);
const soundRoll = new Audio("Sounds/dice.mp3");
soundRoll.preload = 'none';
boost(soundRoll, 3);
const soundJeopardy = new Audio('Sounds/jeopardy.mp3');
soundJeopardy.preload = 'none';
const bgm = new Audio('Sounds/December/bgm.mp3');
bgm.preload = 'none';
bgm.loop = true;
bgm.volume = 0;
const bgm2 = new Audio('Sounds/December/bgm2.mp3');
bgm2.loop = true;
bgm2.preload = 'none';
bgm2.volume = 0;

const BGM_VOLUME = 0.2;
const FADE_MS = 500;
const fadeTimers = new WeakMap();
const playbackRequested = new WeakMap();

let textOutline = load('text-outline', true) === true;
let energySaver = load('energy-saver', false) === true;
let showFps = load('fps-counter', false) === true;

const gifBlobs = new Map();

async function loadGif(gif) {
  if (!gifBlobs.has(gif)) {
    const res = await fetch(gif.getAttribute('src'));
    gifBlobs.set(gif, await res.blob());
  }
  return gifBlobs.get(gif);
}

document.querySelectorAll('.rightGif, .wrongGif')
  .forEach(g => loadGif(g).catch(() => {}));

async function playGif(gif, ms, onDone) {
  try {
    const blob = await loadGif(gif);
    const url = URL.createObjectURL(blob);
    gif.onload = () => {
      setTimeout(() => {
        URL.revokeObjectURL(url);
        onDone();
      }, ms);
    };
    gif.src = url;
  } catch {
    setTimeout(onDone, ms);
  }
  gif.hidden = false;
  gif.classList.remove('hidden');
}

function fadeTo(target, sound, onDone) {
  const existingTimer = fadeTimers.get(sound);
  if (existingTimer !== undefined) {
    clearInterval(existingTimer);
    fadeTimers.delete(sound);
  }

  const steps = 20;
  const stepMs = FADE_MS / steps;
  const delta = (target - sound.volume) / steps;
  let i = 0;
  if (sound.volume === target) {
    sound.volume = target;
    if (onDone) onDone();
    return
  }

  const fadeTimer = setInterval(() => {
    i++;
    sound.volume = Math.min(1, Math.max(0, sound.volume + delta));
    if (i >= steps) {
      clearInterval(fadeTimer);
      fadeTimers.delete(sound);
      sound.volume = target;
      if (onDone) onDone();
    }
  }, stepMs);
  fadeTimers.set(sound, fadeTimer);
}

let bgmRetryPending = false;

function retryBgmOnInteraction() {
  if (bgmRetryPending) return;
  bgmRetryPending = true;
  const events = ['click', 'keydown', 'touchend'];
  const retry = () => {
    events.forEach(e => window.removeEventListener(e, retry, true));
    bgmRetryPending = false;
    checkLimited();
  };
  events.forEach(e => window.addEventListener(e, retry, true));
}

function bgmPlayFailed(err) {
  if (err && err.name === 'NotAllowedError') retryBgmOnInteraction();
  else error('Unable to begin bgm playback');
}

function startBgm() {
  playbackRequested.set(bgm, true);
  bgm.play().then(() => {
    if (playbackRequested.get(bgm)) fadeTo(BGM_VOLUME, bgm);
  }).catch(bgmPlayFailed);
}

function stopBgm() {
  playbackRequested.set(bgm, false);
  fadeTo(0, bgm, () => {
    bgm.pause();
    bgm.currentTime = 0;
  });
}

function startBgm2() {
  playbackRequested.set(bgm2, true);
  bgm2.play().then(() => {
    if (playbackRequested.get(bgm2)) fadeTo(BGM_VOLUME, bgm2);
  }).catch(bgmPlayFailed);
}

function stopBgm2() {
  playbackRequested.set(bgm2, false);
  fadeTo(0, bgm2, () => {
    bgm2.pause();
    bgm2.currentTime = 0;
  });
}

function stopJeopardy() {
  try {
    soundJeopardy.pause();
    playbackRequested.set(soundJeopardy, false);
    soundJeopardy.currentTime = 0;
    soundJeopardy.muted = false;
  } catch {}
}

let bgmPausedByHide = [];

function pauseBgmWhileHidden() {
  bgmPausedByHide = [bgm, bgm2].filter(s => playbackRequested.get(s) && !s.paused);
  bgmPausedByHide.forEach(s => s.pause());
  soundJeopardy.muted = true;
}

function resumeBgmAfterHidden() {
  soundJeopardy.muted = false;
  const toResume = bgmPausedByHide;
  bgmPausedByHide = [];
  toResume.forEach(s => {
    if (!playbackRequested.get(s)) return;
    s.play().then(() => {
      if (playbackRequested.get(s)) fadeTo(BGM_VOLUME, s);
    }).catch(bgmPlayFailed);
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) pauseBgmWhileHidden();
  else resumeBgmAfterHidden();
});

const KEY = "customPhrases";

let backToScreen = 0;

const phrasesByMode = { all: allPhrases, easy: easyPhrases, medium: mediumPhrases, hard: hardPhrases, blitz: allPhrases, custom: customPhrases, mistakes: mistakesPhrases, christmas: christmasPhrases, newYears: newYearsPhrases };

const LIMITED_MODES = ['christmas', 'newYears'];

(function migrateOldModeNames() {
  const RENAMES = { seasonal: 'remembrance', seasonal2: 'thanksgiving', seasonal3: 'gtaVi' };
  const renameKey = key => {
    const [base, ...rest] = key.split('_');
    return RENAMES[base] ? [RENAMES[base], ...rest].join('_') : key;
  };
  try {
    const mode = JSON.parse(localStorage.getItem('frenchGamemode'));
    if (RENAMES[mode]) localStorage.setItem('frenchGamemode', JSON.stringify(RENAMES[mode]));

    for (const storageKey of ['frenchScores', 'frenchSavedPhrases']) {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (!saved || typeof saved !== 'object') continue;
      const moved = {};
      for (const [key, value] of Object.entries(saved)) {
        const newKey = renameKey(key);
        if (newKey === key || !(newKey in moved)) moved[newKey] = value;
      }
      localStorage.setItem(storageKey, JSON.stringify(moved));
    }
  } catch {}
})();

let currentMode = load('frenchGamemode', 'all');

let blitzOn = load('frenchBlitz', false) === true;
let listenOnly = load('frenchListenOnly', false) === true;
if (currentMode === 'blitz') {
  currentMode = 'all';
  blitzOn = true;
}

let phrases = phrasesByMode[currentMode];

let savedPhrases = load('frenchSavedPhrases', {});
for (const key of Object.keys(savedPhrases)) {
  if (savedPhrases[key] && Array.isArray(savedPhrases[key].answers)) {
    savedPhrases[key].answers = savedPhrases[key].answers.flat();
  }
}
let current = savedPhrases[scoreKey()] ?? null;

if (savedPhrases.custom && !Array.isArray(savedPhrases.custom.answers)) delete savedPhrases.custom;

function storeSavedPhrases() {
  localStorage.setItem('frenchSavedPhrases', JSON.stringify(savedPhrases));
};

function addToCustom() {
  const french = document.getElementById('frenchCustom').value;
  const english = document.getElementById('englishCustom').value;
  const hint = document.getElementById('hintCustom').value;
  if (french.trim() !== '' && english.trim() !== '') {addPhrase
    (french, english, hint);
    custom();
  };
};

function addPhrase(french, english, hint) {

  customPhrases.push({ french: french.trim(), answers: english.split('/').map(s => s.trim()).filter(Boolean), hint: hint,  });
  localStorage.setItem(KEY, JSON.stringify(customPhrases));
};

function deletePhrase(i) {
  customPhrases.splice(i, 1);
  localStorage.setItem(KEY, JSON.stringify(customPhrases));
};

function focus() {
document.getElementById("userInput").focus();
};

const BASE_MODES = ['all', 'easy', 'medium', 'hard', 'custom', ...LIMITED_MODES];
const MODE_VARIANTS = ['', '_blitz', '_listen', '_blitzListen'];
const SCORE_MODES = BASE_MODES.flatMap(m => MODE_VARIANTS.map(v => `${m}${v}`));
let modeScores = {};

(function loadScores() {
  const readJSON = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  const num = v => Number(v) || 0;
  const fresh = src => ({ wins: num(src?.wins), losses: num(src?.losses), hints: num(src?.hints) });

  const saved = readJSON('frenchScores');
  const old = readJSON('frenchScore');

  for (const m of SCORE_MODES) modeScores[m] = fresh(saved?.[m]);

  if (saved && typeof saved === 'object') {
    if (saved.blitz && !saved.all_blitz) modeScores.all_blitz = fresh(saved.blitz);
    if (saved.listen && !saved.all_listen) modeScores.all_listen = fresh(saved.listen);
    if (saved.blitzListen && !saved.all_blitzListen) modeScores.all_blitzListen = fresh(saved.blitzListen);
  }

  if (!saved && old) modeScores.all = fresh(old);
})();

function scoreKey() {
  let suffix = '';
  if (blitzOn && listenOnly) suffix = '_blitzListen';
  else if (blitzOn) suffix = '_blitz';
  else if (listenOnly) suffix = '_listen';
  return `${currentMode}${suffix}`;
}

function syncScore() {
  score = modeScores[scoreKey()] ??= { wins: 0, losses: 0, hints: 0 };
}

function showScore() {
  const VARIANT_LABELS = {
    blitz: 'Blitz',
    listen: 'Listen only',
    blitzListen: 'Blitz + Listen only'
  };
  const MODE_NAMES = {
    christmas: 'Christmas',
    newYears: 'New Years',
    mistakes: 'Review'
  };
  const labelOf = key => {
    const [base, variant] = key.split('_');
    const baseName = MODE_NAMES[base] || base.charAt(0).toUpperCase() + base.slice(1);
    return variant ? `${baseName} (${VARIANT_LABELS[variant] || variant})` : baseName;
  };
  const isBlitzKey = key => key.endsWith('_blitz') || key.endsWith('_blitzListen');
  const isReviewKey = key => key.startsWith('mistakes_');
  const line = (key, s) => {
    const total = s.wins + s.losses;
    const accuracy = total > 0 ? `${Math.round((s.wins / total) * 100)}%` : '0%';
  if (isBlitzKey(key)) return `${labelOf(key)}: Best Streak ${s.wins} | Streak ${s.losses}`;
  if (isReviewKey(key)) return `${labelOf(key)}: Cleared ${s.wins} | Missed ${s.losses} | Acc. ${accuracy}`;
  return `${labelOf(key)}: Wins ${s.wins} | Losses ${s.losses} | Hints ${s.hints} | Acc. ${accuracy}`;
  };

  const current = document.querySelector('.score');
  if (current) current.innerHTML = line(scoreKey(), score);

  const hasData = s => s && (s.wins > 0 || s.losses > 0 || s.hints > 0);
  const all = document.querySelector('.allScore');
  if (all) all.innerHTML = SCORE_MODES.filter(k => hasData(modeScores[k])).map(k => line(k, modeScores[k])).join('<br>');
  if (all.textContent == '') {
    all.innerHTML = 'No Scores To Show. Play a round to get some scores!';}
}

function updateScore() {
  try { localStorage.setItem('frenchScores', JSON.stringify(modeScores)); } catch {}
  showScore();
}

function resetScore() {
  score.wins = 0;
  score.losses = 0;
  score.hints = 0;
  updateScore();
}

syncScore();
showScore();

(function setupToggles() {
  const blitzBox = document.getElementById('blitzToggle');
  const listenBox = document.getElementById('listenToggle');
  const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };

  if (blitzBox) {
    blitzBox.checked = blitzOn;
    blitzBox.addEventListener('change', () => {
      blitzOn = blitzBox.checked;
      save('frenchBlitz', blitzOn);
      syncScore();
      current = savedPhrases[scoreKey()] ?? null;
      showScore();
    });
  }
  if (listenBox) {
    listenBox.checked = listenOnly;
    listenBox.addEventListener('change', () => {
      listenOnly = listenBox.checked;
      save('frenchListenOnly', listenOnly);
      syncScore();
      showScore();
    });
  }
})();

function invalidErr(log) {
  document.querySelector('.submit').hidden = true;
  document.getElementById('userInput').blur();
  document.getElementById('userInput').value = log;
  setTimeout(() => {
    document.getElementById('userInput').value = '';
    focus();
    document.querySelector('.submit').hidden = false;
    }, 1000);
};

let utterance = null;
function speak(text = current.french) {
  if (!('speechSynthesis' in window))
  {
    error('TTS FAIL');
    return
  }
  speechSynthesis.cancel();
  if (document.getElementById('result').hidden) {
      utterance = new SpeechSynthesisUtterance(text);
    } else {
      utterance = new SpeechSynthesisUtterance(prevFrench);
    };
  utterance.lang = 'fr-FR';
  utterance.rate = speechRate;
  speechSynthesis.speak(utterance);
};

function showLanding() {
  document.getElementById('gamemode').hidden = true;
  document.getElementById('game').hidden = true;
  document.getElementById('result').hidden = true;
  document.getElementById('landing').hidden = false;
  document.getElementById('abtErrors').hidden = true;
  document.getElementById('bugs').hidden = true;
  document.getElementById('settings').hidden = true;
  document.getElementById('settings-btn').hidden = false;

  showScoreBool(false);
  checkLimited();
}

function showScoreBool(bool) {
  if (bool) {
    document.querySelector('.score').hidden = true;
    document.querySelector('.reset-score').hidden = true;
    document.querySelector('.reset-score2').hidden = true;
    document.querySelector('.filler').hidden = true;
  } else {
    document.querySelector('.score').hidden = false;
    document.querySelector('.reset-score').hidden = false;
    document.querySelector('.reset-score2').hidden = false;
    document.querySelector('.filler').hidden = false;
  };
}

function resetAllScore() {
  Object.values(modeScores).forEach(s => {
    s.wins = 0;
    s.losses = 0;
    s.hints = 0;
  });
  updateScore();
}

function showGameComponents(mode) {
  document.querySelector('.score').hidden = false;
  document.querySelector('.reset-score').hidden = false;
  document.querySelector('.reset-score2').hidden = false;
  document.querySelector('.filler').hidden = false;
  if (!phrasesByMode[mode] && mode !== 'mistakes') mode = 'all';
  document.getElementById("gamemode").hidden = true;
  document.getElementById("custom").hidden = true;
  document.getElementById("result").hidden = true;
  document.getElementById("game").hidden = false;
  document.getElementById('userInput').value = '';
  checkLimited(mode);
  focus();
}

const LIMITED_EFFECTS = {
  christmas:    { music: bgm, overlay: '.christmasOverlay' },
  newYears:    { music: bgm2, overlay: '.newYearsOverlay' }
};
const ALL_BGM = [bgm, bgm2];

function startMusic(sound) {
  playbackRequested.set(sound, true);
  sound.play().then(() => {
    if (playbackRequested.get(sound)) fadeTo(BGM_VOLUME, sound);
  }).catch(bgmPlayFailed);
}

function stopMusic(sound) {
  playbackRequested.set(sound, false);
  fadeTo(0, sound, () => {
    sound.pause();
    sound.currentTime = 0;
  });
}

function checkLimited(mode) {
  const activeMode = mode || currentMode;
  const isGameVisible = !document.getElementById("game").hidden;
  const isResultVisible = !document.getElementById("result").hidden;
  const active = (isGameVisible || isResultVisible) ? LIMITED_EFFECTS[activeMode] : null;

  for (const [name, fx] of Object.entries(LIMITED_EFFECTS)) {
    document.querySelectorAll(fx.overlay).forEach(overlay => {
      overlay.hidden = !(active && name === activeMode);
    });
    document.body.classList.toggle(name, !!active && name === activeMode);
  }
  document.body.classList.remove('halloween');

  document.querySelectorAll('.move-button, button, button[type="game"]').forEach(b => {
    const isResetButton = b.classList.contains('reset-score-button') || b.closest('.reset-score') || b.closest('.reset-score2');
    const isGamemodeMenuButton = b.closest('#gamemode');
    const isBugReportButton = b.textContent.includes('Report a Bug');
    const isSettingsButton = b.closest('#settings-btn');
    b.classList.toggle('limited', !!active && !isResetButton && !isGamemodeMenuButton && !isBugReportButton && !isSettingsButton);
  });

  document.getElementById('mute').hidden = !active;

  for (const sound of ALL_BGM) {
    if ((!active || sound !== active.music) && (playbackRequested.get(sound) || !sound.paused)) stopMusic(sound);
  }
  if (active && !muted && active.music.paused) startMusic(active.music);
}

let muted = false;

function toggleMute() {
  const fx = LIMITED_EFFECTS[currentMode];
  muted = !muted;
  document.getElementById('mute').textContent = muted ? '🔇' : '🔊';
  if (!fx) return;
  if (muted) stopMusic(fx.music);
  else startMusic(fx.music);
}

let errorTimer = null;
let errorFlashTimer = null;

function error(mes) {
  const el = document.getElementById('error');
  console.log(mes);

  clearTimeout(errorTimer);
  clearTimeout(errorFlashTimer);

  const show = () => {
    el.textContent = mes;
    el.hidden = false;
    errorTimer = setTimeout(() => { el.hidden = true; }, 3000);
  };

  if (!el.hidden) {
    el.hidden = true;
    errorFlashTimer = setTimeout(show, 150);
  } else {
    show();
  }
}

let prevHash = 'start';
let internalHash = null;
function setHashQuietly(name) {
  if (location.hash === '#' + name) {
    return
  } else {
    prevHash = location.hash.slice(1);
  }
  internalHash = name;
  location.hash = name;
}

const LOADING_BTNS = '.btn, #gamemode button';
const dimmed = [...document.querySelectorAll(LOADING_BTNS)].filter(el => el.classList.contains('btn-loaded'));
const dimmed2 = [...document.querySelectorAll(LOADING_BTNS)].filter(el => el.classList.contains('input-loaded'));
const restoreButtons = () => {
  dimmed.forEach(el => el.classList.add('btn-loaded'));
  document.getElementById('settings-btn').classList.add('btn-loaded');
  document.querySelectorAll('.btn').forEach(el => el.classList.add('btn-loaded'));
  dimmed2.forEach(el => el.classList.add('input2-loaded'));
  document.querySelectorAll('input').forEach(el => el.classList.add('input-loaded'));
}
async function startGame(mode = currentMode) {
  document.documentElement.classList.add('loading-game');
  const loadingImg = document.getElementById('loading-img-hd')
  loadingImg.hidden = false;
  dimmed.forEach(el => el.classList.remove('btn-loaded'));
  document.getElementById('settings-btn').classList.remove('btn-loaded');
  dimmed2.forEach(el => el.classList.remove('input-loaded'));
  const blitzEl = document.getElementById('blitzCheckbox');
  const listenEl = document.getElementById('listenOnlyCheckbox');
  blitzOn = blitzEl.checked;
  listenOnly = listenEl.checked;

  let allowed = true;
  if (LIMITED_MODES.includes(mode)) {
    serverCalendar = null;
    await getServerTime();
    if (!serverCalendar) {
      restoreButtons();
      loadingImg.hidden = true;
      error('Unable to fetch date');
      gamemode();
      return
    }
    allowed = isModeLive(mode, Number(serverCalendar[0]), Number(serverCalendar[1]), Number(serverCalendar[2]));
  }

  if (!allowed) {
    restoreButtons();
    loadingImg.hidden = true;
    error('This mode is unavailable');
    gamemode();
    return
  }

  setHashQuietly('game');
  currentMode = mode;
  syncScore();
  if (blitzOn) score.losses = 0;
  updateScore();
  document.querySelector('.christmasOverlay').hidden = true;
  document.querySelector('.newYearsOverlay').hidden = true;

  document.getElementById('timer-display').hidden = true;
  document.getElementById('hint').textContent = null;
  document.getElementById('hint-btn').hidden = blitzOn;
  document.querySelector('.reroll').hidden = blitzOn;

  if (mode === 'christmas') {
    try { document.querySelector('.christmasOverlay').hidden = false; }
    catch {}
  } else if (mode === 'newYears') {
    try { document.querySelector('.newYearsOverlay').hidden = false; }
    catch {}
  } else {
    document.body.classList.remove('remembrance');
  }

  if (blitzOn) {
    document.getElementById('timer-display').textContent = 'Loading...';
    document.getElementById('timer-display').hidden = false;
    blitzStartTime = performance.now();
    startBlitzCountdown();
    if (!LIMITED_MODES.includes(mode)) {
      playbackRequested.set(soundJeopardy, true);
      soundJeopardy.muted = document.hidden;
      soundJeopardy.play().catch(() => {});
    }
  }

  showGameComponents(mode);
  phrases = phrasesByMode[mode];
  localStorage.setItem('frenchGamemode', JSON.stringify(mode));
  if (mode === 'mistakes' && phrases.length === 0) {
    if (blitzInterval) clearInterval(blitzInterval);
    stopJeopardy();
    document.getElementById('timer-display').hidden = true;
    current = null;
    delete savedPhrases[scoreKey()];
    storeSavedPhrases();
    document.querySelectorAll('button').forEach(el => el.classList.remove('btn-loaded'));
    document.querySelectorAll('input').forEach(el => el.classList.remove('input-loaded'));
    document.querySelector('#game .back').classList.add('btn-loaded');
    document.getElementById('settings-btn').classList.add('btn-loaded');
    document.querySelector('.phrase').textContent = 'No Mistakes Yet! Keep it up.';
    document.getElementById('userInput').blur();
    loadingImg.hidden = true;
    document.documentElement.classList.remove('loading-game');
    return
  } else if (mode === 'custom') {
    document.getElementById('defineLink').hidden = true;
  }

  const saved = savedPhrases[scoreKey()];
  const savedUsable = saved && (mode !== 'mistakes' || mistakesPhrases.some(p => p.french === saved.french));
  if (savedUsable && !blitzOn) {
    current = saved;
    showPhrase();
  } else {
    pickPhrase();
  }
  restoreButtons();
  document.documentElement.classList.remove('loading-game');
  loadingImg.hidden = true;
}

function removeFromList() {
  customPhrases.forEach(() => {
  try {document.querySelector('li').remove();}
  catch {return};
  });
  try {document.querySelector('li').remove();}
  catch {};
}

function custom() {
  setHashQuietly('custom');
  document.getElementById("game").hidden = true;
  document.getElementById("gamemode").hidden = true;
  document.getElementById("result").hidden = true;
  document.getElementById("custom").hidden = false;
  const listContainer = document.getElementById('items');

  removeFromList();

  customPhrases.forEach((item, index) => {
    const listItem = document.createElement('li');
    listItem.style.display = 'flex';
    listItem.style.gap = '20px';
    listItem.style.marginBottom = '20px';

    const itemText = document.createElement('span');
    try {itemText.textContent = `${item.french} = ${item.answers.join(' / ')}`;}
    catch {error('No Phrases');};

    const actionButton = document.createElement('button');
    actionButton.textContent = 'Remove';
    actionButton.classList.add('r-btn');
    actionButton.classList.add('r-btn-loaded');
    actionButton.classList.add('red');

    actionButton.addEventListener('click', () => {
      deletePhrase(index);
      custom();
      return
    });

    listItem.appendChild(itemText);
    listItem.appendChild(actionButton);
    listContainer.appendChild(listItem);
  });
};

function endGameBlitz(resultMsg) {
  if (blitzInterval) clearInterval(blitzInterval);
  stopJeopardy();
  const userInput = document.getElementById('userInput').value;
  document.getElementById("result").hidden = false;
  document.getElementById("goAgain").hidden = false;
  document.getElementById("game").hidden = true;

  prevFrench = current.french;

  const answerElement = document.querySelector(".correct-answer");
  answerElement.textContent = "PHRASE: " + current.french + "\n" +
  "YOUR ANSWER: " + userInput + "\n" +
  "ANSWER: " + current.answers.join(" / ");

  const finalStreak = score.losses;
  if (finalStreak > score.wins) score.wins = finalStreak;

  resultMsg.textContent = `Time's Up! Streak: ${finalStreak} | Best Streak: ${score.wins}`;

  score.losses = 0;
  updateScore();
}

function checkAnswer() {
  if (blitzInterval && !blitzOn) clearInterval(blitzInterval);
  if (!current || !current.answers) { pickPhrase(); return }

  const userInput = document.getElementById("userInput").value;
  const isCorrect = current.answers.some(a => normalize(a) === normalize(userInput));
  const result = document.querySelector(".result-message");

  if (blitzOn) {
    if (!userInput.trim()) {
      soundRoll.play();
      pickPhrase();
      document.getElementById('userInput').value = '';
      return
    }
    if (isCorrect) {
      score.losses++;
      soundWin.play();
      document.getElementById('userInput').value = '';
      pickPhrase();
      updateScore();
    } else {
      endGameBlitz(result);
    }
  } else {
    if (!userInput.trim()) {
      invalidErr('INVALID ENTRY'); return
    }
    const inMistakes = currentMode === 'mistakes';
    delete savedPhrases[scoreKey()];
    storeSavedPhrases();

    document.getElementById("result").hidden = false;
    try {document.getElementById('defineLink').href = current.definition;} catch {document.getElementById('defineBtn').classList.remove('btn-loaded'); error('Failed to set define button');}
    document.getElementById("goAgain").hidden = false;
    document.getElementById("game").hidden = true;

    checkLimited();

    let gif = document.querySelector('.wrongGif');
    if (isCorrect) {
      soundWin.play();
      score.wins++;
      result.textContent = "Correct!";
      result.style.color = "limegreen";
      if (inMistakes) {
        removeMistake(current);
        if (mistakesPhrases.length === 0) {
          result.textContent = "Correct! You cleared all your mistakes.";
          document.querySelectorAll('#goAgain').forEach(e => e.classList.remove('btn-loaded'));
          document.querySelector('#result .back').classList.add('btn-loaded');
        }
        else result.textContent = `Correct! ${mistakesPhrases.length} mistake${mistakesPhrases.length === 1 ? '' : 's'} left.`;
      }
    } else {
      soundWrong.play();
      score.losses++;
      if (!inMistakes) addMistake(current);
      result.textContent = "Incorrect.";
      result.style.color = "red";
      playGif(gif, 1300, () => {
      if (!LIMITED_MODES.includes(currentMode)) gif.hidden = true;
      else gif.classList.add('hidden');
      document.getElementById("goAgain").hidden = false;
      });
    }

    updateScore();
    showAnswers();
    prevFrench = current.french;
  }
}

function showAnswers() {
  const userInput = document.getElementById("userInput").value;
    document.querySelector(".correct-answer").textContent =
    `PHRASE: ${current.french}\nYOUR ANSWER: ${userInput}\nCORRECT ANSWERS: ${current.answers.join(" / ")}`;
  document.getElementById("userInput").value = '';
  document.getElementById('goAgain').focus();
}

function reroll() {
  soundRoll.play();
  if (!blitzOn) {
    document.querySelector(".result-message").textContent = '';
    showAnswers();
    document.getElementById("game").hidden = true;
    document.getElementById("result").hidden = false;
    checkLimited();
    prevFrench = current.french;
    score.losses++;
  }
  updateScore();
  pickPhrase();
}

function showPhrase() {
  if (!listenOnly) {
    msg.textContent = current.french;
    return;
  }
  msg.textContent = '🎧 Listen and type what you hear';
  if (!document.getElementById('game').hidden) {
    try { speak(); } catch {}
  }
}

function pickPhrase() {
  if (!phrases || phrases.length === 0) return;
  let next;
  do {
    next = phrases[Math.floor(Math.random() * phrases.length)];
  } while (next.french === current?.french && phrases.length > 1);
  current = next;
  prevFrench = current.french;
  savedPhrases[scoreKey()] = current;
  storeSavedPhrases();
  showPhrase();
}

function normalize(text) {
  return String(text ?? '').trim().toLowerCase().replace(/[’‘]/g, "'");
}

function gamemode() {
  window.location.hash = 'gamemode';
  try {stopBgm();}
  catch {
    try {stopBgm2();}
    catch {
      console.warn("Failed to stop BGM or BGM is inactive");
    }
  }
  stopJeopardy();
  try {
    clearInterval(blitzInterval);
  } catch {};
  document.getElementById('landing').hidden = true;
  document.getElementById('result').hidden = true;
  document.getElementById('custom').hidden = true;
  document.getElementById('gamemode').hidden = false;
  document.getElementById('game').hidden = true;
  document.getElementById('settings-btn').hidden = false;

  restoreButtons();
  document.body.classList.remove('remembrance');
  showScoreBool(true);
  checkLimited();
  if (mistakesPhrases.length === 0) {
    document.getElementById('mistakesGamemode').classList.remove('btn-loaded');
  }
}

function showAbtErrors() {
    document.getElementById('landing').hidden = true;
    document.getElementById('abtErrors').hidden = false;
    document.getElementById('settings-btn').hidden = false;
}

let speechRate = load('speechRate', 0.9);

function syncSpeechRate() {
  let v = null;
  if (Number.isInteger(speechRate)) {
    v = String((Math.round(speechRate * 10) / 10) + '.0')
  } else {
    v = Math.round(speechRate * 10) / 10;
  }
  document.querySelectorAll('.speechRate').forEach(s => s.value = Math.round(speechRate * 10));
  document.querySelectorAll('.displayRate').forEach(l => l.textContent = v + 'x');
}

document.querySelectorAll('.speechRate').forEach(slider => {
  slider.addEventListener('input', () => {
    speechRate = Number(slider.value) / 10;
    syncSpeechRate();
    try { localStorage.setItem('speechRate', JSON.stringify(speechRate)); } catch {}
  });
});

syncSpeechRate();
let blitzStartTime = 0;

function startBlitzCountdown() {
  if (blitzInterval) clearInterval(blitzInterval);

  document.getElementById('hint-btn').hidden = true;
  const timerElement = document.getElementById("timer-display");
  if (!timerElement) return

  blitzInterval = setInterval(() => {
    if (blitzOn) {
      const elapsedTime = (performance.now() - blitzStartTime) / 1000;
      const timeLeft = Math.max(0, Math.ceil(INITIAL_TIMER_SECONDS - elapsedTime));

      timerElement.innerHTML = `Time Left: <b>${timeLeft}s</b>`;

      if (timeLeft <= 0) {
        endGameBlitz(document.querySelector(".result-message"));
      }
    } else {
      clearInterval(blitzInterval);
      timerElement.textContent = '';
    }
  }, 200);
}

function showBugs() {
  document.getElementById('gamemode').hidden = true;
  document.getElementById('game').hidden = true;
  document.getElementById('result').hidden = true;
  document.getElementById('landing').hidden = true;
  document.getElementById('abtErrors').hidden = true;
  document.getElementById('bugs').hidden = false;
    document.getElementById('settings-btn').hidden = false;
}

function hint() {
  if (blitzOn) return

  const msg = document.getElementById('hint');
  msg.hidden = false;
  if (!current.hint && current && current.french) {
    const matchedPhrase = phrases.find(p => p.french === current.french);
    if (matchedPhrase && matchedPhrase.hint) {
        current.hint = matchedPhrase.hint;
        savedPhrases[scoreKey()] = current;
        storeSavedPhrases();
    }
  }
  msg.textContent = `💡 Hint: ${current.hint}`;
}

async function copyLink() {
  const btn = document.getElementById('urlCopy');
  const text = 'https://bamslam1.github.io/french';
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied!';
    setTimeout(() => win8Flip(btn), 1400);
    setTimeout(() => btn.textContent = 'Copy URL', 1500);
  } catch (err) {
    console.error(err);
    error('Copy failed');
  }
}

const themeSelect = document.querySelector('.select');
let lastTheme = themeSelect.selectedOptions[0] || document.getElementById('originalThemeOption');
let lastValid = null;

themeSelect.addEventListener('change', () => {
  const chosen = themeSelect.selectedOptions[0];
  if (!chosen) return;

  if (chosen.id === 'customThemeOption' || chosen.value === 'custom') {
    customTheme();
    return;
  }

  lastTheme = chosen;
  if (chosen.hasAttribute('data-valid')) {
    lastValid = chosen;
    if (chosen.value === 'none') resetTheme();
    else applyTheme(chosen.value);
  }
});

document.querySelectorAll('.theme-trigger').forEach(radio => {
  radio.addEventListener('change', () => {
    resetTheme();
    const original = document.getElementById('originalThemeOption');
    original.selected = true;
    lastTheme = original;
  });
});

function customTheme() {
  const prevSelected = lastTheme;

  document.getElementById('customThemeRow').hidden = false;
  document.getElementById('customThemeRgb1').focus();
  setHashQuietly('theme');
  document.getElementById('customThemeOption').selected = true;

  function closeOnOutsideClick(e) {
    if (e.target.closest('.customTheme')) return;

    document.removeEventListener('mousedown', closeOnOutsideClick);
    document.getElementById('customThemeRow').hidden = true;
    if (prevHash === '#theme' || prevHash === null) setHashQuietly('start');
      else setHashQuietly(prevHash);
      prevSelected.selected = true;
    }

  document.addEventListener('mousedown', closeOnOutsideClick);
}

function setPrevHash() {
  setHashQuietly(prevHash);
  routeFromHash();
}

function setCustomTheme() {
  const rgb1 = document.getElementById('customThemeRgb1').value;
  const rgb2 = document.getElementById('customThemeRgb2').value;
  const rgb3 = document.getElementById('customThemeRgb3').value;
  applyTheme(`rgb(${Number(rgb1) || 0}, ${Number(rgb2) || 0}, ${Number(rgb3) || 0})`);
}

function cameFromProjects() {
  const KEY = 'cameFromProjects';
  const nav = performance.getEntriesByType('navigation')[0];

  if (nav && nav.type === 'reload') {
    try { return sessionStorage.getItem(KEY) === '1'; } catch (e) { return false; }
  }

  let result = false;

  try {
    if (document.referrer) {
      const url = new URL(document.referrer);
      const domainOk =
        url.hostname === 'bamslam1.github.io' ||
        url.hostname === '127.0.0.1' ||
        url.hostname === 'localhost';
      const pathOk =
        url.pathname === '/my-projects' ||
        url.pathname.startsWith('/my-projects/');
      result = domainOk && pathOk;
    }
  } catch (e) {}

  if (!result) {
    result = new URLSearchParams(location.search).get('from') === 'my-projects';
  }

  try { sessionStorage.setItem(KEY, result ? '1' : '0'); } catch (e) {}

  return result;
}

if (cameFromProjects()) {
  document.getElementById('projects-btn').parentElement.hidden = true;
  document.getElementById('projects-btn-prev').parentElement.hidden = false;
}

let themeColor = null;

const BTN_MIN_CONTRAST = 2.5;
const BTN_COLORS = [
  { rgb: [76, 175, 80], vars: ['--green-base', '--green-hover', '--green-active'] },
  { rgb: [237, 40, 40], vars: ['--red-base', '--red-hover', '--red-active'] }
];
const BTN_VARS = ['--btn-border'].concat(...BTN_COLORS.map(c => c.vars));

function colorToRgb(color) {
  const probe = document.createElement('div');
  probe.style.color = color;
  document.body.appendChild(probe);
  const m = getComputedStyle(probe).color.match(/\d+/g);
  probe.remove();
  return m ? m.slice(0, 3).map(Number) : null;
}

function luminance([r, g, b]) {
  const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function mixRgb(a, b, t) {
  return a.map((v, i) => Math.round(v + (b[i] - v) * t));
}

function shiftForContrast(base, bg) {
  for (const target of [[0, 0, 0], [255, 255, 255]]) {
    for (let t = 0.05; t <= 0.95; t += 0.05) {
      const c = mixRgb(base, target, t);
      if (contrastRatio(c, bg) >= BTN_MIN_CONTRAST) return c;
    }
  }
  return contrastRatio([0, 0, 0], bg) > contrastRatio([255, 255, 255], bg) ? [0, 0, 0] : [255, 255, 255];
}

function applyButtonContrast(bg) {
  const root = document.documentElement.style;
  BTN_VARS.forEach(p => root.removeProperty(p));
  if (!bg) return;

  let needsBorder = false;
  BTN_COLORS.forEach(({ rgb, vars }) => {
    if (contrastRatio(rgb, bg) >= BTN_MIN_CONTRAST) return;
    needsBorder = true;
    const base = shiftForContrast(rgb, bg);
    const css = c => `rgb(${c.join(', ')})`;
    root.setProperty(vars[0], css(base));
    root.setProperty(vars[1], css(mixRgb(base, [255, 255, 255], 0.08)));
    root.setProperty(vars[2], css(mixRgb(base, [0, 0, 0], 0.2)));
  });

  if (needsBorder) {
    const border = contrastRatio([0, 0, 0], bg) > contrastRatio([255, 255, 255], bg) ? '#000000' : '#ffffff';
    root.setProperty('--btn-border', `2px solid ${border}`);
  }
}

function applyTheme(color) {
  if (color) themeColor = color;
  if (!themeColor) {
    const r = document.documentElement.style;
    ['--bg-color', '--text-color', '--text-outline'].forEach(p => r.removeProperty(p));
    r.setProperty('--text-outline-width', '0');
    applyButtonContrast(colorToRgb(getComputedStyle(document.documentElement).getPropertyValue('--bg-color').trim() || 'white'));
    return true;
  }
  const bg = themeColor;
  const probe = document.createElement('div');
  probe.style.color = bg;
  document.body.appendChild(probe);
  const m = getComputedStyle(probe).color.match(/\d+/g);
  probe.remove();
  if (!m) return false;

  const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const [r, g, b] = m.map(Number);
  const bgL = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);

  const vsWhite = 1.05 / (bgL + 0.05);
  const vsBlack = (bgL + 0.05) / 0.05;
  const useBlack = vsBlack > vsWhite;
  const best = Math.max(vsWhite, vsBlack);

  const root = document.documentElement;
  if (themeColor) root.style.setProperty('--bg-color', themeColor);
  root.style.setProperty('--text-color', useBlack ? '#000000' : '#ffffff');
  root.style.setProperty('--text-outline', useBlack ? '#ffffff' : '#000000');
  root.style.setProperty('--text-outline-width', best < 7 ? '0.08em' : '0');
  applyButtonContrast([r, g, b]);
  return true;
}

function resetTheme() {
  themeColor = null;
  ['--bg-color', '--text-color', '--text-outline', '--text-outline-width'].concat(BTN_VARS).forEach(p => document.documentElement.style.removeProperty(p));
}

let prevGameTime = load('frenchGameTime', 0);
let activeGameStart = null;
let gameTimeInterval = null;

function isGameShown() {
  const gameEl = document.getElementById('game');
  return Boolean(gameEl && !gameEl.hidden && gameEl.offsetParent !== null);
}

function getTotalGameTimeMs() {
  return activeGameStart === null
    ? prevGameTime
    : prevGameTime + (performance.now() - activeGameStart);
}

function saveGameTime() {
  try {
    localStorage.setItem('frenchGameTime', Math.round(getTotalGameTimeMs()));
  } catch {}
}

function syncGameClock() {
  if (isGameShown() && !document.hidden) {
    if (activeGameStart === null) activeGameStart = performance.now();
  } else if (activeGameStart !== null) {
    prevGameTime += performance.now() - activeGameStart;
    activeGameStart = null;
    saveGameTime();
  }
}

const gameEl = document.getElementById('game');
if (gameEl) {
  new MutationObserver(syncGameClock).observe(gameEl, {
    attributes: true,
    attributeFilter: ['hidden', 'style', 'class']
  });
}
document.addEventListener('visibilitychange', syncGameClock);
window.addEventListener('pagehide', saveGameTime);
setInterval(saveGameTime, 10000);
syncGameClock();

setInterval(updateGameTimeCounter, 100)

function updateGameTimeCounter() {
  const elapsedSecs = Math.floor(getTotalGameTimeMs() / 1000);
  const elapsedMins = Math.floor(elapsedSecs / 60);
  const el = document.getElementById('gameTimeCounter');
  if (!el) return;

  if (elapsedSecs >= 3600) {
    const elapsedHours = Math.floor(elapsedSecs / 3600);
    el.textContent = `Game Time: ${elapsedHours}h ${elapsedMins % 60}m ${elapsedSecs % 60}s ${Math.round(getTotalGameTimeMs() % 1000)}ms`;
  } else if (elapsedSecs >= 60) {
    el.textContent = `Game Time: ${elapsedMins}m ${elapsedSecs % 60}s ${Math.round(getTotalGameTimeMs() % 1000)}ms`;
  } else {
    el.textContent = `Game Time: ${elapsedSecs}s ${Math.round(getTotalGameTimeMs() % 1000)}ms`;
  }
}

function startGameTimeCounter() {
  if (gameTimeInterval) clearInterval(gameTimeInterval);
  updateGameTimeCounter();
  gameTimeInterval = setInterval(() => {
    if (document.getElementById('settings').hidden) {
      clearInterval(gameTimeInterval);
      gameTimeInterval = null;
      return;
    }
    updateGameTimeCounter();
  }, 250);
}

function resetGameTime() {
  clearInterval(gameTimeInterval);
  localStorage.setItem('frenchGameTime', 0);
  prevGameTime = 0;
  activeGameStart = isGameShown() && !document.hidden ? performance.now() : null;
  startGameTimeCounter();
}

let startTime = performance.now();
let uptimeInterval = null;
function startUptimeCounter() {
  updateUptimeCounter();
  uptimeInterval = setInterval(() => {
    updateUptimeCounter();
  }, 1000);
}
let prevUptime = load('frenchUptime', 0);
setInterval(() => localStorage.setItem('frenchUptime', (performance.now() - startTime) + prevUptime), 10000)

function updateUptimeCounter() {
  const t = document.getElementById('uptimeCounter');
  const g = document.getElementById('gameTimeCounter');
  const elapsedSecs = Math.floor(((performance.now() - startTime) + prevUptime) / 1000);
  const elapsedMins = Math.floor(elapsedSecs / 60);
  if (elapsedSecs >= 3600) {
    const elapsedHours = Math.floor(elapsedSecs / 3600);
    t.textContent = `Your Uptime: ${elapsedHours}h ${elapsedMins % 60}m ${elapsedSecs % 60}s`;
  } else if (elapsedSecs >= 60) {
    t.textContent = `Your Uptime: ${elapsedMins}m ${elapsedSecs % 60}s`;
  } else {
    t.textContent = `Your Uptime: ${elapsedSecs}s`;
  }
  while (t.textContent.length > g.textContent.length) {
    g.textContent = `${g.textContent} `;
  }
  while (t.textContent.length < g.textContent.length) {
    t.textContent = `${t.textContent} `;
  }
}

function showSettings() {
  setHashQuietly('settings');
  restoreButtons();
  document.getElementById('settings').hidden = false;
  document.getElementById('settings-btn').hidden = true;
  document.getElementById('landing').hidden = true;
  document.getElementById('gamemode').hidden = true;
  document.getElementById('game').hidden = true;
  document.getElementById('result').hidden = true;
  document.getElementById('text-outline').checked = textOutline;
  document.getElementById('energy-saver').checked = energySaver;
  document.getElementById('fps-counter-checkbox').checked = showFps;
  document.getElementById('apply-settings').classList.remove('btn-loaded');
  document.getElementById('apply-settings-and-exit').classList.remove('btn-loaded');
  startUptimeCounter();
  startGameTimeCounter();
}

function setSettings() {
  document.getElementById('applied-message').textContent = 'Settings Applied!';
  setTimeout(() => {
    document.getElementById('applied-message').textContent = '';
  }, 2000);
  document.getElementById('apply-settings').classList.remove('btn-loaded');
  document.getElementById('apply-settings-and-exit').classList.remove('btn-loaded');

  localStorage.setItem('text-outline', document.getElementById('text-outline').checked);
  textOutline = document.getElementById('text-outline').checked === true;
  localStorage.setItem('energy-saver', document.getElementById('energy-saver').checked);
  energySaver = document.getElementById('energy-saver').checked === true;
  localStorage.setItem('fps-counter', document.getElementById('fps-counter-checkbox').checked);
  showFps = document.getElementById('fps-counter-checkbox').checked === true;

  applyTextOutline();
  applyEnergySaver();
  setShowFps(showFps);
}

function settingChanged() {
  try {
    document.getElementById('apply-settings').classList.add('btn-loaded');
    document.getElementById('apply-settings-and-exit').classList.add('btn-loaded');
  } catch {}
}

function clearData(btn) {
  resetAllScore();
  clearInterval(uptimeInterval);
  clearInterval(gameTimeInterval);
  resetUptime();
  resetGameTime();
  startUptimeCounter();
  startGameTimeCounter();
  mistakesPhrases.length = 0;
  saveMistakes();
  try {
    btn.textContent = 'Cleared!';
    setTimeout(() => {
      win8Flip(btn);
      setTimeout(() => { btn.textContent = 'Clear All Data On This Site'; }, 100 );
    }, 1500);
    } catch {}
}

function isTextOutlineActive() {
  return textOutline === false;
}

function applyTextOutline() {
  document.documentElement.classList.toggle('text-outline', isTextOutlineActive());
  if (isTextOutlineActive()) {
    document.documentElement.style.setProperty('--text-outline-width', '0px');
  } else {
    applyTheme();
  }
}

function resetUptime() {
  localStorage.setItem('frenchUptime', 0);

  prevUptime = 0;
  startTime = performance.now();
  clearInterval(uptimeInterval);
  startUptimeCounter();
}

function updateModeSchedules() {
  console.log('works3');
  if (!serverCalendar) return;
  const year  = Number(serverCalendar[0]);
  const month = Number(serverCalendar[1]);
  const day   = Number(serverCalendar[2]);

  Object.keys(LIMITED_SCHEDULE).forEach(mode => {
    const label = document.querySelector(`[data-mode="${mode}"] .mode-dates`);
    if (!label) return;
    const s = LIMITED_SCHEDULE[mode];
    const today = ymd(year, month, day);
    if (isModeLive(mode, year, month, day)) {
      const left = daysLeftInMode(mode, year, month, day);
      label.textContent = left === 0 ? 'Ends tonight!' : `Live \u2022 ${left}d left`;
    } else if (today < ymd(...s.start)) {
      label.textContent = `Starts ${new Date(Date.UTC(2000, s.start[1] - 1, s.start[2])).toLocaleString('en', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
    } else {
      label.textContent = 'Ended';
    }
    console.log('works');
  });
  console.log('works2');
}

const WIN8_TARGETS = 'button, .btn, .theme-btn, .r-btn';

let win8Current = null;
let win8Rect = null;
let win8Pressed = false;
let win8SwallowClick = false;

function isEnergySaverActive() {
  return energySaver === true;
}

function applyEnergySaver() {
  document.documentElement.classList.toggle('energy-saver', isEnergySaverActive());
  win8Reset();
}

const win8Allowed = () => !isEnergySaverActive();
const win8Dimmed = b => b.disabled || b.matches('.btn:not(.btn-loaded), .r-btn:not(.r-btn-loaded)');
const win8Target = e => (e.target instanceof Element ? e.target.closest(WIN8_TARGETS) : null);
const win8Inside = e => !!win8Rect &&
  e.clientX >= win8Rect.left && e.clientX <= win8Rect.right &&
  e.clientY >= win8Rect.top && e.clientY <= win8Rect.bottom;

function win8Reset() {
  if (win8Current) {
    ['--rx', '--ry', '--scale', '--gx', '--gy', '--glare'].forEach(p => win8Current.style.removeProperty(p));
  }
  win8Current = null;
  win8Rect = null;
  win8Pressed = false;
}

function win8Tilt(e) {
  if (!win8Current) return;
  if (!win8Allowed() || win8Dimmed(win8Current)) { win8Reset(); return; }
  if (!win8Rect.width || !win8Rect.height) return;

  const nx = Math.max(0, Math.min(1, (e.clientX - win8Rect.left) / win8Rect.width));
  const ny = Math.max(0, Math.min(1, (e.clientY - win8Rect.top) / win8Rect.height));
  const max = win8Pressed ? 26 : 14;
  const s = win8Current.style;
  s.setProperty('--rx', `${(-(ny * 2 - 1) * max).toFixed(2)}deg`);
  s.setProperty('--ry', `${((nx * 2 - 1) * max).toFixed(2)}deg`);
  s.setProperty('--scale', win8Pressed ? 0.94 : 1.02);
  s.setProperty('--gx', `${(nx * 100).toFixed(1)}%`);
  s.setProperty('--gy', `${(ny * 100).toFixed(1)}%`);
  s.setProperty('--glare', win8Pressed ? '1.3' : '1');
}

function win8Enter(e) {
  const btn = win8Target(e);
  if (btn === win8Current) return;
  win8Reset();
  if (!btn || !win8Allowed() || win8Dimmed(btn)) return;
  win8Current = btn;
  win8Rect = btn.getBoundingClientRect();
}

function win8Flip(btn) {
  if (!btn || !win8Allowed() || win8Dimmed(btn) || btn.dataset.flipping === '1') return;
  btn.dataset.flipping = '1';
  const done = () => { delete btn.dataset.flipping; };
  const anim = btn.animate([
    { transform: 'rotateY(0deg) scale(1)' },
    { transform: 'rotateY(180deg) scale(0.94)' },
    { transform: 'rotateY(360deg) scale(1)' }
  ], { duration: 520, easing: 'cubic-bezier(0.1, 0.9, 0.2, 1)', composite: 'add' });
  anim.onfinish = done;
  anim.oncancel = done;
}

document.addEventListener('pointerover', win8Enter);
document.addEventListener('pointermove', e => {
  if (e.pointerType === 'touch' && !win8Pressed) return;
  if (win8Current && !win8Pressed && !win8Inside(e)) win8Reset();
  if (!win8Current) win8Enter(e);
  win8Tilt(e);
});
document.addEventListener('pointerdown', e => {
  win8Enter(e);
  if (!win8Current) return;
  win8Pressed = true;
  try { win8Current.setPointerCapture(e.pointerId); } catch {}
  win8Tilt(e);
});
document.addEventListener('pointerup', e => {
  if (!win8Current) return;
  if (!win8Inside(e)) {
    win8SwallowClick = true;
    setTimeout(() => { win8SwallowClick = false; }, 0);
  }
  win8Pressed = false;
  if (e.pointerType === 'touch' || !win8Inside(e)) win8Reset(); else win8Tilt(e);
});
document.addEventListener('pointercancel', win8Reset);
document.addEventListener('pointerout', e => {
  if (win8Current && !win8Pressed && !win8Inside(e)) win8Reset();
});
window.addEventListener('blur', win8Reset);

const WIN8_NAV = [
  '#landing [data-page="game"]',
  '#landing a[href^="#"] > button',
  '#gamemode button:not(.r-btn)',
  '#game .back',
  '#game .submit',
  '#game .reroll',
  '#editPhrasesBtn',
  '#custom .back',
  '#playCustomPhrasesBtn',
  '#result .back',
  '#goAgain',
  '#abtErrors a[href^="#"] > button',
  '#bugs a[href^="#"] > button',
  '#settings-btn',
  '#hardReloadBtn',
  '#cancelSettingsBtn',
  '#apply-settings-and-exit'
].join(',');
const WIN8_SCREENS = ['landing', 'gamemode', 'game', 'result', 'custom', 'abtErrors', 'bugs', 'settings'];
const WIN8_EASE = 'cubic-bezier(0.1, 0.9, 0.2, 1)';
const WIN8_MS = 650;

let win8Busy = false;
let win8Bypass = false;

async function win8Zoom(btn) {
  win8Busy = true;
  win8Reset();

  const rect = btn.getBoundingClientRect();
  const cs = getComputedStyle(btn);
  const W = document.documentElement.clientWidth;
  const H = window.innerHeight;

  const stage = document.createElement('div');
  stage.className = 'win8-stage';
  stage.setAttribute('aria-hidden', 'true');
  stage.innerHTML = '<div class="win8-card"><div class="win8-front"></div><div class="win8-back"></div></div>';
  const card = stage.firstChild;
  const front = card.children[0];
  const back = card.children[1];
    front.textContent = btn.textContent.trim();
  back.textContent = btn.dataset.backText || '';

    const faceStyles = {
    fontFamily: cs.fontFamily,
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    color: cs.color,
    backgroundColor: cs.backgroundColor,
    boxShadow: 'none',
    border: 'none'
  };

  Object.assign(front.style, faceStyles);
    Object.assign(back.style, faceStyles, {
    fontSize: 'clamp(1.75rem, 4vw, 3rem)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    textAlign: 'center',
    padding: '24px',
    boxSizing: 'border-box'
  });
  front.textContent = btn.textContent.trim();
  Object.assign(front.style, {
    fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight,
    color: cs.color, backgroundColor: cs.backgroundColor, boxShadow: cs.boxShadow
  });
  back.style.backgroundColor = cs.backgroundColor;
  Object.assign(stage.style, {
    left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px'
  });
  document.body.appendChild(stage);
  btn.style.visibility = 'hidden';

  const opts = { duration: WIN8_MS, easing: WIN8_EASE, fill: 'forwards' };
  const grow = stage.animate([
    { left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px' },
    { left: '0px', top: '0px', width: W + 'px', height: H + 'px' }
  ], opts);
  const turn = card.animate([{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(180deg)' }], opts);

  try {
    await Promise.all([grow.finished, turn.finished]);

    let changed = false;
    let lastChange = 0;
    const observer = new MutationObserver(() => { changed = true; lastChange = performance.now(); });
    WIN8_SCREENS.forEach(id => {
      const el = document.getElementById(id);
      if (el) observer.observe(el, { attributes: true, attributeFilter: ['hidden'] });
    });

    win8Bypass = true;
    try { (btn.closest('a[href]') || btn).click(); } finally { win8Bypass = false; }

    const start = performance.now();
    await new Promise(resolve => {
      const tick = () => {
        const now = performance.now();
        const loading = document.documentElement.classList.contains('loading') || document.documentElement.classList.contains('loading-game');
        if (changed && now - lastChange > 150) return resolve();
        if (!changed && !loading && now - start > 600) return resolve();
        if (now - start > 4000) return resolve();
        setTimeout(tick, 30);
      };
      tick();
    });
    observer.disconnect();
  } catch {
  } finally {
    btn.style.visibility = '';
    stage.style.pointerEvents = 'none';
    win8Busy = false;
    const fade = stage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: 'ease-out', fill: 'forwards' });
    fade.onfinish = fade.oncancel = () => stage.remove();
  }
}

document.addEventListener('click', e => {
  if (win8Bypass) return;
  const btn = win8Target(e);
  if (!btn || !win8Allowed() || win8Dimmed(btn)) return;

  if (btn.matches(WIN8_NAV)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (win8Busy) return;
    win8Zoom(btn);
  } else {
    win8Flip(btn);
  }
}, true);

let setShowFps = () => {};

function createFpsCounter() {
  const badge = document.getElementById('fps-counter');

  let prevTime = performance.now();
  let latestDelta = 0;
  let minFps = Infinity;
  let maxFps = 0;
  let warmupFrames = 0;
  let rafId = null;
  let intervalId = null;

  function measureFrame(now) {
    if (!showFps) {
      rafId = null;
      return;
    }

    const delta = now - prevTime;
    prevTime = now;

    if (!document.hidden && delta > 0 && delta < 500) {
      latestDelta = delta;
      warmupFrames++;

      if (warmupFrames > 3) {
        const instantFps = Math.round(1000 / delta);
        if (instantFps < minFps) minFps = instantFps;
        if (instantFps > maxFps) maxFps = instantFps;
      }

    }

    rafId = requestAnimationFrame(measureFrame);
  }

  function startFps() {
    badge.hidden = false;
    prevTime = performance.now();
    warmupFrames = 0;

    if (rafId === null) {
      rafId = requestAnimationFrame(measureFrame);
    }
    if (intervalId === null) {
      intervalId = setInterval(() => {
        if (!showFps) return;
        if (latestDelta > 0) {
          const fps = Math.round(1000 / latestDelta);
          const lowStr = minFps === Infinity ? '--' : minFps;
          const highStr = maxFps === 0 ? '--' : maxFps;
          badge.textContent = `FPS: ${fps} (${latestDelta.toFixed(1)}ms) | Low: ${lowStr} | High: ${highStr}`;
          badge.style.color = fps <= 32 ? '#ff5252' : fps < 50 ? '#ffd740' : '#4CAF50';
        }
      }, 2);
    }
  }

  function stopFps() {
    badge.hidden = true;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
  }

  setShowFps = (val) => {
    showFps = Boolean(val);
    if (showFps) startFps();
    else stopFps();
  };

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && showFps) {
      prevTime = performance.now();
      warmupFrames = 0;
    }
  });

  if (showFps) startFps();
  else stopFps();
}

createFpsCounter();


(function setupFocusArrow() {
  const arrow = document.createElement('div');
  arrow.id = 'focus-arrow';
  arrow.className = 'point-left';
  arrow.setAttribute('aria-hidden', 'true');

  const shape = document.createElement('div');
  shape.id = 'focus-arrow-shape';
  arrow.appendChild(shape);

  document.body.appendChild(arrow);


  let activeTarget = null;
  let rafId = null;

      function updateArrowPosition() {
    if (!activeTarget || !document.body.contains(activeTarget)) {
      arrow.classList.remove('visible');
      return;
    }

    const rect = activeTarget.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      arrow.classList.remove('visible');
      return;
    }

    const wasHidden = !arrow.classList.contains('visible');

    const gap = 6;
    const arrowW = 11;
    const arrowH = 16;
    const viewportW = document.documentElement.clientWidth;

    const overflowRight = (rect.right + gap + arrowW) > (viewportW - 4);
    const y = rect.top + (rect.height / 2) - (arrowH / 2);
    let x;

    if (overflowRight) {
      arrow.classList.remove('point-left');
      arrow.classList.add('point-right');
      x = Math.max(4, rect.left - gap - arrowW);
    } else {
      arrow.classList.remove('point-right');
      arrow.classList.add('point-left');
      x = rect.right + gap;
    }

    if (wasHidden && !document.documentElement.classList.contains('energy-saver')) {
      arrow.style.transition = 'none';
      arrow.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(2.5)`;
      arrow.classList.add('visible');

      void arrow.offsetWidth;
      arrow.style.transition = '';
      arrow.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(1)`;
    } else {
      arrow.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(1)`;
      arrow.classList.add('visible');
    }
  }

    document.addEventListener('focusin', (e) => {
    if (!e.target.matches(':focus-visible')) return;

    const target = e.target.querySelector('button') ||
      (e.target.matches('a[href], button, .btn, .theme-btn, .r-btn, .select') ? e.target : null);

    if (target) {
      activeTarget = target;
      updateArrowPosition();
    } else {
      activeTarget = null;
      arrow.classList.remove('visible');
    }
  });

  document.addEventListener('focusout', () => {
    setTimeout(() => {
      const focused = document.activeElement;
      if (!focused || !focused.matches(':focus-visible')) {
        activeTarget = null;
        arrow.classList.remove('visible');
      }
    }, 0);
  });

  document.addEventListener('pointerdown', () => {
    activeTarget = null;
    arrow.classList.remove('visible');
  });

  window.addEventListener('resize', updateArrowPosition, { passive: true });
  window.addEventListener('scroll', updateArrowPosition, { passive: true });
})();

const SCREENS = ['landing', 'gamemode', 'game', 'result', 'custom', 'abtErrors', 'bugs', 'theme', 'settings'];

const ROUTES = {
  bugs: showBugs,
  gamemode: gamemode,
  start: showLanding,
  errors: showAbtErrors,
  game: startGame,
  custom: playCustom,
  theme: customTheme,
  settings: showSettings
};

function routeFromHash() {
  const name = location.hash.slice(1);
  if (internalHash === name) { internalHash = null; return; }
  if (!ROUTES[name]) {document.getElementById('landing').hidden = false; setHashQuietly('start'); return}

  SCREENS.forEach(id => {try{document.getElementById(id).hidden = true;} catch{}});
  ROUTES[name]();
  if (name === 'theme') {
    showLanding();
  }
}

window.addEventListener('hashchange', routeFromHash);

document.querySelectorAll('.btn, .theme-btn, .r-btn').forEach(element => {
  if (
    element.id !== 'apply-settings' &&
    element.id !== 'apply-settings-and-exit'
  ) {
    element.classList.add('btn-loaded');
  }
});

document.querySelectorAll('.r-btn').forEach(element => {
    element.classList.add('r-btn-loaded');
});

document.querySelectorAll('input[type="number"]').forEach(input => {
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '');

      if (Number(input.value) > 255) {
        input.value = 255;
      }
    });
  });

document.querySelectorAll('.customTheme').forEach(() => {
  addEventListener('paste', (event) => {
    const pastedText = (event.clipboardData || window.clipboardData).getData('text');

    const numbers = pastedText.match(/\d+/g);

    if (numbers && numbers.length >= 3) {
      event.preventDefault();

      document.getElementById('customThemeRgb1').value = Math.min(255, Number(numbers[0]));
      document.getElementById('customThemeRgb2').value = Math.min(255, Number(numbers[1]));
      document.getElementById('customThemeRgb3').value = Math.min(255, Number(numbers[2]));

      document.getElementById('customThemeRgb3').focus();
    }
  });
});

function setFavicon() {
  const icon = document.getElementById('favicon');
  if (!icon) return;

  if (serverCalendar) {
    year = Number(serverCalendar[0]);
    month = Number(serverCalendar[1]);
    day = Number(serverCalendar[2]);
  } else {
    const local = new Date();
    year = local.getFullYear();
    month = local.getMonth() + 1;
    day = local.getDate();
  }

  const isWinter =
    (month === 12 && day >= 21) ||
    month === 1 ||
    month === 2 ||
    (month === 3 && day <= 19);

  const isPastMarch19 =
    (month === 3 && day > 19) ||
    (month > 3 && month < 11);

  if (isWinter) {
    icon.href = "Images/December/favicon-winter.ico";
    document.getElementById('loading-img-hd').src = "Images/December/favicon-winter.png";
  } else if (isPastMarch19) {
    icon.href = "Images/favicon-icon.ico";
    document.getElementById('loading-img-hd').src = "Images/favicon-icon.png";
  } else {
    icon.href = "Images/November/favicon-thanksgiving.ico";
    document.getElementById('loading-img-hd').src = "Images/November/favicon-thanksgiving.png"
  }
}
setFavicon();

function playCustom() {
  if (customPhrases === allPhrases) custom();
  else if (customPhrases.length === 0) {
    error('Cannot Play With No Phrases');
    custom();
  } else {
    startGame('custom');
  }
}

function playAgain() {
  if (currentMode === 'mistakes' && mistakesPhrases.length === 0) {
    gamemode();
  } else {  
    pickPhrase();
    startGame();
  }
}

const link = document.getElementById("discussBtn");

if (link) {
  link.addEventListener("click", async (e) => {
    e.preventDefault();
    const originalText = link.textContent;
    link.textContent = "Opening...";
    document.documentElement.classList.add('loading');
    document.getElementById('error').hidden = false;
    document.getElementById('error').textContent = 'Loading...';
    document.getElementById('loading-img-hd').hidden = false;

    const proto = "https://";
    const ghHost = ["github", "com"].join(".");
    const fallbackUrl = `${proto}${ghHost}/bamslam1/french/discussions`;

    try {
      const apiHost = ["api", "rss2json", "com"].join(".");
      const apiUrl = new URL(`${proto}${apiHost}/v1/api.json`);
      apiUrl.searchParams.set("rss_url", `${fallbackUrl}.atom`);

      const response = await fetch(apiUrl.toString());
      const data = await response.json();

      if (data.status === "ok" && data.items && data.items.length > 0) {
        const targetUrl = new URL(data.items[0].link);
        if (targetUrl.hostname === 'github.com') {
          window.location.href = targetUrl.toString();
        } else {
        window.location.href = fallbackUrl;
        }
      }
      } catch (err) {
      link.textContent = originalText;
      window.location.href = fallbackUrl;
    }
  });
}

const BUTTON_ACTIONS = [

  // OVERLAY
  ['.reset-score',                      () => { score.wins = 0; score.losses = 0; updateScore(); }],
  ['.reset-score2',                     () => resetAllScore()],
  ['#settings-btn',                     () => showSettings()],

  // COPY BUTTON
  ['#urlCopy',                          () => copyLink()],
  ['#landing [data-page="game"]',   () => gamemode()],

  // GAMEMODE
  ['#gamemode .back',                   () => showLanding()],
  ['#gamemode button[data-mode]',       btn => startGame(btn.dataset.mode)],
  ['#playCustomBtn',                    () => playCustom()],
  ['#gamemode .r-btn',                  () => resetAllScore()],

  // GAME
  ['#game .back',                       () => gamemode()],
  ['#mute',                             () => toggleMute()],
  ['#game .submit',                     e => { checkAnswer();}],
  ['#game .reroll',                     () => reroll()],
  ['#editPhrasesBtn',                   () => custom()],
  ['#hint-btn',                         btn => { score.hints++; updateScore(); btn.hidden = true; hint(); }],
  ['#game .listenControls > button',    () => speak()],

  // CUSTOM GAMEMODE
  ['#custom .back',                     () => gamemode()],
  ['#addCustomBtn',                     () => addToCustom()],
  ['#playCustomPhrasesBtn',             () => playCustom()],
  ['#custom .r-btn',                    () => removeFromList()],

  // RESULT
  ['#result .back',                     () => playAgain()],
  ['#result button[data-page="result"]:not(.back)', () => playAgain()],
  ['#result .listenControls > button',  () => speak(prevFrench || current?.french)],

  // SETTINGS
  ['#cancelSettingsBtn',                () => { setPrevHash(); document.getElementById('settings-btn').hidden = false; }],
  ['#clearUptime',                      () => resetUptime()],
  ['#clearGameTime',                    () => resetGameTime()],
  ['#clearDataBtn',                     btn => clearData(btn)],
  ['#apply-settings',                   () => setSettings()],
  ['#apply-settings-and-exit',          () => { setSettings(); setPrevHash(); }],
  ['#hardReloadBtn',                    () => {
    setTimeout(() => {
    hardReload();
  }, 300);}],
  ['#settings label.opt',               () => settingChanged()],

  // THEME
  ['#customThemeOption',                () => {}]
];

BUTTON_ACTIONS.forEach(([selector, action]) => {
  document.querySelectorAll(selector).forEach(el => {
    el.addEventListener('click', () => action(el));
  });
});

document.addEventListener('click', function(e) {
  const unloadedBtn = e.target.closest('.btn:not(.btn-loaded)');

  if (unloadedBtn) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
}, true);

applyEnergySaver();
applyTextOutline();

document.querySelector('.select').hidden = false;
document.querySelector('.select-temp').hidden = true;
document.querySelector('.loading-img').hidden = true;
if (!document.documentElement.classList.contains('loading-game')) {
  document.getElementById('error').hidden = true;
  document.getElementById('loading-img-hd').hidden = true;
  document.documentElement.classList.remove('loading');
} else {
  document.getElementById('loading-img-hd').hidden = false;
}

routeFromHash();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js');
  });
}

Object.assign(window, {
  customTheme,
  setCustomTheme,
  checkAnswer,
  addToCustom
});
})();
