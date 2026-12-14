// Musicamp Web - the music robot in your browser.
// The same ideas as the full project (python/musicamp.py + TouchDesigner), rebuilt for a website:
//   EARS  : the browser's speech recognition (Chrome / Edge)      BRAIN : mood words (English + Khmer)
//   MUSIC : YouTube, from a checked song list (songs.js)           SHOW  : landscape, robot, you (camera AI)

const $ = (id) => document.getElementById(id);
const stage = $('stage');

// ---------------------------------------------------------------- 1. fit the 1280 x 720 stage to the window
function fit() {
  const scale = Math.min(innerWidth / 1280, innerHeight / 720);
  stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
}
addEventListener('resize', fit);
fit();

// ---------------------------------------------------------------- 2. state + settings
const MOOD_COLORS = {
  calm: '#3FD7F2', happy: '#FFD84D', sad: '#5B8CFF', stressed: '#A78BFA', excited: '#FF5FB0',
  tired: '#9AA3D9', angry: '#FF5A5A', romantic: '#FF86B9', lonely: '#8E83FF', bored: '#66FF9E'
};
const STATUS_TEXT = { listening: 'Listening', hearing: 'Hearing you…', thinking: 'Thinking…',
                      speaking: 'Speaking', playing: 'Playing', ready: 'Ready' };
const S = { screen: 'home', mood: 'calm', status: 'ready', say: 'Hi! Tell me how you feel.',
            current: null, paused: false, mouth: 0, voice: 0 };
const DEFAULTS = { volume: 'high', voice: 'on', next: 'next', background: 'mood', camera: 'on', language: 'en' };
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('musicamp-settings') || '{}') }; } catch (e) { /* ignore */ }

// ---------------------------------------------------------------- 3. the robot (same drawing + moods as the show)
const ROBOT_MOODS = {
  calm: ['#3FD7F2', '#7B5CFF'], happy: ['#FFD84D', '#FF6FB5'], sad: ['#5B8CFF', '#3FD7F2'],
  stressed: ['#A78BFA', '#3FE0D0'], excited: ['#FF5FB0', '#FFB020'], tired: ['#9AA3D9', '#6C7BD9'],
  angry: ['#FF5A5A', '#FF9F1C'], romantic: ['#FF86B9', '#FF5FA0'], lonely: ['#8E83FF', '#5B8CFF'], bored: ['#66FF9E', '#3FD7F2']
};
const EYE_FOR_MOOD = { calm: 'pill', happy: 'arc', excited: 'star', sad: 'sad', lonely: 'sad', stressed: 'chevron',
                       tired: 'half', angry: 'angry', romantic: 'heart', bored: 'flat' };
const SMILE_FOR_MOOD = { calm: 'smile', happy: 'grin', excited: 'grin', romantic: 'smile', sad: 'frown', lonely: 'frown',
                         angry: 'frown', stressed: 'flat', tired: 'flat', bored: 'flat' };
const EYES = {
  pill: '<rect class="c1-fill" x="-13" y="-17" width="26" height="34" rx="13"/>',
  arc: '<path class="c1-stroke" d="M-15 6 Q0 -18 15 6" fill="none" stroke-width="7" stroke-linecap="round"/>',
  star: '<path class="c1-fill" d="M0 -18 L4.5 -4.5 L18 0 L4.5 4.5 L0 18 L-4.5 4.5 L-18 0 L-4.5 -4.5 Z"/>',
  sad: '<path class="c1-fill" d="M-13 -4 L13 -13 L13 11 Q13 17 7 17 L-7 17 Q-13 17 -13 11 Z"/>',
  angry: '<path class="c1-fill" d="M-13 -15 L13 -5 L13 11 Q13 17 7 17 L-7 17 Q-13 17 -13 11 Z"/>',
  half: '<path class="c1-fill" d="M-14 2 L14 2 L14 5 Q14 14 0 14 Q-14 14 -14 5 Z"/>',
  flat: '<rect class="c1-fill" x="-14" y="-2" width="28" height="6" rx="3"/>',
  chevron: '<path class="c1-stroke" d="M-9 -12 L9 0 L-9 12" fill="none" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>',
  heart: '<path class="c1-fill" transform="scale(1.35)" d="M0 11 C-17 0 -15 -15 -6 -13 C-2 -12 0 -8 0 -6 C0 -8 2 -12 6 -13 C15 -15 17 0 0 11 Z"/>'
};
const MOUTHS = {
  smile: '<path class="c1-stroke" d="M-20 -2 Q0 12 20 -2" fill="none" stroke-width="5" stroke-linecap="round"/>',
  grin: '<path class="c1-fill" d="M-24 -4 Q0 22 24 -4 Q0 4 -24 -4 Z"/>',
  frown: '<path class="c1-stroke" d="M-18 8 Q0 -6 18 8" fill="none" stroke-width="5" stroke-linecap="round"/>',
  flat: '<path class="c1-stroke" d="M-15 3 L15 3" fill="none" stroke-width="5" stroke-linecap="round"/>',
  oh: '<circle class="c1-stroke" r="7" fill="none" stroke-width="4"/>'
};
const BAR_X = [-28, -14, 0, 14, 28], BAR_W = [0.55, 0.85, 1, 0.85, 0.55];
const shown = { look: '', mouth: '' };

function renderRobot() {
  const mood = ROBOT_MOODS[S.mood] ? S.mood : 'calm', status = S.status;
  const root = document.documentElement;
  root.style.setProperty('--c1', ROBOT_MOODS[mood][0]);
  root.style.setProperty('--c2', ROBOT_MOODS[mood][1]);
  $('robot').setAttribute('class', status + (['happy', 'romantic', 'excited'].includes(mood) ? ' blush' : ''));
  const look = ['thinking', 'listening', 'hearing'].includes(status) ? 'pill' : EYE_FOR_MOOD[mood];
  if (look !== shown.look) { $('eyeL').innerHTML = $('eyeR').innerHTML = EYES[look]; shown.look = look; }
  $('eyeshift').setAttribute('transform', status === 'thinking' ? 'translate(7 -7)' : 'translate(0 0)');
  if (status === 'speaking') {
    const open = Math.max(0.15, Math.min(1, S.mouth));
    $('mouth').innerHTML = BAR_X.map((x, i) => {
      const h = 6 + open * 26 * BAR_W[i] * (0.7 + Math.random() * 0.6);
      return `<rect class="c1-fill" x="${x - 4}" y="${-h / 2}" width="8" height="${h}" rx="4"/>`;
    }).join('');
    shown.mouth = 'bars';
  } else {
    const m = status === 'thinking' ? 'oh' : SMILE_FOR_MOOD[mood];
    if (m !== shown.mouth) { $('mouth').innerHTML = MOUTHS[m]; shown.mouth = m; }
  }
  const v = ['hearing', 'listening'].includes(status) ? Math.min(1, S.voice) : 0;
  $('ringscale').setAttribute('transform', `scale(${1 + v * 0.22})`);
}

// ---------------------------------------------------------------- 4. text cards
function fitTwoLines(el, text) {             // the robot's words always fit in TWO lines
  if (el.dataset.text === text) return;
  el.dataset.text = text;
  el.textContent = text;
  el.style.webkitLineClamp = 'unset';
  let size = 19;
  el.style.fontSize = size + 'px';
  while (el.scrollHeight > size * 1.5 * 2 + 2 && size > 12) { size -= 0.5; el.style.fontSize = size + 'px'; }
  el.style.webkitLineClamp = '2';
}

function render() {
  document.documentElement.style.setProperty('--mood', MOOD_COLORS[S.mood] || MOOD_COLORS.calm);
  $('bubble').className = 'card ' + S.status;
  $('statustext').textContent = STATUS_TEXT[S.status] || 'Ready';
  $('mood').textContent = S.mood;
  fitTwoLines($('say'), S.say);
  const song = S.current;
  $('now').classList.toggle('hidden', !song);
  $('now').classList.toggle('paused', !!S.paused);
  $('nowlabel').textContent = S.paused ? 'Paused' : 'Now playing';
  $('song').textContent = song ? song.song : '';
  $('artist').textContent = song ? song.artist : '';
  $('musicbox').classList.toggle('has', !!song);
  const stop = $('stopbtn');
  stop.classList.toggle('idle', !song);
  stop.classList.toggle('resume', !!song && S.paused);
  $('stoptext').textContent = song && S.paused ? 'Resume song' : 'Stop song & talk';
  $('home').classList.toggle('gone', S.screen !== 'home');
  renderRobot();
}

function show(text, status) { S.say = text; if (status) S.status = status; render(); }
function showYou(text, live) {
  const input = $('youtext');
  if (document.activeElement !== input) input.value = text ? '“' + text + '”' : '';
  $('you').classList.toggle('live', !!live);
  $('you').classList.toggle('empty', !text);
}

// ---------------------------------------------------------------- 5. BRAIN (from python/musicamp.py)
const MOOD_WORDS = {
  happy: ['happy', 'good', 'great', 'glad', 'joy', 'awesome', 'fine', 'nice'],
  sad: ['sad', 'feeling down', 'feel down', "i'm down", 'cry', 'upset', 'unhappy', 'depressed', 'heartbroken', 'feel bad', 'feeling bad'],
  stressed: ['stress', 'anxious', 'worried', 'nervous', 'pressure', 'exam', 'overwhelm'],
  excited: ['excited', 'hyped', 'pumped', 'energy', 'party', 'dance', "can't wait"],
  tired: ['tired', 'sleepy', 'exhausted', 'lazy', 'drained'],
  angry: ['angry', 'mad', 'annoyed', 'furious', 'frustrated', 'hate'],
  calm: ['calm', 'relax', 'chill', 'peaceful', 'focus', 'study'],
  romantic: ['love', 'crush', 'romantic', 'date'],
  lonely: ['lonely', 'alone', 'miss'],
  bored: ['bored', 'boring', 'nothing to do']
};
const KHMER_MOOD_WORDS = {
  happy: ['សប្បាយ', 'រីករាយ'], sad: ['កើតទុក្ខ', 'ក្រៀមក្រំ', 'សោកសៅ', 'យំ', 'ខូចចិត្ត'],
  stressed: ['ស្ត្រេស', 'តានតឹង', 'ព្រួយ', 'បារម្ភ'], excited: ['រំភើប', 'រាំ'], tired: ['ហត់', 'នឿយ', 'ងងុយ'],
  angry: ['ខឹង'], calm: ['ស្ងប់', 'សម្រាក'], romantic: ['ស្នេហា', 'ស្រលាញ់', 'ស្រឡាញ់'], lonely: ['ឯកា', 'នឹក'], bored: ['អផ្សុក']
};
const WAKE_WORDS = ['robot', 'robert', 'row bot', 'musicamp', 'music camp', 'music champ'];
const GREETING = ['hey', 'hi', 'hello', 'okay', 'ok', 'yo', 'oh', 'excuse', 'me'];
const NEXT_PHRASES = ['next song', 'next one', 'different song', 'another song', 'another one', 'change the song', 'change song',
                      'skip', 'something else', 'new song', 'other song', 'one more'];
const STOP_PHRASES = ['stop the music', 'pause the music', 'stop the song', 'pause the song', 'stop music', 'stop playing', 'pause'];
const KHMER_NEXT = ['បទបន្ទាប់', 'បទផ្សេង', 'ប្តូរបទ', 'ប្ដូរបទ', 'បទថ្មី'];
const KHMER_WORDS = ['khmer', 'kmer', 'cambodian', 'cambodia', 'camera song', 'ខ្មែរ'];
const KHMER_LETTERS = /[ក-៿]/;
const REQUEST = /\b(?:can you play|could you play|please play|play|put on|i want to listen to|i wanna listen to|i want to hear|let me hear)\s+(.+)/i;
const GENTLE = ['sad', 'lonely', 'romantic', 'calm', 'tired', 'stressed'];
const has = (text, words) => words.some((w) => text.includes(w));

function findMood(text) {
  const lower = text.toLowerCase();
  for (const [mood, words] of Object.entries(MOOD_WORDS)) if (words.some((w) => lower.includes(w))) return mood;
  for (const [mood, words] of Object.entries(KHMER_MOOD_WORDS)) if (words.some((w) => text.includes(w))) return mood;
  return null;
}

function afterWakeWord(text) {          // "hey robot, next song" -> "next song"; no name at the START -> null
  const lower = text.toLowerCase();
  for (const word of WAKE_WORDS) {
    const at = lower.indexOf(word);
    if (at < 0) continue;
    const before = lower.slice(0, at).split(/\s+/).filter(Boolean).map((w) => w.replace(/[,.!?]/g, ''));
    if (before.every((w) => GREETING.includes(w))) return text.slice(at + word.length).replace(/^[\s,.!?]+|[\s,.!?]+$/g, '');
  }
  return null;
}

const ALL_SONGS = [
  ...Object.entries(window.SONGS).flatMap(([mood, list]) => list.map((s) => ({ ...s, mood, khmer: false }))),
  ...Object.entries(window.KHMER_SONGS).flatMap(([group, list]) => list.map((s) => ({ ...s, mood: group === 'gentle' ? 'calm' : 'happy', khmer: true })))
];
const words = (t) => t.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
  .filter((w) => w && !['by', 'the', 'a', 'song', 'please', 'me', 'some', 'music', 'from', 'of', 'ft', 'feat'].includes(w));

function findSong(name) {               // "golden by harry styles" -> Golden; "ed sheeran" -> one of his songs
  const asked = words(name);
  if (!asked.length) return null;
  let best = null, bestScore = 0;
  for (const s of ALL_SONGS) {
    const title = words(s.song), artist = words(s.artist);
    const titleHit = title.length && title.every((w) => asked.includes(w));
    const artistHit = artist.length && artist.filter((w) => asked.includes(w)).length >= Math.min(2, artist.length);
    const score = (titleHit ? 2 + title.length : 0) + (artistHit ? 1 : 0);
    if (score > bestScore || (score === bestScore && score > 0 && Math.random() < 0.4 && !titleHit)) { best = s; bestScore = score; }
  }
  return bestScore > 0 ? best : null;
}

const played = new Set();
function pickSong(mood, khmer) {
  const pool = khmer ? window.KHMER_SONGS[GENTLE.includes(mood) ? 'gentle' : 'upbeat'] : window.SONGS[mood] || window.SONGS.calm;
  let fresh = pool.filter((s) => !played.has(s.id) && s.id !== (S.current && S.current.id));
  if (!fresh.length) { pool.forEach((s) => played.delete(s.id)); fresh = pool.filter((s) => s.id !== (S.current && S.current.id)); }
  return { ...fresh[Math.floor(Math.random() * fresh.length)], khmer };
}
const name = (s) => s.artist ? `${s.song} by ${s.artist}` : s.song;

async function handle(text, typed = false) {
  text = (text || '').trim();
  if (!text || S.screen === 'home' || busy) return;         // (while the robot speaks, it does not listen)
  const lower = text.toLowerCase().replace(/[.!?]+$/, '');
  const playing = S.current && !S.paused;
  const wake = afterWakeWord(text);
  if (playing && !typed) {                 // the mic also hears the SINGER: only short commands or "Hey robot, ..."
    const short = lower.split(/\s+/).length <= 5;
    if (!(short && (has(lower, NEXT_PHRASES) || has(lower, STOP_PHRASES) || has(text, KHMER_NEXT))) && wake === null) return;
  }
  clearTimeout(resumeTimer);
  showYou(text, false);
  let ask = wake !== null ? wake : text;
  const askLower = ask.toLowerCase();
  if (wake === '') {                       // only "Hey robot"
    if (playing) pauseSong();
    await speak('Yes? How are you feeling?');
    listenNow();
    if (S.current) resumeTimer = setTimeout(() => { if (S.paused) resumeSong(); }, 10000);
    return;
  }
  if (has(askLower, STOP_PHRASES) && !REQUEST.test(ask)) {
    if (S.current) { pauseSong(); await speak('Okay, I paused the music.'); listenNow(); }
    return;
  }
  const khmer = settings.language === 'km' || has(askLower, KHMER_WORDS) || KHMER_LETTERS.test(ask);
  const mood = findMood(ask);
  if (has(askLower, NEXT_PHRASES) || has(ask, KHMER_NEXT)) {
    const keepKhmer = S.current ? S.current.khmer : khmer;
    const song = pickSong(S.mood, keepKhmer);
    return playSong(song, S.mood, `Sure! Here is another one: ${name(song)}.`);
  }
  const request = REQUEST.exec(ask);
  if (request && !(khmer && has(request[1].toLowerCase(), KHMER_WORDS))) {
    const found = findSong(request[1]);
    if (found) return playSong(found, found.khmer ? (mood || S.mood) : found.mood, `Great choice! Playing ${name(found)}.`);
    const song = pickSong(mood || S.mood, khmer);
    return playSong(song, mood || S.mood,
      `I don't have that one in my web song list yet, so here is one I think you'll like: ${name(song)}.`);
  }
  if (mood) {
    const song = pickSong(mood, khmer);
    return playSong(song, mood, khmer ? `You sound ${mood}. Here is a Khmer song for you: ${name(song)}.`
                                      : `It sounds like you're feeling ${mood}. Let's listen to ${name(song)}.`);
  }
  if (khmer) {
    const song = pickSong(S.mood, true);
    return playSong(song, S.mood, `Here is a Khmer song for you: ${name(song)}.`);
  }
  if (/\b(hi|hello|hey)\b/.test(askLower)) { await speak('Hi! Tell me how you feel, and I will find a song for you.'); return listenNow(); }
  await speak('Tell me how you feel, or say "play" and a song name.');
  listenNow();
}

// ---------------------------------------------------------------- 6. VOICE (speaking + listening)
let busy = false, mouthTimer = null, resumeTimer = null;
function speak(text) {
  stopListening();
  busy = true;
  show(text, 'speaking');
  clearInterval(mouthTimer);
  mouthTimer = setInterval(() => { S.mouth = 0.2 + Math.random() * 0.8; renderRobot(); }, 90);
  return new Promise((done) => {
    let finished = false;
    const end = () => { if (finished) return; finished = true; clearInterval(mouthTimer); S.mouth = 0; busy = false; done(); };
    const spoken = text.replace(/[ក-៿]+/g, '').replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').trim() || 'Here is your song!';
    if (settings.voice === 'off' || !('speechSynthesis' in window)) {
      setTimeout(end, Math.min(Math.max(1500, text.length * 45), 5000));       // time to read it
      return;
    }
    const u = new SpeechSynthesisUtterance(spoken);
    u.lang = 'en-US'; u.rate = 1.0;
    u.onend = end; u.onerror = end;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    setTimeout(end, 15000);                                                    // never wait forever
  });
}

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, recRunning = false, wantListen = false, micBlocked = false;
function listenNow() {
  if (S.screen === 'home') return;
  if (S.current && !S.paused) show('Enjoy the song! Say "Hey robot" or "next song", or click Stop to talk.', 'playing');
  else show(micBlocked || !Recognition ? 'Type how you feel at the bottom and press Enter.' : "I'm listening... How do you feel today?", 'listening');
  startListening();
}
function startListening() {
  wantListen = true;
  if (!Recognition || micBlocked || recRunning || busy || S.screen === 'home') return;
  rec = new Recognition();
  rec.lang = settings.language === 'km' ? 'km-KH' : 'en-US';
  rec.continuous = true;
  rec.interimResults = true;
  rec.onresult = (event) => {
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const said = event.results[i][0].transcript.trim();
      const playing = S.current && !S.paused;
      if (!event.results[i].isFinal) {
        if (!playing || afterWakeWord(said) !== null) {
          showYou(said, true);
          S.voice = 0.6; if (!playing) { S.status = 'hearing'; render(); }
        }
      } else {
        S.voice = 0;
        handle(said);
      }
    }
  };
  rec.onerror = (event) => {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      micBlocked = true;
      show('I can\'t hear you - allow the microphone, or type how you feel at the bottom.', 'ready');
    }
  };
  rec.onend = () => { recRunning = false; if (wantListen && !busy) setTimeout(startListening, 300); };
  try { rec.start(); recRunning = true; } catch (error) { recRunning = false; }
}
function stopListening() {
  wantListen = false;
  if (rec) { try { rec.abort(); } catch (error) { /* already stopped */ } }
  recRunning = false;
}

// ---------------------------------------------------------------- 7. MUSIC + BACKGROUND (YouTube)
let musicPlayer = null, bgPlayer = null, musicReady = false, bgMood = '';
const VOLUME = { low: 35, medium: 65, high: 100 };
window.onYouTubeIframeAPIReady = () => {
  musicPlayer = new YT.Player('musicplayer', {
    width: 426, height: 240,
    playerVars: { autoplay: 1, rel: 0, playsinline: 1, controls: 1, modestbranding: 1, origin: location.origin },
    events: {
      onReady: () => { musicReady = true; musicPlayer.setVolume(VOLUME[settings.volume]); },
      onStateChange: (e) => { if (e.data === YT.PlayerState.ENDED) songEnded(); },
      onError: () => songFailed()
    }
  });
  const first = randomOf(window.BACKGROUNDS.calm);
  bgMood = 'calm';
  bgPlayer = new YT.Player('bgplayer', {
    width: 1760, height: 990, videoId: first,
    playerVars: { autoplay: 1, mute: 1, controls: 0, rel: 0, playsinline: 1, start: 30,   // 30 s in: skips intros
                  disablekb: 1, fs: 0, iv_load_policy: 3, modestbranding: 1, origin: location.origin },
    events: {
      onReady: (e) => { e.target.mute(); e.target.playVideo(); },
      onStateChange: (e) => {
        if (e.data === YT.PlayerState.PLAYING) $('bg').classList.remove('fading');
        if (e.data === YT.PlayerState.ENDED) { e.target.seekTo(30); e.target.playVideo(); }
      },
      onError: () => { bgMood = ''; setBackground(S.mood, true); }
    }
  });
};
const randomOf = (list) => list[Math.floor(Math.random() * list.length)];

function setBackground(mood, force = false) {
  const want = settings.background === 'calm' ? 'calm' : (window.BACKGROUNDS[mood] ? mood : 'calm');
  if (!bgPlayer || (!force && want === bgMood)) return;
  bgMood = want;
  $('bg').classList.add('fading');                         // blur out, change, blur back in (like the show)
  setTimeout(() => { bgPlayer.loadVideoById({ videoId: randomOf(window.BACKGROUNDS[want]), startSeconds: 30 }); bgPlayer.mute(); }, 1200);
}

async function playSong(song, mood, reply) {
  S.mood = mood || S.mood;
  setBackground(S.mood);
  played.add(song.id);
  if (S.current && !S.paused && musicReady) musicPlayer.pauseVideo();
  await speak(reply);
  S.current = song; S.paused = false;
  if (musicReady) { musicPlayer.setVolume(VOLUME[settings.volume]); musicPlayer.loadVideoById(song.id); }
  render();
  listenNow();
}
function pauseSong() { if (!S.current) return; S.paused = true; if (musicReady) musicPlayer.pauseVideo(); render(); }
function resumeSong() { if (!S.current) return; S.paused = false; if (musicReady) musicPlayer.playVideo(); listenNow(); }

async function songEnded() {
  if (!S.current || S.paused) return;
  if (settings.next === 'stop') {                           // Settings: When a song ends = Wait for me
    S.current = null; render();
    await speak('That song finished. How do you feel now?');
    return listenNow();
  }
  const song = pickSong(S.mood, S.current.khmer);
  playSong(song, S.mood, `Up next, another song for your mood: ${name(song)}.`);
}
function songFailed() {                                     // a video that will not play here: try another one
  if (!S.current) return;
  const song = pickSong(S.mood, S.current.khmer);
  playSong(song, S.mood, `That video can't play here, so here is ${name(song)}.`);
}

// ---------------------------------------------------------------- 8. YOU, cut out of the camera (MediaPipe, runs in the browser)
const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.4.0';
const video = $('cam'), meCanvas = $('me'), me = meCanvas.getContext('2d');
const maskCanvas = document.createElement('canvas'), maskCtx = maskCanvas.getContext('2d');
const person = document.createElement('canvas'), personCtx = person.getContext('2d');
const glow = document.createElement('canvas'), glowCtx = glow.getContext('2d');
let segmenter = null, camStream = null, camOn = false, lastFrame = 0, maskImage = null;

async function makeSegmenter() {
  const { FilesetResolver, ImageSegmenter } = await import(`${CDN}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`${CDN}/wasm`);
  for (const delegate of ['GPU', 'CPU']) {
    try {
      return await ImageSegmenter.createFromOptions(files, {
        baseOptions: { modelAssetPath: 'selfie_segmenter.tflite', delegate },
        runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false
      });
    } catch (error) { console.warn('segmenter', delegate, error); }
  }
  return null;
}

async function startCamera() {
  if (settings.camera !== 'on' || camOn || !navigator.mediaDevices) return;
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: 'user' }, audio: false });
    video.srcObject = camStream;
    await video.play();
    camOn = true;
    if (!segmenter) segmenter = await makeSegmenter();
    requestAnimationFrame(drawMe);
  } catch (error) { console.warn('camera', error); stopCamera(); }
}
function stopCamera() {
  camOn = false;
  if (camStream) camStream.getTracks().forEach((t) => t.stop());
  camStream = null;
  me.clearRect(0, 0, 1280, 720);
}

function drawMe() {
  if (!camOn) return;
  requestAnimationFrame(drawMe);
  const now = performance.now();
  if (!segmenter || video.readyState < 2 || now - lastFrame < 33) return;   // about 30 pictures a second
  lastFrame = now;
  const vw = video.videoWidth, vh = video.videoHeight;
  const result = segmenter.segmentForVideo(video, now);
  const mask = result.confidenceMasks && result.confidenceMasks[0];
  if (!mask) { result.close(); return; }
  const w = mask.width, h = mask.height, conf = mask.getAsFloat32Array();
  if (maskCanvas.width !== w || maskCanvas.height !== h) {
    maskCanvas.width = w; maskCanvas.height = h; maskImage = maskCtx.createImageData(w, h);
    for (let i = 0; i < w * h; i++) { maskImage.data[i * 4] = maskImage.data[i * 4 + 1] = maskImage.data[i * 4 + 2] = 255; }
  }
  for (let i = 0; i < w * h; i++) {                         // soft edge: 0.35 .. 0.75 confidence
    const a = Math.min(1, Math.max(0, (conf[i] - 0.35) / 0.4));
    maskImage.data[i * 4 + 3] = a * 255;
  }
  result.close();
  maskCtx.putImageData(maskImage, 0, 0);
  for (const c of [person, glow]) if (c.width !== vw || c.height !== vh) { c.width = vw; c.height = vh; }
  personCtx.globalCompositeOperation = 'copy'; personCtx.drawImage(video, 0, 0, vw, vh);
  personCtx.globalCompositeOperation = 'destination-in'; personCtx.drawImage(maskCanvas, 0, 0, vw, vh);
  glowCtx.globalCompositeOperation = 'copy'; glowCtx.drawImage(maskCanvas, 0, 0, vw, vh);
  glowCtx.globalCompositeOperation = 'source-in'; glowCtx.fillStyle = MOOD_COLORS[S.mood] || MOOD_COLORS.calm;
  glowCtx.fillRect(0, 0, vw, vh);
  const H = 560, W = H * vw / vh, x = (1280 - W) / 2, y = 720 - H;   // big, bottom-centre (like the show)
  me.clearRect(0, 0, 1280, 720);
  me.save();
  me.translate(x + W, y); me.scale(-1, 1);                  // mirror, like looking in a mirror
  me.filter = 'blur(16px)'; me.globalAlpha = 0.95;
  me.drawImage(glow, -10, -10, W + 20, H + 20);
  me.filter = 'blur(4px)'; me.drawImage(glow, -3, -3, W + 6, H + 6);
  me.filter = 'none'; me.globalAlpha = 1;
  me.drawImage(person, 0, 0, W, H);
  me.restore();
}

// ---------------------------------------------------------------- 9. buttons
function applySettings() {
  document.querySelectorAll('#settings .opts').forEach((group) => {
    group.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', settings[group.dataset.key] === b.dataset.v));
  });
  localStorage.setItem('musicamp-settings', JSON.stringify(settings));
}
document.querySelectorAll('#settings .opts button').forEach((b) => b.addEventListener('click', () => {
  const key = b.parentElement.dataset.key, value = b.dataset.v;
  settings[key] = value;
  applySettings();
  if (key === 'volume' && musicReady) musicPlayer.setVolume(VOLUME[value]);
  if (key === 'background') setBackground(S.mood);
  if (key === 'camera' && S.screen !== 'home') { if (value === 'on') startCamera(); else stopCamera(); }
  if (key === 'language') { stopListening(); if (!busy) startListening(); }
}));
const openSettings = (open) => {
  $('settings').classList.toggle('closed', !open);
  $('setshade').classList.toggle('closed', !open);
  $('setbtn').classList.toggle('on', open);
};
$('setbtn').addEventListener('click', () => openSettings($('settings').classList.contains('closed')));
$('setdone').addEventListener('click', () => openSettings(false));
$('setshade').addEventListener('click', () => openSettings(false));

$('stopbtn').addEventListener('click', async () => {
  if (!S.current) return;
  clearTimeout(resumeTimer);
  if (S.paused) return resumeSong();
  pauseSong();
  show('Music paused. I\'m listening...', 'listening');
  startListening();
});

$('you').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('youtext').value.replace(/[“”]/g, '').trim();
  $('youtext').blur();
  handle(text, true);
});
$('youtext').addEventListener('focus', () => $('youtext').select());

$('helpbtn').addEventListener('click', () => { $('home').classList.add('helping'); $('guide').classList.remove('closed'); });
for (const id of ['guide']) $(id).addEventListener('click', closeHelp);
document.querySelector('#home .shade').addEventListener('click', closeHelp);
function closeHelp() { $('home').classList.remove('helping'); $('guide').classList.add('closed'); }

$('startbtn').addEventListener('click', async () => {
  S.screen = 'show';
  S.mood = 'calm';
  render();
  setBackground('calm');
  startCamera();
  await new Promise((r) => setTimeout(r, 900));             // the home screen fades away first
  await speak("Hi, I'm Musicamp! Tell me how you feel, and I'll find the perfect song for you.");
  listenNow();
});

$('homebtn').addEventListener('click', () => {
  clearTimeout(resumeTimer);
  stopListening();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  if (S.current && musicReady) musicPlayer.stopVideo();
  stopCamera();
  openSettings(false);
  Object.assign(S, { screen: 'home', current: null, paused: false, mood: 'calm', status: 'ready', say: 'Hi! Tell me how you feel.' });
  showYou('', false);
  render();
});

// a quiet starry sky on the home screen
for (let i = 0; i < 70; i++) {
  const star = document.createElement('i');
  star.style.left = (Math.random() * 1280) + 'px';
  star.style.top = (Math.random() * 720) + 'px';
  star.style.opacity = (0.25 + Math.random() * 0.6).toFixed(2);
  star.style.animationDelay = (-Math.random() * 4).toFixed(2) + 's';
  $('stars').appendChild(star);
}

applySettings();
render();
const api = document.createElement('script');
api.src = 'https://www.youtube.com/iframe_api';
document.head.appendChild(api);

// for testing in the browser console
window.musicamp = { handle, S, settings, findSong, pickSong };
