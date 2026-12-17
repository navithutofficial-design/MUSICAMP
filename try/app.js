// Musicamp Web - the music robot in your browser.
// Works like the full project (python/musicamp.py + TouchDesigner):
//   EARS  : your microphone -> Google speech-to-text in English AND Khmer (on the server: api/robot.py)
//   BRAIN : the same Python brain as the full project (on the server)
//   MUSIC : ANY song on YouTube; when it ends, a related song from YouTube's Mix (never runs out)
//   SHOW  : mood landscapes, the robot, and you cut out of the camera (MediaPipe AI, in the browser)

const $ = (id) => document.getElementById(id);
const stage = $('stage');

// ---------------------------------------------------------------- 1. fit the 1280 x 720 stage to the window
// The design is 16:9. On other screen shapes the background fills the whole window and the
// corner items move out to the real corners (--px / --py = the extra space on each side).
function fit() {
  const scale = Math.min(innerWidth / 1280, innerHeight / 720);
  stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
  const px = Math.max(0, (innerWidth / scale - 1280) / 2), py = Math.max(0, (innerHeight / scale - 720) / 2);
  const bgWidth = Math.max(1280 + 2 * px, (720 + 2 * py) * 16 / 9) * 1.2;   // a little bigger than the screen, like the show (hides YouTube's title)
  stage.style.setProperty('--px', px + 'px');
  stage.style.setProperty('--py', py + 'px');
  stage.style.setProperty('--bgw', bgWidth + 'px');
  stage.style.setProperty('--bgh', bgWidth * 9 / 16 + 'px');
  stage.style.setProperty('--bgs', scale);       // the video player is made as big as it really is on screen -> YouTube sends a sharper picture
}
addEventListener('resize', () => { fit(); sizeSparkles(); });
addEventListener('scroll', () => { if (scrollX || scrollY) scrollTo(0, 0); });   // the page never scrolls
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
const DEFAULTS = { volume: 'high', voice: 'on', next: 'next', background: 'mood', camera: 'on' };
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
  stage.classList.toggle('athome', S.screen === 'home');
  document.documentElement.classList.toggle('athome', S.screen === 'home');
  renderRobot();
}

function show(text, status) { S.say = text; if (status) S.status = status; render(); }
function showYou(text, live) {
  const input = $('youtext');
  if (document.activeElement !== input) input.value = text ? '“' + text + '”' : '';
  $('you').classList.toggle('live', !!live);
  $('you').classList.toggle('empty', !text);
}

// ---------------------------------------------------------------- 5. the BRAIN on the server (website/api/robot.py)
// The same Python code as the full project: English + Khmer listening, ANY song on YouTube,
// related songs from YouTube's Mix when a song ends, the song's mood from its lyrics.
let memory = null;              // which songs were played (the server sends it back after every answer)
let lyrics = '';                // the lyrics of the song playing now (to tell the singer from you)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let lastAsk = 0;
async function brain(action, data = {}) {
  lastAsk = Date.now();
  const response = await fetch('/api/robot', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ do: action, memory, ...data })
  });
  const result = await response.json().catch(() => ({ error: 'no answer' }));
  if (!response.ok || result.error) throw new Error(result.error || response.status);
  return result;
}

// Wake the brain up early (the first answer of a sleeping server is slow), and keep it awake while you use it.
function warmUp() { lastAsk = Date.now(); fetch('/api/robot', { cache: 'no-store' }).catch(() => {}); }
warmUp();
setInterval(() => { if (S.screen !== 'home' && Date.now() - lastAsk > 60000) warmUp(); }, 15000);

// ---------------------------------------------------------------- 6. EARS: record a sentence (like record_phrase in Python)
const RATE = 16000, BLOCK = 1600;                    // 0.1 s pieces of sound, 16 000 numbers a second
const SPEECH_START = 2.5, MAX_PHRASE_SECONDS = 12, KEEP_BEFORE = 5, RESUME_AFTER = 10;
const SILENCE_TO_STOP = 0.8;                          // you stopped talking: 0.8 s of quiet...
const SILENCE_AFTER_SHORT = 1.1;                      // ...but a little longer after only a word or two ("I feel... tired")
const KEEP_AFTER = 3;                                 // send only 0.3 s of the quiet after you stop (smaller, faster)
const MIN_VOICE = 3;                                  // less than 0.3 s of voice = a click or a cough: never sent
const BUTTON_CLICKED = 'BUTTON', TIMED_OUT = 'TIMED_OUT';
let micOn = false, recording = false, talkingNow = false, micQueue = [], roomNoise = null, audioCtx = null, micStream = null;
let waiter = null;
function wake() { if (waiter) { const w = waiter; waiter = null; w(); } }        // new sound or a click: go on at once
function pushBlock(block) { micQueue.push(block); wake(); }

// The computer's sound rate (44 100 or 48 000 a second) -> 16 000 a second, in 0.1 s pieces.
// The same code runs inside the audio thread (AudioWorklet) or, in old browsers, on the page.
function makeDownsampler(fromRate, rate, block, send) {
  const step = fromRate / rate;
  let position = 0, n = 0, out = new Int16Array(block);
  return function (input) {
    for (; position < input.length; position += step) {
      const from = Math.floor(position), to = Math.min(input.length, Math.floor(position + step));
      let sum = 0;
      for (let i = from; i < to; i++) sum += input[i];
      const v = (sum / Math.max(1, to - from)) * 32767;
      out[n++] = v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v);
      if (n === block) { send(out); out = new Int16Array(block); n = 0; }
    }
    position -= input.length;
  };
}
// An AudioWorklet listens on its own thread: it never misses sound, even while the page is busy drawing.
const EARS_WORKLET = `${makeDownsampler.toString()}
class MusicampEars extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions;
    this.down = makeDownsampler(sampleRate, o.rate, o.block, (b) => this.port.postMessage(b, [b.buffer]));
  }
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.down(ch); return true; }
}
registerProcessor('musicamp-ears', MusicampEars);`;

async function startMic() {
  if (micOn) return true;
  try {
    // made during the click, so phones let it run
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    // echo cancelling = it does not hear its own voice and the music; no noise suppression = your voice stays
    // natural and quiet words are not cut (like the full project's microphone)
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true, channelCount: 1 } });
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    const source = audioCtx.createMediaStreamSource(micStream);
    // two filters, like a studio microphone:
    //   low cut 85 Hz   -> no hum, fans, traffic rumble or desk knocks (they are not a voice, but they sound "loud")
    //   high cut 7.2 kHz -> no hiss that 16 000-a-second sound cannot hold (it would turn into noise)
    const lowCut = audioCtx.createBiquadFilter(); lowCut.type = 'highpass'; lowCut.frequency.value = 85; lowCut.Q.value = 0.7;
    const highCut = audioCtx.createBiquadFilter(); highCut.type = 'lowpass'; highCut.frequency.value = 7200; highCut.Q.value = 0.7;
    source.connect(lowCut); lowCut.connect(highCut);
    const onBlock = (block) => { feelSound(block); if (recording) pushBlock(block); };
    let ears;
    try {
      const url = URL.createObjectURL(new Blob([EARS_WORKLET], { type: 'text/javascript' }));
      await audioCtx.audioWorklet.addModule(url);
      ears = new AudioWorkletNode(audioCtx, 'musicamp-ears', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
                                                               processorOptions: { rate: RATE, block: BLOCK } });
      ears.port.onmessage = (event) => onBlock(event.data);
    } catch (error) {                                   // older browsers: the same work on the page
      console.warn('audio worklet', error);
      ears = audioCtx.createScriptProcessor(2048, 1, 1);
      const down = makeDownsampler(audioCtx.sampleRate, RATE, BLOCK, onBlock);
      ears.onaudioprocess = (event) => down(event.inputBuffer.getChannelData(0));
    }
    const silent = audioCtx.createGain(); silent.gain.value = 0;   // keeps it running without playing your voice back
    highCut.connect(ears); ears.connect(silent); silent.connect(audioCtx.destination);
    micOn = true;
  } catch (error) {
    console.warn('microphone', error);
    micOn = false;
  }
  return micOn;
}

function level(block) {                               // loudness (RMS)
  let sum = 0;
  for (let i = 0; i < block.length; i++) sum += block[i] * block[i];
  return Math.sqrt(sum / block.length);
}
const anyEvent = () => EV.button || EV.song || EV.typed || EV.home;

async function nextBlock(stopOnEvents = false) {      // (a click / song end never waits for the microphone)
  while (!micQueue.length) {
    if ((!micOn || stopOnEvents) && anyEvent()) return null;
    await new Promise((r) => { waiter = r; setTimeout(r, 500); });
  }
  return micQueue.shift();
}

async function recordPhrase(stopOnButton = false, maxWait = null) {
  const started = performance.now();
  micQueue = []; recording = true;
  const statusBefore = S.status;
  try {
    if (roomNoise === null) {                         // only the very first time: measure the room
      const room = [];
      for (let i = 0; i < 5; i++) { const b = await nextBlock(stopOnButton); if (!b) return BUTTON_CLICKED; room.push(level(b)); }
      room.sort((x, y) => x - y);
      roomNoise = Math.max(room[2], 30);
    }
    let noise = roomNoise, before = [], frames = [], talking = false, quiet = 0, recorded = 0, voiced = 0;
    while (true) {
      if (stopOnButton && !talking && anyEvent()) return BUTTON_CLICKED;
      const data = await nextBlock(stopOnButton && !talking);
      if (!data) return BUTTON_CLICKED;
      const lvl = level(data), startLevel = noise * SPEECH_START;
      S.voice = Math.min(lvl / (startLevel * 3), 1);
      renderRobot();
      if (!talking) {
        if (maxWait !== null && (performance.now() - started) / 1000 > maxWait) return TIMED_OUT;
        before = [...before, data].slice(-KEEP_BEFORE);     // keep your first word
        if (lvl > startLevel) {
          talking = talkingNow = true;
          frames = [...before];
          voiced = 1;
          liveMark();                                  // the live words start from here
          if (!(S.current && !S.paused)) { S.status = 'hearing'; render(); }
        } else {                                       // follow the room: fast when quieter, slowly when louder
          const speed = lvl < noise ? 0.3 : 0.05;
          noise = Math.max(noise * (1 - speed) + lvl * speed, 30);
          roomNoise = noise;
        }
        continue;
      }
      frames.push(data);
      recorded += 0.1;
      if (lvl > startLevel) voiced++;
      quiet = lvl < startLevel * 0.6 ? quiet + 0.1 : 0;
      const needQuiet = voiced < 10 ? SILENCE_AFTER_SHORT : SILENCE_TO_STOP;
      if (quiet >= needQuiet - 0.01 || recorded >= MAX_PHRASE_SECONDS) {
        if (voiced >= MIN_VOICE) break;
        // only a click, a knock or a cough: not worth a trip to the server - keep listening
        talking = talkingNow = false; frames = []; before = []; quiet = 0; recorded = 0; voiced = 0;
        if (S.status === 'hearing') { S.status = statusBefore; render(); }
        if ($('you').classList.contains('live')) showYou('', false);
      }
    }
    frames = frames.slice(0, frames.length - Math.max(0, Math.round(quiet * 10) - KEEP_AFTER));
    const all = new Int16Array(frames.length * BLOCK);
    frames.forEach((f, i) => all.set(f, i * BLOCK));
    return all;
  } finally {
    recording = talkingNow = false;
    S.voice = 0;
  }
}

// Make a quiet voice as loud as a normal one BEFORE it is packed small (8-bit keeps loud sound much better).
// It looks at the loudest 0.1 % (not the single loudest click), and never boosts more than 8 times.
function louder(samples) {
  const counts = new Uint32Array(513);
  for (let i = 0; i < samples.length; i++) counts[Math.abs(samples[i]) >> 6]++;
  let seen = 0, top = 0;
  const skip = samples.length * 0.001;
  for (let bin = 512; bin >= 0; bin--) { seen += counts[bin]; if (seen > skip) { top = (bin + 1) << 6; break; } }
  const gain = Math.min(8, 22000 / Math.max(top, 1));
  if (gain < 1.1) return samples;
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * gain)));
  return out;
}

function muLaw(samples) {                             // 16-bit sound -> 8-bit (telephone quality): half the size
  const out = new Uint8Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let s = samples[i], sign = 0;
    if (s < 0) { s = -s; sign = 0x80; }
    s = Math.min(s, 32635) + 132;
    let exponent = 7;
    for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
    out[i] = ~(sign | (exponent << 4) | ((s >> (exponent + 3)) & 0x0f)) & 0xff;
  }
  return out;
}

function toBase64(samples) {
  const bytes = samples instanceof Uint8Array ? samples : new Uint8Array(samples.buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

// ---- LIVE WORDS: in Chrome and Edge your words appear while you are still talking.
// They are also sent with the recording: if Google's English+Khmer listening hears nothing, the robot uses them.
const LiveWords = window.SpeechRecognition || window.webkitSpeechRecognition;
const live = { rec: null, finals: [], interim: '', mark: 0, failed: 0 };
function liveMark() { live.mark = live.finals.length; live.interim = ''; }
function liveText() { return (live.finals.slice(live.mark).join(' ') + ' ' + live.interim).replace(/\s+/g, ' ').trim(); }
function startLive() {
  if (!LiveWords || live.rec || live.failed > 3 || S.screen === 'home') return;
  let rec;
  try { rec = new LiveWords(); } catch (error) { live.failed = 99; return; }
  rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
  rec.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const r = event.results[i];
      if (r.isFinal) live.finals.push(r[0].transcript.trim()); else interim += r[0].transcript;
    }
    live.interim = interim.trim();
    live.failed = 0;
    const words = liveText();
    if (talkingNow && words && !(S.current && !S.paused)) showYou(words, true);   // never show song lyrics
  };
  rec.onerror = (event) => {
    if (['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(event.error)) live.failed = 99;
    else if (event.error !== 'no-speech' && event.error !== 'aborted') live.failed++;
  };
  rec.onend = () => { live.rec = null; if (S.screen !== 'home') setTimeout(startLive, 400); };   // it stops by itself now and then
  live.rec = rec;
  try { rec.start(); } catch (error) { live.rec = null; live.failed++; }
}
function stopLive() { const rec = live.rec; live.rec = null; if (rec) { rec.onend = null; try { rec.abort(); } catch (e) { /* ignore */ } } }

// ---------------------------------------------------------------- 7. VOICE (the robot speaks)
let mouthTimer = null;
function speak(text) {
  show(text, 'speaking');
  clearInterval(mouthTimer);
  mouthTimer = setInterval(() => { S.mouth = 0.2 + Math.random() * 0.8; renderRobot(); }, 90);
  return new Promise((done) => {
    let finished = false;
    const end = () => { if (finished) return; finished = true; clearInterval(mouthTimer); S.mouth = 0; done(); };
    const spoken = text.replace(/[ក-៿᧠-᧿]+/g, '').replace(/\(\s*\)/g, '').replace(/\s{2,}/g, ' ').trim()
      || 'Here is your song!';
    if (settings.voice === 'off' || !('speechSynthesis' in window)) {
      setTimeout(end, Math.min(Math.max(1500, text.length * 45), 5000));       // time to read it
      return;
    }
    const u = new SpeechSynthesisUtterance(spoken);
    u.lang = 'en-US'; u.rate = 1.1;                    // a little quicker, like the full show's voice
    u.onend = end; u.onerror = end;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    setTimeout(end, 2500 + spoken.length * 80);                                // never wait forever
  });
}

// ---------------------------------------------------------------- 8. MUSIC + BACKGROUND (YouTube)
let musicPlayer = null, bgPlayer = null, musicReady = false, bgMood = '', bgShowTimer = null;
let bgCurrent = '', bgChanging = false, bgSwapTimer = null;
const bgTries = {};              // a background video that does not play: the next one in the list (like the show)
const VOLUME = { low: 35, medium: 65, high: 100 };
window.onYouTubeIframeAPIReady = () => {
  musicPlayer = new YT.Player('musicplayer', {
    width: 426, height: 240,
    playerVars: { autoplay: 1, rel: 0, playsinline: 1, controls: 1, modestbranding: 1, origin: location.origin },
    events: {
      onReady: () => { musicReady = true; musicPlayer.setVolume(VOLUME[settings.volume]); },
      onStateChange: (e) => {
        if (e.data === YT.PlayerState.ENDED && S.current) { EV.song = { what: 'ended', video: S.current.id }; wake(); }
      },
      onError: () => {
        if (S.current) { EV.song = { what: 'gave up', video: S.current.id, at: musicPlayer.getCurrentTime ? musicPlayer.getCurrentTime() : 0 }; wake(); }
      }
    }
  });
  bgMood = 'calm';
  bgCurrent = bgVideoFor('calm');                           // the moving moon lake (same as the welcome page)
  bgPlayer = new YT.Player('bgplayer', {
    width: 1536, height: 864, videoId: bgCurrent,
    playerVars: { autoplay: 1, mute: 1, controls: 0, rel: 0, playsinline: 1, start: 30,   // 30 s in: skips intros
                  disablekb: 1, fs: 0, iv_load_policy: 3, modestbranding: 1, origin: location.origin },
    events: {
      onReady: (e) => { e.target.mute(); setTimeout(() => { if (e.target.getPlayerState() !== YT.PlayerState.PLAYING) e.target.playVideo(); }, 1500); },
      onStateChange: (e) => {
        // in focus only while it really plays (1.3 s later: YouTube's play sign has faded by then)
        clearTimeout(bgShowTimer);
        if (e.data === YT.PlayerState.PLAYING) { if (!bgChanging) bgShowTimer = setTimeout(() => bgFocus(true), 1300); }
        else bgFocus(false);
        if (e.data === YT.PlayerState.ENDED) { e.target.seekTo(30); e.target.playVideo(); }
        if (e.data === YT.PlayerState.PAUSED) setTimeout(() => e.target.playVideo(), 500);
      },
      onError: () => {
        if (bgChanging) return;                             // the old video's error: the new one is coming
        bgTries[bgMood] = (bgTries[bgMood] || 0) + 1;
        if (bgTries[bgMood] < 12) loadBackground();
      }
    }
  });
};
const randomOf = (list) => list[Math.floor(Math.random() * list.length)];

function bgVideoFor(mood) {                                // the same video as the show: the first one that plays
  const list = window.BACKGROUNDS[mood] || window.BACKGROUNDS.calm;
  return list[(bgTries[mood] || 0) % list.length];
}
function bgFocus(sharp) {
  const bg = $('bg');
  if (!sharp) { if (!bg.classList.contains('blurred')) bg.className = 'blurout'; return; }
  if (bg.className === 'blurin') return;
  bg.className = 'blurred'; void bg.offsetWidth; bg.className = 'blurin';
}
function loadBackground() {
  clearTimeout(bgSwapTimer); clearTimeout(bgShowTimer);
  bgChanging = true;
  bgFocus(false);                                          // 1. blur + dim   2. new footage   3. back into focus
  bgSwapTimer = setTimeout(() => {
    bgChanging = false;
    bgCurrent = bgVideoFor(bgMood);
    bgPlayer.loadVideoById({ videoId: bgCurrent, startSeconds: 30 }); bgPlayer.mute();
  }, 700);
}

function setBackground(mood) {
  const want = settings.background === 'calm' ? 'calm' : (window.BACKGROUNDS[mood] ? mood : 'calm');
  const [c1, c2] = ROBOT_MOODS[want];                      // the neon tint + glow follow the mood
  $('bg').style.setProperty('--bg1', c1);
  $('bg').style.setProperty('--bg2', c2);
  if (!bgPlayer || !bgPlayer.loadVideoById || want === bgMood) return;
  bgMood = want;
  loadBackground();
}

// ---- neon sparkles over the footage (mood colours; they jump with the sound the microphone hears)
const music = { level: 0, pop: 0, average: 0, lastBeat: 0 };
function feelSound(block) {
  const loud = Math.min(1, level(block) / 6000), now = performance.now();
  music.level += (loud - music.level) * 0.5;
  if (loud > 0.04 && loud > music.average * 1.4 && now - music.lastBeat > 250) { music.pop = 1; music.lastBeat = now; }
  music.average += (loud - music.average) * 0.1;
}
const sparkleCanvas = $('sparkles'), sparkleCtx = sparkleCanvas.getContext('2d');
let sparkles = [], sparkleLast = performance.now();
const rand = (a, b) => a + Math.random() * (b - a);
function sizeSparkles() {
  const w = Math.round($('bg').clientWidth), h = Math.round($('bg').clientHeight);
  if (!w || !h || (sparkleCanvas.width === w && sparkleCanvas.height === h)) return;
  sparkleCanvas.width = w; sparkleCanvas.height = h;
  const count = Math.round(45 * w * h / (1280 * 720));     // 45 on a 1280 x 720 picture, like the show
  sparkles = Array.from({ length: count }, () => ({ x: rand(0, w), y: rand(0, h), r: rand(1.5, 4.5), v: rand(8, 24),
                                                    ph: rand(0, Math.PI * 2), c: Math.random() }));
}
function sparkleFrame(now) {
  requestAnimationFrame(sparkleFrame);
  const dt = Math.min((now - sparkleLast) / 1000, 0.05); sparkleLast = now;
  music.pop *= 0.9;
  if (S.screen === 'home') return;
  const w = sparkleCanvas.width, h = sparkleCanvas.height, colors = ROBOT_MOODS[bgMood] || ROBOT_MOODS.calm;
  sparkleCtx.clearRect(0, 0, w, h);
  for (const s of sparkles) {
    s.y -= s.v * dt * (1 + music.level * 1.5); s.x += Math.sin(now / 1500 + s.ph) * 0.25;
    if (s.y < -10) { s.y = h + 10; s.x = rand(0, w); }
    const r = s.r * (2.6 + music.pop), light = sparkleCtx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
    light.addColorStop(0, s.c < 0.5 ? colors[0] : colors[1]); light.addColorStop(1, 'rgba(0,0,0,0)');
    sparkleCtx.globalAlpha = Math.max(0, Math.min(1, 0.35 + 0.35 * Math.sin(now / 600 + s.ph) + music.pop * 0.4));
    sparkleCtx.fillStyle = light;
    sparkleCtx.beginPath(); sparkleCtx.arc(s.x, s.y, r, 0, Math.PI * 2); sparkleCtx.fill();
  }
  sparkleCtx.globalAlpha = 1;
}
sizeSparkles();
requestAnimationFrame(sparkleFrame);

function setMood(mood) {
  if (!MOOD_COLORS[mood]) return;
  S.mood = mood;
  if (memory) memory.last_mood = mood;
  setBackground(mood);
  render();
}

function startSong(found, start = 0) {
  S.current = { id: found.video_id, title: found.video_title, song: found.song, artist: found.artist,
                request_type: found.request_type, asked: found.asked };
  S.paused = false;
  lyrics = '';
  if (musicReady) {
    musicPlayer.setVolume(VOLUME[settings.volume]);
    musicPlayer.loadVideoById({ videoId: found.video_id, startSeconds: start });
  }
  render();
  const id = found.video_id;
  if (found.request_type === 'request') show('Reading about this song to feel its mood...', 'playing');
  brain('analyze', { video_id: id, video_title: found.video_title, song: found.song, artist: found.artist,
                     asked: found.asked, request_type: found.request_type })
    .then((a) => {
      if (!S.current || S.current.id !== id) return;
      lyrics = a.lyrics || '';
      if (a.mood) { setMood(a.mood); show(`This song feels ${a.mood} - ${a.why}`, 'playing'); }
    })
    .catch(() => {});
}
function stopMusic() { if (!S.current) return; S.paused = true; if (musicReady) musicPlayer.pauseVideo(); render(); }
function resumeMusic() { if (!S.current) return; S.paused = false; if (musicReady) musicPlayer.playVideo(); render(); }

// backup when the brain can't be reached: the checked song list (songs.js)
function offlineAnswer(said) {
  const lower = said.toLowerCase();
  const words = { happy: ['happy', 'good', 'great'], sad: ['sad', 'cry', 'upset'], stressed: ['stress', 'worried', 'exam'],
                  excited: ['excited', 'party', 'dance'], tired: ['tired', 'sleepy'], angry: ['angry', 'mad'],
                  calm: ['calm', 'relax', 'chill'], romantic: ['love', 'crush'], lonely: ['lonely', 'alone', 'miss'], bored: ['bored'] };
  const mood = Object.keys(words).find((m) => words[m].some((w) => lower.includes(w))) || S.mood;
  const song = randomOf(window.SONGS[mood] || window.SONGS.calm);
  return { found: true, mood, video_id: song.id, video_title: song.song, song: song.song, artist: song.artist,
           request_type: 'mood', asked: song.song,
           reply: `I can't reach YouTube search right now, so here is ${song.song} by ${song.artist}.` };
}

async function answerFeeling(said, khmer = '', ready = null) {
  show('Hmm, let me think...', 'thinking');
  let found = ready;                                    // usually the server already answered with the hearing
  if (!found) {
    try { found = await brain('answer', { said, khmer }); memory = found.memory; }
    catch (error) { console.warn('brain', error); found = offlineAnswer(said); }
  }
  console.info('robot brain:', found.brain || 'song list');   // 'Claude AI' = the same brain as the show
  if (found.found && musicReady) musicPlayer.cueVideoById({ videoId: found.video_id });   // loads while the robot talks
  setMood(found.mood);
  await speak(found.reply);
  if (!found.found) return false;
  startSong(found);
  return true;
}

async function handleSongEvent(info) {
  if (!S.current || info.video !== S.current.id) return true;       // an old video's message: ignore
  if (info.what === 'ended' && settings.next === 'stop') {          // Settings: When a song ends = Wait for me
    S.current = null; render();
    return false;
  }
  show(info.what === 'ended' ? 'Finding a song like that one...' : 'That video stopped - finding another one...', 'thinking');
  let r;
  try {
    r = await brain('ended', { what: info.what, at: info.at || 0, video_id: S.current.id,
                               song: S.current.song, artist: S.current.artist });
    memory = r.memory;
  } catch (error) {
    console.warn('brain', error);
    r = { kind: 'play', ...offlineAnswer(S.mood) };
  }
  if (r.kind === 'other') {                                        // the same song from another upload
    S.current.id = r.video_id;
    if (musicReady) musicPlayer.loadVideoById({ videoId: r.video_id, startSeconds: r.start || 0 });
    show('The video stopped - continuing the song from another upload.', 'playing');
    return true;
  }
  setMood(r.mood);
  await speak(r.reply);
  if (!r.found) { S.current = null; render(); return false; }
  startSong(r);
  return true;
}

// ---------------------------------------------------------------- 9. ALWAYS LISTENING (like hands_free in Python)
const EV = { button: null, song: null, typed: null, home: false };
let loopId = 0;

async function handsFree() {
  const me = ++loopId;
  const alive = () => me === loopId && S.screen !== 'home';
  let musicPlaying = false, resumeIfQuiet = false;
  let waitingText = micOn ? "I'm listening... How do you feel today?" : 'Type how you feel at the bottom and press Enter.';
  while (alive()) { try {                              // (one error never stops the robot listening)
    if (EV.song) {                                        // the song ended / the video failed
      const info = EV.song; EV.song = null;
      if (!S.paused) { musicPlaying = await handleSongEvent(info); resumeIfQuiet = false; continue; }
    }
    if (EV.button) {                                      // Stop song & talk / Resume song
      const action = EV.button; EV.button = null;
      if (action === 'stop') { musicPlaying = false; resumeIfQuiet = false; waitingText = "Music paused. I'm listening..."; }
      if (action === 'resume') { musicPlaying = true; resumeIfQuiet = false; }
    }
    if (EV.typed) {                                       // typed at the bottom: the same checks as speech
      const text = EV.typed; EV.typed = null;
      if (musicPlaying) { stopMusic(); musicPlaying = false; }
      resumeIfQuiet = false;
      showYou(text, false);
      show('Hmm, let me think...', 'thinking');
      let typed;
      try { typed = await brain('typed', { text }); memory = typed.memory; } catch (error) { typed = { kind: 'answer', said: text }; }
      if (typed.kind === 'stop') { if (S.current) await speak('Okay, I paused the music.'); continue; }
      if (typed.kind === 'wake') { await speak('Yes? How are you feeling?'); continue; }
      musicPlaying = await answerFeeling(typed.said || text, '', typed.answer);
      continue;
    }
    if (musicPlaying) show('Enjoy the song! Say "Hey robot" or "next song", or click Stop to talk.', 'playing');
    else show(waitingText, 'listening');
    const raw = await recordPhrase(true, resumeIfQuiet ? RESUME_AFTER : null);
    if (!alive()) return;
    if (raw === BUTTON_CLICKED) continue;
    if (raw === TIMED_OUT) { resumeMusic(); musicPlaying = true; resumeIfQuiet = false; continue; }
    if (!musicPlaying) show('Hmm, let me think...', 'thinking');
    let heard;
    try {
      const words = musicPlaying ? '' : liveText();     // what Chrome/Edge heard live (a backup, never during music)
      heard = await brain('hear', { audio_ulaw: toBase64(muLaw(louder(raw))), seconds: raw.length / RATE, hint: words,
                                    music_playing: musicPlaying, resume_if_quiet: resumeIfQuiet,
                                    lyrics, video_id: S.current ? S.current.id : '' });
      memory = heard.memory;
    } catch (error) {
      console.warn('brain', error);
      waitingText = "I can't reach my brain on the internet. Type how you feel at the bottom.";
      await sleep(1500);
      continue;
    }
    if (!alive()) return;
    const wasPlaying = musicPlaying;
    if (resumeIfQuiet) {
      resumeIfQuiet = false;
      if (heard.kind === 'resume') { resumeMusic(); musicPlaying = true; continue; }
    }
    if (heard.kind === 'nothing') {
      if (heard.unclear) waitingText = "Sorry, I didn't catch that. Please say it again.";
      continue;
    }
    waitingText = "I'm listening... How do you feel today?";
    if (heard.kind === 'ignored') continue;                // song lyrics / talking to someone else
    if (heard.kind === 'chatter') {
      showYou(heard.said, false);
      waitingText = 'Tell me how you feel, or say "play" and a song name.';
      continue;
    }
    if (musicPlaying) { stopMusic(); musicPlaying = false; }
    showYou(heard.heard || heard.said, false);
    if (heard.kind === 'stop') { await speak('Okay, I paused the music.'); continue; }
    if (heard.kind === 'wake') {
      await speak('Yes? How are you feeling?');
      resumeIfQuiet = wasPlaying;                         // nothing useful next -> the song continues
      continue;
    }
    musicPlaying = await answerFeeling(heard.said, heard.khmer || '', heard.answer);
  } catch (error) { console.warn('robot', error); await sleep(1000); } }
}

// ---------------------------------------------------------------- 10. YOU, cut out of the camera (MediaPipe, runs in the browser)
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

// ---------------------------------------------------------------- 11. buttons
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
}));
const openSettings = (open) => {
  $('settings').classList.toggle('closed', !open);
  $('setshade').classList.toggle('closed', !open);
  $('setbtn').classList.toggle('on', open);
};
$('setbtn').addEventListener('click', () => openSettings($('settings').classList.contains('closed')));
$('setdone').addEventListener('click', () => openSettings(false));
$('setshade').addEventListener('click', () => openSettings(false));

$('stopbtn').addEventListener('click', () => {
  if (!S.current) return;
  if (S.paused) { resumeMusic(); EV.button = 'resume'; }
  else { stopMusic(); EV.button = 'stop'; }
  wake();
});

$('you').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('youtext').value.replace(/[“”]/g, '').trim();
  $('youtext').blur();
  if (text && S.screen !== 'home') { EV.typed = text; wake(); }
});
$('youtext').addEventListener('focus', () => $('youtext').select());

$('helpbtn').addEventListener('click', () => { $('home').classList.add('helping'); $('guide').classList.remove('closed'); });
$('guide').addEventListener('click', closeHelp);
document.querySelector('#home .shade').addEventListener('click', closeHelp);
function closeHelp() { $('home').classList.remove('helping'); $('guide').classList.add('closed'); }

function fullScreen() {
  const page = document.documentElement;
  const go = page.requestFullscreen || page.webkitRequestFullscreen;
  if (go && !(document.fullscreenElement || document.webkitFullscreenElement)) {
    try { const p = go.call(page, { navigationUI: 'hide' }); if (p && p.catch) p.catch(() => {}); } catch (e) {}
  }
}

$('startbtn').addEventListener('click', async () => {
  fullScreen();                                             // the whole screen (Esc to leave)
  S.screen = 'show';
  Object.assign(EV, { button: null, song: null, typed: null, home: false });
  setMood('calm');
  startCamera();
  const mic = startMic().then((ok) => { if (ok) startLive(); return ok; });   // asks for the microphone (needs this click)
  warmUp();
  await sleep(900);                                         // the home screen fades away first
  await mic;
  if (audioCtx && audioCtx.state === 'suspended') await audioCtx.resume();
  await speak("Hi, I'm Musicamp! Tell me how you feel, and I'll find the perfect song for you.");
  handsFree();
});

$('homebtn').addEventListener('click', () => {
  loopId++;                                                 // the listening loop stops
  EV.home = true;
  wake();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  stopLive();
  if (S.current && musicReady) musicPlayer.stopVideo();
  stopCamera();
  openSettings(false);
  Object.assign(S, { screen: 'home', current: null, paused: false, mood: 'calm', status: 'ready', say: 'Hi! Tell me how you feel.' });
  setBackground('calm');                                    // back to the moon lake
  showYou('', false);
  render();
});

applySettings();
render();
const api = document.createElement('script');
api.src = 'https://www.youtube.com/iframe_api';
document.head.appendChild(api);

// for testing in the browser console
window.musicamp = { S, EV, settings, wake, brain, answerFeeling, get memory() { return memory; },
  feedMic(samples) {                                  // test: pretend these 16 kHz samples came from the microphone
    micOn = true;
    for (let i = 0; i + BLOCK <= samples.length; i += BLOCK) pushBlock(Int16Array.from(samples.subarray(i, i + BLOCK)));
  } };
