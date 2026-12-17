"""Musicamp Web - the robot's BRAIN, running on the server (a Vercel Python function).

The same code as the full project (python/musicamp.py), so the website works like the TouchDesigner show:
  hear     : your voice -> Google speech-to-text in ENGLISH and KHMER at the same time
  answer   : a feeling / a song name / "next song" -> Claude AI picks the song -> ANY song on YouTube
             (Claude needs ANTHROPIC_API_KEY in Vercel's Environment Variables; without it: the backup brain)
  ended    : the song ended -> a RELATED song from YouTube's Mix (never runs out); a broken video -> another upload
  analyze  : the song's lyrics (lrclib.net) -> the song's real mood

The browser keeps the memory (which songs were played) and sends it with every request.
"""
import base64
import json
import os
import random
import re
import shutil
import stat
import sys
import threading
import time
import urllib.parse
import urllib.request
from array import array
from http.server import BaseHTTPRequestHandler

import speech_recognition as speech
import yt_dlp

try:
    import anthropic
except ImportError:                                      # not installed: the backup brain still works
    anthropic = None

MOODS = ["happy", "sad", "stressed", "excited", "tired", "angry", "calm", "romantic", "lonely", "bored"]
SAMPLE_RATE = 16000
SILENCE_TO_STOP = 1.4
KEEP_BEFORE_SECONDS = 0.5
WAKE_WORDS = ["robot", "robert", "row bot", "roe bot", "musicamp", "music camp", "music champ", "music cam"]
SPEECH_LANGUAGE, SECOND_LANGUAGE = "en-US", "km-KH"
LOCK = threading.Lock()


# ---------------------------------------------------------------------------
# memory (sent by the browser with every request)
# ---------------------------------------------------------------------------
played, played_videos, played_song_keys, played_titles, other_upload_tried = [], set(), set(), [], set()
last_mood, want_khmer = "calm", False
current_lyrics = {"video": "", "lines": []}
history = []          # the conversation so far (the robot remembers earlier moods)


def clean_history(items):
    """The browser sends the conversation back: accept only short you / robot / you / robot ... texts."""
    if not isinstance(items, list) or len(items) % 2:
        return []
    items = items[-8:]
    for i, item in enumerate(items):
        role = "assistant" if i % 2 else "user"
        if not isinstance(item, dict) or item.get("role") != role or not isinstance(item.get("content"), str):
            return []
    return [{"role": item["role"], "content": item["content"][:1500]} for item in items]


def load_memory(memory):
    global played, played_videos, played_song_keys, played_titles, other_upload_tried, last_mood, want_khmer, history
    memory = memory or {}
    history = clean_history(memory.get("history"))
    played = list(memory.get("played") or [])[-300:]
    played_videos = set(memory.get("played_videos") or [])
    played_song_keys = set(memory.get("played_song_keys") or [])
    played_titles = list(memory.get("played_titles") or [])[-300:]
    other_upload_tried = set(memory.get("other_upload_tried") or [])
    last_mood = memory.get("last_mood") if memory.get("last_mood") in MOODS else "calm"
    want_khmer = bool(memory.get("want_khmer"))


def save_memory():
    return {"played": played[-300:], "played_videos": sorted(played_videos)[-500:],
            "played_song_keys": sorted(played_song_keys)[-500:], "played_titles": played_titles[-300:],
            "other_upload_tried": sorted(other_upload_tried), "last_mood": last_mood, "want_khmer": want_khmer,
            "history": history[-8:]}


# ---------------------------------------------------------------------------
# 1. LISTEN  (English + Khmer at the same time)
# ---------------------------------------------------------------------------
recognizer = speech.Recognizer()


def _ensure_flac():
    """Google needs FLAC sound. The speech library brings its own converter; on a read-only
    server it may not be marked as a program yet, so copy it to /tmp and use that copy."""
    if sys.platform != "linux" or shutil.which("flac"):
        return
    source = os.path.join(os.path.dirname(speech.__file__), "flac-linux-x86_64")
    if not os.path.exists(source) or os.access(source, os.X_OK):
        return
    folder = "/tmp/musicamp-bin"
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(folder, "flac")
    if not os.path.exists(target):
        shutil.copyfile(source, target)
        os.chmod(target, os.stat(target).st_mode | stat.S_IEXEC | stat.S_IXGRP | stat.S_IXOTH)
    os.environ["PATH"] = folder + os.pathsep + os.environ.get("PATH", "")


def _mu_law_table():
    table = []
    for byte in range(256):
        u = ~byte & 0xFF
        sign, exponent, mantissa = u & 0x80, (u >> 4) & 0x07, u & 0x0F
        sample = (((mantissa << 3) + 132) << exponent) - 132
        table.append(-sample if sign else sample)
    return table


MU_LAW = _mu_law_table()


def from_mu_law(data):
    """The browser sends 8-bit (telephone) sound to be quick -> back to 16-bit for Google."""
    return array("h", (MU_LAW[b] for b in data)).tobytes()


def _louder(raw):
    """Make a quiet recording louder (same as turning up the mic) - helps recognition."""
    samples = array("h")
    samples.frombytes(raw[: len(raw) // 2 * 2])
    peak = max((abs(s) for s in samples), default=0)
    if 0 < peak < 20000:
        gain = min(20000.0 / peak, 8.0)
        samples = array("h", (max(-32768, min(32767, int(s * gain))) for s in samples))
    return samples.tobytes()


def _best_guess(alternatives):
    """Google gives several guesses. Prefer one that is a command the robot knows."""
    texts = [a.get("transcript", "").strip() for a in alternatives if a.get("transcript")]
    if not texts:
        return ""
    for text in texts:
        if after_wake_word(text) is not None:
            return text
    for text in texts:
        if looks_like_request(text):
            return text
    return texts[0]


KHMER_LETTERS = re.compile(r"[ក-៿᧠-᧿]")
KHMER_ASK_WORDS = ["ចាក់", "បទ", "ចម្រៀង", "ចង់ស្តាប់", "ចង់ស្ដាប់", "ស្តាប់", "ស្ដាប់", "ខ្មែរ"]
KHMER_NEXT_WORDS = ["បទផ្សេង", "បទបន្ទាប់", "ប្តូរបទ", "ប្ដូរបទ", "បទថ្មី"]
KHMER_MOOD_WORDS = {
    "happy": ["សប្បាយ", "រីករាយ"], "sad": ["កើតទុក្ខ", "ក្រៀមក្រំ", "សោកសៅ", "យំ", "ខូចចិត្ត"],
    "stressed": ["ស្ត្រេស", "តានតឹង", "ព្រួយ", "បារម្ភ"], "excited": ["រំភើប", "រាំ"],
    "tired": ["ហត់", "នឿយ", "ងងុយ"], "angry": ["ខឹង"], "calm": ["ស្ងប់", "សម្រាក"],
    "romantic": ["ស្នេហា", "ស្រលាញ់", "ស្រឡាញ់"], "lonely": ["ឯកា", "នឹក"], "bored": ["អផ្សុក"],
}
STRONG_KHMER_PHRASES = ["ចាក់បទ", "ចាក់ចម្រៀង", "ចង់ស្តាប់", "ចង់ស្ដាប់", "បទចម្រៀង", "សប្បាយចិត្ត",
                        "កើតទុក្ខ", "ខូចចិត្ត", "នឿយហត់", "ក្រៀមក្រំ", "បទផ្សេង", "បទបន្ទាប់", "ប្តូរបទ",
                        "ប្ដូរបទ", "បទថ្មី", "ស្រលាញ់", "ស្រឡាញ់", "ឯកា", "អផ្សុក", "ងងុយគេង", "បទខ្មែរ"]


def _sounds_like_khmer_request(khmer):
    words = KHMER_ASK_WORDS + KHMER_NEXT_WORDS + [w for ws in KHMER_MOOD_WORDS.values() for w in ws]
    return any(word in khmer for word in words)


def _recognize(audio, language):
    try:
        result = recognizer.recognize_google(audio, language=language, show_all=True)
    except speech.UnknownValueError:
        return [], 0.0
    except speech.RequestError as error:
        print(f"  (speech-to-text failed: {error})")
        return [], 0.0
    if not isinstance(result, dict):
        return [], 0.0
    guesses = result.get("alternative", [])
    return guesses, float(guesses[0].get("confidence", 0.5)) if guesses else 0.0


def transcribe(raw, strict=False):
    """Speech -> text, in English AND Khmer at the same time. Returns (what you said, Khmer heard)."""
    _ensure_flac()
    audio = speech.AudioData(_louder(raw), SAMPLE_RATE, 2)
    results = {}
    helpers = [threading.Thread(target=lambda lang=lang: results.__setitem__(lang, _recognize(audio, lang)))
               for lang in (SPEECH_LANGUAGE, SECOND_LANGUAGE)]
    for helper in helpers:
        helper.start()
    for helper in helpers:
        helper.join()
    english, english_sure = results.get(SPEECH_LANGUAGE, ([], 0.0))
    khmer_guesses, khmer_sure = results.get(SECOND_LANGUAGE, ([], 0.0))
    said = _best_guess(english)
    khmer = next((g.get("transcript", "").strip() for g in khmer_guesses
                  if KHMER_LETTERS.search(g.get("transcript", ""))), "")
    strong_khmer = khmer and any(phrase in khmer for phrase in STRONG_KHMER_PHRASES)
    if strict:
        best = english[0].get("transcript", "").strip() if english else ""
        said = best if english_sure >= 0.6 else ""
        if strong_khmer and english_sure < 0.75:
            said = khmer
        return said, khmer
    if khmer and not said:
        said = khmer
    elif khmer and english_sure >= 0.5:
        if strong_khmer and english_sure < 0.75:
            said = khmer
    elif khmer and (strong_khmer or khmer_sure > english_sure + 0.1):
        said = khmer
    return said, khmer


def after_wake_word(text):
    lower = text.lower()
    for word in WAKE_WORDS:
        position = lower.find(word)
        if position >= 0:
            return text[position + len(word):].strip(" ,.!?")
    return None


# ---------------------------------------------------------------------------
# 2. THINK  (Claude AI - the same brain as the TouchDesigner show - with an offline backup brain)
# ---------------------------------------------------------------------------
CLAUDE_MODEL = "claude-opus-5-5"      # the same model as python/config.py
CLAUDE_SECONDS = 12                   # slower than this: the backup brain answers
CLAUDE_LIMIT, CLAUDE_WINDOW = 60, 600  # one visitor address: at most 60 Claude answers in 10 minutes (protects your bill)

SYSTEM_PROMPT = f"""You are Musicamp, a friendly music recommendation robot shown
on a big screen at a school technology presentation. A student talks to you; the text comes from
speech recognition, so names may be misspelled (e.g. "sign of time by harry style" means
"Sign of the Times" by Harry Styles).

Decide which kind of request it is (request_type):
- "request": they name a song and/or artist they want to hear. Play exactly that song
  (an artist alone: pick one of that artist's well-known songs).
- "next": they want another / a different / the next song. Keep the current mood, pick a new song.
- "mood": they tell you how they feel. Recommend ONE real, well-known song that fits the mood.

Variety matters: never recommend a song from the "already played" list, and vary artists,
genres and decades across the conversation instead of always choosing the most famous pick.
Keep songs clean and school-appropriate.

KHMER (CAMBODIAN) MUSIC - the student is in Cambodia and may want Khmer songs:
- They may name a Khmer song or artist in English letters (e.g. "Morning Espresso by KODOT")
  or in Khmer (e.g. "កំសាក"). An English speech recognizer often garbles Khmer words, so you
  also get what a Khmer speech recognizer heard. If the English text looks like a garbled Khmer
  name, trust the Khmer version. "Khmer" itself is often misheard as "camera", "come here",
  "Kamer" or "cancer song" - read it as Khmer.
- If they ask for Khmer / Cambodian music in general (with or without a mood), recommend a
  real Khmer song (artists such as VannDa, Sinn Sisamouth, Ros Sereysothea).
- THE LANGUAGE THEY SPEAK DECIDES: a feeling said in English ("I feel happy") gets an English
  song; a feeling said in Khmer gets a Khmer song. Only "next song" keeps the language of the
  song before. In English they get Khmer songs only when they ask for Khmer / Cambodian music.
- Never invent a Khmer song. If you are not sure of the exact title, set song_title to what they
  asked for and make search_query "<title or artist> Khmer song" - YouTube will find it.
- For Khmer songs, search_query may contain Khmer letters; always add the word "Khmer".
- song_title / song_artist: as usually written (Khmer letters are fine there).

Your reply is spoken out loud by an ENGLISH computer voice: warm, natural, at most 2 short
sentences, no emojis, no lists, English only. Write Khmer names in English letters
(e.g. "Komsak"), never in Khmer letters. Mention the song and artist in the reply.
For search_query give what to type into YouTube to find the official song,
e.g. "Harry Styles Sign of the Times official audio".
mood must be one of: {", ".join(MOODS)} (for a song request, the mood the song fits)."""

REPLY_SCHEMA = {
    "type": "object",
    "properties": {
        "request_type": {"type": "string", "enum": ["mood", "request", "next"]},
        "mood": {"type": "string", "enum": MOODS},
        "reply": {"type": "string"},
        "song_title": {"type": "string"},
        "song_artist": {"type": "string"},
        "search_query": {"type": "string"},
    },
    "required": ["request_type", "mood", "reply", "song_title", "song_artist", "search_query"],
    "additionalProperties": False,
}

_claude = None
_claude_state = {"off": False, "problem": ""}
_claude_calls = {}
visitor = ""                          # the address of who is asking (only for the limit above)
last_brain = "backup"                 # which brain gave the last answer


def claude_client():
    global _claude
    key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    if anthropic is None or not key or _claude_state["off"]:
        return None
    if _claude is None:
        _claude = anthropic.Anthropic(api_key=key, timeout=CLAUDE_SECONDS, max_retries=0)
    return _claude


def claude_allowed():
    now = time.time()
    for address in [a for a, times in _claude_calls.items() if now - times[-1] > CLAUDE_WINDOW]:
        del _claude_calls[address]
    times = [t for t in _claude_calls.get(visitor, []) if now - t < CLAUDE_WINDOW]
    if len(times) >= CLAUDE_LIMIT:
        return False
    _claude_calls[visitor] = times + [now]
    return True


def think_with_claude(user_text, khmer=""):
    """Returns Claude's answer, or None (then the backup brain answers)."""
    client = claude_client()
    if client is None or not claude_allowed():
        return None
    user_text, khmer = user_text[:300], (khmer or "")[:300]
    already = "; ".join(str(p)[:120] for p in played[-30:]) or "nothing yet"
    heard_khmer = f"\n(The Khmer speech recognizer heard: {khmer})" if khmer and khmer != user_text else ""
    question = {"role": "user", "content": f"{user_text}{heard_khmer}\n\n(Already played this session: {already})"}
    try:
        response = client.beta.messages.create(
            model=CLAUDE_MODEL,
            max_tokens=4000,
            system=SYSTEM_PROMPT,
            messages=history[-8:] + [question],
            output_config={"effort": "low", "format": {"type": "json_schema", "schema": REPLY_SCHEMA}},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        )
    except (anthropic.AuthenticationError, anthropic.PermissionDeniedError):
        _claude_state.update(off=True, problem="the API key is not valid")      # don't wait for the same error every time
    except anthropic.RateLimitError:
        _claude_state["problem"] = "too many requests"
    except anthropic.APIConnectionError:
        _claude_state["problem"] = "no answer in time"
    except anthropic.APIStatusError as error:
        _claude_state["problem"] = f"error {error.status_code}"
    else:
        _claude_state["problem"] = ""
        if response.stop_reason == "refusal":
            return None
        text = next((block.text for block in response.content if block.type == "text"), "")
        try:
            answer = json.loads(text)
        except json.JSONDecodeError:
            return None
        history.append({"role": "user", "content": f"{user_text}{heard_khmer}"})
        history.append({"role": "assistant", "content": text})
        return answer
    print("  (Claude:", _claude_state["problem"], "- using the backup brain)")
    return None


OFFLINE_SONGS = {
    "happy": [("Happy", "Pharrell Williams"), ("Walking on Sunshine", "Katrina and the Waves"),
              ("Good as Hell", "Lizzo"), ("Levitating", "Dua Lipa"), ("Best Day of My Life", "American Authors"),
              ("Dancing Queen", "ABBA"), ("Golden", "Harry Styles"), ("Sunroof", "Nicky Youre")],
    "sad": [("Fix You", "Coldplay"), ("Lean on Me", "Bill Withers"), ("Someone Like You", "Adele"),
            ("Let It Be", "The Beatles"), ("Heather", "Conan Gray"), ("Glimpse of Us", "Joji"),
            ("Drivers License", "Olivia Rodrigo"), ("Everybody Hurts", "R.E.M.")],
    "stressed": [("Weightless", "Marconi Union"), ("Three Little Birds", "Bob Marley"),
                 ("Breathe Me", "Sia"), ("Put Your Records On", "Corinne Bailey Rae"),
                 ("Riptide", "Vance Joy"), ("Bloom", "The Paper Kites"),
                 ("Ocean Eyes", "Billie Eilish"), ("Let Her Go", "Passenger")],
    "excited": [("Believer", "Imagine Dragons"), ("Can't Stop the Feeling", "Justin Timberlake"),
                ("Shut Up and Dance", "Walk the Moon"), ("Blinding Lights", "The Weeknd"),
                ("On Top of the World", "Imagine Dragons"), ("Firework", "Katy Perry"),
                ("Mr. Brightside", "The Killers"), ("As It Was", "Harry Styles")],
    "tired": [("Here Comes the Sun", "The Beatles"), ("Banana Pancakes", "Jack Johnson"),
              ("Electric Feel", "MGMT"), ("Lovely Day", "Bill Withers"), ("Budapest", "George Ezra"),
              ("Good Days", "SZA"), ("Coffee", "beabadoobee"), ("Island in the Sun", "Weezer")],
    "angry": [("Shake It Off", "Taylor Swift"), ("Stronger", "Kelly Clarkson"),
              ("Thunder", "Imagine Dragons"), ("Fighter", "Christina Aguilera"),
              ("Unstoppable", "Sia"), ("Roar", "Katy Perry"), ("Numb", "Linkin Park"),
              ("Bad Liar", "Imagine Dragons")],
    "calm": [("Clair de Lune", "Claude Debussy"), ("Sunflower", "Rex Orange County"),
             ("Yellow", "Coldplay"), ("Banana Pancakes", "Jack Johnson"), ("Holocene", "Bon Iver"),
             ("Bubbly", "Colbie Caillat"), ("Daylight", "Joji"), ("Pink + White", "Frank Ocean")],
    "romantic": [("Perfect", "Ed Sheeran"), ("All of Me", "John Legend"), ("Lover", "Taylor Swift"),
                 ("Thinking Out Loud", "Ed Sheeran"), ("Adore You", "Harry Styles"),
                 ("Just the Way You Are", "Bruno Mars"), ("Until I Found You", "Stephen Sanchez"),
                 ("Can't Help Falling in Love", "Elvis Presley")],
    "lonely": [("Count on Me", "Bruno Mars"), ("You've Got a Friend", "Carole King"),
               ("Lean on Me", "Bill Withers"), ("Stand by Me", "Ben E. King"),
               ("Here Without You", "3 Doors Down"), ("Photograph", "Ed Sheeran"),
               ("Somewhere Only We Know", "Keane"), ("Count on You", "Big Time Rush")],
    "bored": [("Uptown Funk", "Mark Ronson ft. Bruno Mars"), ("Dynamite", "BTS"),
              ("Bad Guy", "Billie Eilish"), ("Sugar", "Maroon 5"), ("Pompeii", "Bastille"),
              ("Counting Stars", "OneRepublic"), ("Señorita", "Shawn Mendes"),
              ("Watermelon Sugar", "Harry Styles")],
}
MOOD_WORDS = {
    "happy": ["happy", "good", "great", "glad", "joy", "awesome", "fine", "nice"],
    "sad": ["sad", "feeling down", "feel down", "i'm down", "cry", "upset", "unhappy", "depressed",
            "heartbroken", "feel bad", "feeling bad"],
    "stressed": ["stress", "anxious", "worried", "nervous", "pressure", "exam", "overwhelm"],
    "excited": ["excited", "hyped", "pumped", "energy", "party", "dance", "can't wait"],
    "tired": ["tired", "sleepy", "exhausted", "lazy", "drained"],
    "angry": ["angry", "mad", "annoyed", "furious", "frustrated", "hate"],
    "calm": ["calm", "relax", "chill", "peaceful", "focus", "study"],
    "romantic": ["love", "crush", "romantic", "date"],
    "lonely": ["lonely", "alone", "miss"],
    "bored": ["bored", "boring", "nothing to do"],
}
REQUEST_START = re.compile(
    r"\b(?:can you play|could you play|please play|play|put on|i want to listen to|"
    r"i wanna listen to|i want to hear|let me hear|i want|i wanna hear)\s+(.+)", re.IGNORECASE)
NEXT_WORDS = ["another", "next song", "next one", "different song", "something else",
              "change the song", "skip", "one more"]
KHMER_WORDS = ["khmer", "kmer", "camera song", "cambodian", "cambodia", "ខ្មែរ"]
KHMER_FILLER = ["ខ្ញុំ", "ចង់ស្តាប់", "ចង់ស្ដាប់", "ស្តាប់", "ស្ដាប់", "ចង់", "សូម", "ជួយ", "ចាក់",
                "អោយ", "ឲ្យ", "បទចម្រៀង", "ចម្រៀង", "បទ", "ខ្មែរ", "មួយ", "ផង", "មក", "បាទ", "ចាស"]


def find_mood(text, default):
    words = text.lower()
    english = next((m for m, keys in MOOD_WORDS.items() if any(k in words for k in keys)), None)
    khmer = next((m for m, keys in KHMER_MOOD_WORDS.items() if any(k in text for k in keys)), None)
    return english or khmer or default


def pick_new_song(mood):
    fresh = [s for s in OFFLINE_SONGS[mood] if f"{s[0]} - {s[1]}" not in played]
    return random.choice(fresh or OFFLINE_SONGS[mood])


def _khmer_request(name, reply="Great choice! Here is {song}. Enjoy!"):
    return {"request_type": "request", "mood": last_mood, "reply": reply, "name_from_youtube": True,
            "song_title": name, "song_artist": "", "search_query": f"{name} Khmer song"}


def _khmer_mood_song(mood, is_next=False):
    reply = ("Sure! Here is another one: {song}." if is_next
             else f"You sound {mood}. Here is {{song}}, a Khmer song for you.")
    return {"request_type": "next" if is_next else "mood", "mood": mood, "name_from_youtube": True,
            "reply": reply, "song_title": "", "song_artist": "", "search_query": f"{mood} Khmer song"}


def _khmer_song_name(text):
    name = text.strip()
    changed = True
    while changed:
        changed = False
        for word in KHMER_FILLER:
            if name.startswith(word):
                name, changed = name[len(word):].strip(), True
            if name.endswith(word) and len(name) > len(word):
                name, changed = name[:-len(word)].strip(), True
    return name


def think_khmer_in_khmer(text):
    if any(word in text for word in KHMER_NEXT_WORDS):
        return _khmer_mood_song(last_mood, is_next=True)
    asked = any(word in text for word in ["ចាក់", "បទ", "ចម្រៀង", "ស្តាប់", "ស្ដាប់"])
    name = _khmer_song_name(text)
    mood = find_mood(text, None)
    if asked and name and not (mood and find_mood(name, None) == mood and len(name) <= 12):
        return _khmer_request(name)
    if mood:
        return _khmer_mood_song(mood)
    return _khmer_request(name) if name else _khmer_mood_song(last_mood)


def think_khmer_offline(user_text, khmer):
    global want_khmer
    want_khmer = True
    if KHMER_LETTERS.search(user_text):
        return think_khmer_in_khmer(user_text)
    match = REQUEST_START.search(user_text)
    wish = match.group(1) if match else ""
    for word in KHMER_WORDS + ["songs", "song", "music", "please"]:
        wish = re.sub(re.escape(word), " ", wish, flags=re.IGNORECASE)
    wish = re.sub(r"^\s*(a|an|some|the)\b", " ", wish, flags=re.IGNORECASE)
    wish = re.sub(r"\s{2,}", " ", wish).strip(" .!?,")
    if wish and not find_mood(wish, None):
        return _khmer_request(wish.title())
    mood = find_mood(user_text, None)
    if mood is None and khmer and match:
        return _khmer_request(_khmer_song_name(khmer))
    is_next = any(word in user_text.lower() for word in NEXT_WORDS)
    return _khmer_mood_song(mood or last_mood, is_next)


def think_offline(user_text, khmer=""):
    global want_khmer
    lower = user_text.lower()
    if any(word in lower for word in KHMER_WORDS) or KHMER_LETTERS.search(user_text):
        return think_khmer_offline(user_text, khmer)
    if want_khmer and any(w in lower for w in NEXT_WORDS):
        return think_khmer_offline(user_text, "")
    want_khmer = False
    if any(word in lower for word in NEXT_WORDS):
        title, artist = pick_new_song(last_mood)
        return {"request_type": "next", "mood": last_mood,
                "reply": f"Sure, here's something different: {title} by {artist}.",
                "song_title": title, "song_artist": artist,
                "search_query": f"{artist} {title} official audio"}
    match = REQUEST_START.search(user_text)
    if match and not find_mood(match.group(1), None):
        wish = re.sub(r"\b(please|the song|song|music)\b", "", match.group(1), flags=re.IGNORECASE)
        wish = re.sub(r"\b(\w+)(\s+\1\b)+", r"\1", wish, flags=re.IGNORECASE)
        wish = wish.strip(" .!?,")
        if wish:
            return {"request_type": "request", "mood": last_mood,
                    "reply": f"Great choice! Playing {wish} for you.",
                    "song_title": wish.title(), "song_artist": "",
                    "search_query": f"{wish} official audio"}
    mood = find_mood(user_text, "calm")
    title, artist = pick_new_song(mood)
    return {"request_type": "mood", "mood": mood,
            "reply": f"It sounds like you're feeling {mood}. Let's listen to {title} by {artist}.",
            "song_title": title, "song_artist": artist,
            "search_query": f"{artist} {title} official audio"}


def think(user_text, khmer=""):
    global last_mood, last_brain
    answer = think_with_claude(user_text, khmer)
    last_brain = "Claude AI" if answer else "backup"
    answer = answer or think_offline(user_text, khmer)
    last_mood = answer["mood"]
    return answer


# ---------------------------------------------------------------------------
# 3. YOUTUBE  (any song, related songs, other uploads)
# ---------------------------------------------------------------------------
YDL = {"quiet": True, "no_warnings": True, "skip_download": True, "extract_flat": True, "cachedir": False,
       "socket_timeout": 8}


def _seconds(text):
    try:
        parts = [int(p) for p in (text or "").split(":")]
    except ValueError:
        return 0
    total = 0
    for part in parts:
        total = total * 60 + part
    return total


def quick_search(query):
    """Ask YouTube's own search directly (about 4x quicker than yt-dlp). [] if it did not work."""
    body = json.dumps({"context": {"client": {"clientName": "WEB", "clientVersion": "2.20250101.00.00",
                                              "hl": "en", "gl": "US"}},
                       "query": query, "params": "EgIQAQ%3D%3D"}).encode()      # videos only
    request = urllib.request.Request("https://www.youtube.com/youtubei/v1/search?prettyPrint=false", data=body,
                                     headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=6) as response:
        data = json.loads(response.read().decode("utf-8"))
    found = []

    def walk(node):
        if len(found) >= 5:
            return
        if isinstance(node, dict):
            video = node.get("videoRenderer")
            if isinstance(video, dict) and video.get("videoId"):
                runs = (video.get("title") or {}).get("runs") or [{}]
                found.append({"id": video["videoId"], "title": "".join(r.get("text", "") for r in runs),
                              "duration": _seconds((video.get("lengthText") or {}).get("simpleText"))})
                return
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)
    walk(data)
    return found


def quick_mix(video_id):
    """YouTube's 'Mix' for a song, asked directly (quicker than yt-dlp). [] if it did not work."""
    body = json.dumps({"context": {"client": {"clientName": "WEB", "clientVersion": "2.20250101.00.00",
                                              "hl": "en", "gl": "US"}},
                       "videoId": video_id, "playlistId": "RD" + video_id}).encode()
    request = urllib.request.Request("https://www.youtube.com/youtubei/v1/next?prettyPrint=false", data=body,
                                     headers={"Content-Type": "application/json", "User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=6) as response:
        data = json.loads(response.read().decode("utf-8"))
    playlist = (((data.get("contents") or {}).get("twoColumnWatchNextResults") or {})
                .get("playlist") or {}).get("playlist") or {}
    found = []
    for item in playlist.get("contents") or []:
        video = item.get("playlistPanelVideoRenderer") or {}
        if video.get("videoId"):
            title = (video.get("title") or {}).get("simpleText") or                 "".join(r.get("text", "") for r in (video.get("title") or {}).get("runs") or [])
            found.append({"id": video["videoId"], "title": title,
                          "duration": _seconds((video.get("lengthText") or {}).get("simpleText"))})
    return found[:25]


def find_on_youtube(query):
    try:
        entries = quick_search(query)
    except Exception as error:
        print("quick search failed:", error)
        entries = []
    if not entries:                                     # the slower, very reliable way
        with yt_dlp.YoutubeDL({**YDL, "noplaylist": True}) as youtube:
            result = youtube.extract_info(f"ytsearch5:{query}", download=False)
        entries = [e for e in (result.get("entries") or []) if e.get("id")]
    if not entries:
        return None, None
    fresh = [e for e in entries if e["id"] not in played_videos]
    pick = next((e for e in fresh if is_one_song(e)), None) or (fresh[0] if fresh else entries[0])
    return pick.get("id"), pick.get("title")


def is_one_song(entry):
    title = (entry.get("title") or "").lower()
    long = (entry.get("duration") or 0) > 600
    compilation = re.search(r"\b(mix|playlist|compilation|nonstop|non-stop|vol\.?\s*\d+|full album|"
                            r"relaxing music|hours?|collection|best of|top \d+)\b", title)
    return not long and not compilation


def title_key(video_title):
    return re.sub(r"\W+", "", clean_title(video_title or "").lower())


VERSION_WORDS = re.compile(r"\b(official|music|video|audio|lyrics?|lyric|full|mv|m/v|hd|4k|ft|feat|feats|"
                           r"featuring|cover|version|visualizer|visualiser|karaoke|live|acoustic|remix|"
                           r"speed|sped|up|slowed|reverb|nightcore|edit|extended|prod|by|the|and|x|ss|"
                           r"new|song|remastered|remaster|\d{4})\b", re.IGNORECASE)


def _song_words(video_title):
    text = re.sub(r"\b(ft|feat|feats|featuring)\b\.?.*?(?=\s[-–|]\s|[\(\[|]|$)", " ",
                  video_title or "", flags=re.IGNORECASE)
    return {w for w in re.findall(r"\w+", VERSION_WORDS.sub(" ", text.lower())) if len(w) >= 2}


def same_song(title_a, title_b):
    a, b = _song_words(title_a), _song_words(title_b)
    if not a or not b:
        return title_key(title_a) == title_key(title_b)
    shared = len(a & b)
    return shared / min(len(a), len(b)) >= 0.8 or shared / len(a | b) >= 0.6


def find_related(video_id):
    """A song RELATED to the one that just played: YouTube's own 'Mix' for it."""
    try:
        entries = quick_mix(video_id)
    except Exception as error:
        print("quick mix failed:", error)
        entries = []
    if not entries:                                     # the slower, very reliable way
        with yt_dlp.YoutubeDL({**YDL, "playlistend": 25}) as youtube:
            result = youtube.extract_info(f"https://www.youtube.com/watch?v={video_id}&list=RD{video_id}",
                                          download=False)
        entries = result.get("entries") or []
    fresh = [e for e in entries
             if e.get("id") and e["id"] != video_id and e["id"] not in played_videos
             and title_key(e.get("title")) not in played_song_keys and is_one_song(e)
             and not any(same_song(e.get("title"), p) for p in played_titles)]
    if not fresh:
        return None
    pick = random.choice(fresh[:5])
    return pick["id"], pick.get("title") or ""


TITLE_NOISE = re.compile(r"\b(official|music|video|audio|lyrics?|full|mv|m/v|hd|4k|ft|feat|cover|"
                         r"version|visualizer|karaoke|new song)\b\.?", re.IGNORECASE)


def spoken_name(video_title):
    pieces = []
    for part in re.split(r"[|｜]", video_title or ""):
        part = re.sub(r"[\(\[【]\s*(ft|feat|feats|featuring|prod)\b[^\)\]】]*[\)\]】]", " ", part, flags=re.IGNORECASE)
        part = re.sub(r"\b(ft|feat|feats|featuring)\b\.?\s(?:(?!\s[-–]\s)[^\(\[【])*", " ", part, flags=re.IGNORECASE)
        part = re.sub(r"\bprod\b\.?\s.*$", " ", part, flags=re.IGNORECASE)
        part = re.sub(r"[\(\)\[\]【】]", " ", part)
        part = KHMER_LETTERS.sub(" ", part)
        part = TITLE_NOISE.sub(" ", part)
        part = re.sub(r"[^\w\s'&\-–]", " ", part).replace("_", " ")
        part = re.sub(r"(\s*[-–]\s*)+", " - ", part)
        part = re.sub(r"\s{2,}", " ", part).strip(" -–")
        part = re.sub(r"^by\s+", "", part, flags=re.IGNORECASE)
        part = re.sub(r"\s+by\s+", " by ", part, flags=re.IGNORECASE)
        part = " ".join(w.title() if w.isupper() and len(w) >= 4 else w for w in part.split())
        if len(re.sub(r"[^A-Za-z]", "", part)) >= 2 and part.lower() not in [p.lower() for p in pieces]:
            pieces.append(part)
    with_by = [p for p in pieces if " by " in p]
    return with_by[0] if with_by else " - ".join(pieces[:2])


def clean_title(text):
    text = text.replace("_", " ")
    text = re.sub(r"\s*[\(\[][^\)\]]*[\)\]]", "", text)
    text = re.sub(r"\s*\|.*$", "", text)
    text = re.sub(r"\b(official\s+(music\s+)?video|official\s+audio|lyrics?|lyric\s+video|hd|4k)\b",
                  "", text, flags=re.IGNORECASE)
    return re.sub(r"\s{2,}", " ", text).strip(" -–")


def play(answer, found=None):
    """Find the song on YouTube. Returns what the browser needs to say and play."""
    video_id, video_title = found or find_on_youtube(answer["search_query"])
    if not video_id:
        return {"found": False, "mood": answer["mood"], "reply": "Sorry, I couldn't find that song on YouTube."}
    reply = answer["reply"]
    if answer.get("name_from_youtube"):
        name = spoken_name(video_title)
        reply = reply.replace("{song}", name) if name else \
            reply.replace("{song}, a Khmer song", "a Khmer song").replace("{song}", "a great Khmer song")
    if answer["song_artist"]:
        song, artist = answer["song_title"], answer["song_artist"]
    else:
        cleaned = clean_title(video_title or answer["song_title"])
        artist, _, song = cleaned.partition(" - ")
        if not song:
            song, artist = cleaned, ""
    played.append(f'{answer["song_title"]} - {answer["song_artist"]}')
    played_videos.add(video_id)
    played_song_keys.add(title_key(video_title))
    played_titles.append(video_title or answer["song_title"])
    return {"found": True, "mood": answer["mood"], "reply": reply, "video_id": video_id,
            "video_title": video_title or "", "song": song, "artist": artist,
            "request_type": answer["request_type"], "asked": answer["song_title"]}


# ---------------------------------------------------------------------------
# 4. WHO IS TALKING?  (you, the singer, or people nearby)
# ---------------------------------------------------------------------------
STOP_WORDS = ["stop the music", "stop music", "stop the song", "stop playing", "pause", "turn it off"]
MUSIC_NEXT_PHRASES = ["next song", "next one", "different song", "another song", "change the song",
                      "change song", "skip", "something else", "new song", "play something else", "other song"]
MUSIC_STOP_PHRASES = ["stop the music", "pause the music", "stop the song", "pause the song", "stop music"]
REQUEST_OPENINGS = ("can you play", "could you play", "please play", "play ", "i want to listen", "i wanna listen",
                    "i want to hear", "i'm feeling", "im feeling", "i am feeling", "i feel", "i'm so", "i am so",
                    "put on", "change it to", "switch to")
FEELING_WORDS = ["i feel", "i'm", "im ", "i am", "feeling", "i've been", "makes me", "so ",
                 "i miss", "i love", "i hate", "i need"]


def remember_lyrics(video_id, lyrics):
    lines = [set(re.findall(r"[a-z']+", line.lower())) for line in (lyrics or "").splitlines() if line.strip()]
    current_lyrics.update(video=video_id, lines=[words for words in lines if words])


def in_current_lyrics(text):
    words = set(re.findall(r"[a-z']+", text.lower()))
    if len(words) < 2 or not current_lyrics["lines"]:
        return False
    lines = current_lyrics["lines"]
    chunks = lines + [a | b for a, b in zip(lines, lines[1:])]
    return any(len(words & chunk) / len(words) >= 0.6 for chunk in chunks)


def command_during_music(text):
    lower = text.lower().strip(" .!?")
    if len(lower.split()) <= 5:
        if any(phrase in lower for phrase in MUSIC_NEXT_PHRASES):
            return "next song"
        if any(phrase in lower for phrase in MUSIC_STOP_PHRASES):
            return "STOP"
    named = _named_command_during_music(text)
    if named is not None:
        return named
    if KHMER_LETTERS.search(text):
        return text
    if lower.startswith(REQUEST_OPENINGS) and looks_like_request(text) and not in_current_lyrics(text):
        return text
    return None


def _named_command_during_music(text):
    after_name = after_wake_word(text)
    if after_name is None:
        return None
    lower = text.lower()
    start = min(lower.find(w) for w in WAKE_WORDS if lower.find(w) >= 0)
    greeting = {"hey", "hi", "hello", "okay", "ok", "yo", "oh", "excuse", "me"}
    if any(word.strip(",.!?") not in greeting for word in lower[:start].split()):
        return None
    if any(word in after_name.lower() for word in STOP_WORDS):
        return "STOP"
    return after_name


def looks_like_request(said):
    lower = said.lower()
    return (after_wake_word(said) is not None
            or REQUEST_START.search(said) is not None
            or any(word in lower for word in NEXT_WORDS + KHMER_WORDS + ["song", "music"])
            or (find_mood(said, None) is not None and about_yourself(said))
            or (KHMER_LETTERS.search(said) is not None and _sounds_like_khmer_request(said)))


def _stem(word):
    return word[:-1] if len(word) > 3 and word.endswith("s") else word


def is_song_name(said):
    small = {"the", "a", "an", "of", "to", "and", "in", "on", "my", "me", "i", "you", "it", "is", "by"}
    words = [_stem(w) for w in re.findall(r"[a-z']+", said.lower()) if w not in small]
    if KHMER_LETTERS.search(said):
        words = said.split()
    if not 1 <= len(words) <= 6:
        return False
    first = said.lower().split()[0] if said.split() else ""
    if first in {"what", "where", "when", "why", "how", "who", "can", "could", "do", "does", "is", "are", "will"}:
        return False
    try:
        video_id, title = find_on_youtube(said + " song")
    except Exception:
        return False
    if not title:
        return False
    title_words = {_stem(w) for w in re.findall(r"[a-z']+", title.lower())} | set(title.split())
    found = sum(1 for w in words if w in title_words)
    return found / len(words) >= 0.75 and len(said.split()) >= 2


def about_yourself(said):
    lower = said.lower() + " "
    return any(word in lower for word in FEELING_WORDS) or len(said.split()) <= 3


# ---------------------------------------------------------------------------
# 5. THE SONG'S MOOD  (from its lyrics, name and YouTube information)
# ---------------------------------------------------------------------------
SONG_WORDS = {
    "romantic": ["love", "heart", "kiss", "baby", "darling", "forever", "perfect", "romance", "marry",
                 "ស្នេហា", "ស្រលាញ់", "ស្រឡាញ់", "បេះដូង", "ក្តីស្រលាញ់"],
    "sad": ["sad", "cry", "tears", "goodbye", "broken", "hurt", "sorry", "pain", "rain",
            "ទឹកភ្នែក", "យំ", "បែកគ្នា", "ឈឺចាប់", "ខូចចិត្ត", "សោកសៅ"],
    "lonely": ["alone", "lonely", "miss you", "without you", "nobody", "នឹក", "ឯកា", "ម្នាក់ឯង"],
    "happy": ["happy", "sunshine", "smile", "good day", "celebrate", "sunny", "សប្បាយ", "រីករាយ", "ញញឹម"],
    "excited": ["party", "dance", "jump", "fire", "hype", "wild", "រាំ", "ពិធីជប់លៀង"],
    "angry": ["angry", "rage", "fight", "hate", "mad", "ខឹង"],
    "calm": ["calm", "chill", "relax", "morning", "coffee", "espresso", "lofi", "lo-fi", "peace",
             "កាហ្វេ", "ពេលព្រឹក", "ស្ងប់"],
    "tired": ["sleep", "tired", "lullaby", "dream", "night", "ងងុយ", "គេង"],
}
LYRIC_WORDS = {
    "sad": {"cry": 2, "crying": 2, "cried": 2, "tears": 2, "tear": 1, "hurt": 1.5, "hurts": 1.5, "pain": 1.5,
            "broken": 2, "break": 1, "goodbye": 1.5, "gone": 1, "lost": 1, "sorry": 1, "regret": 2,
            "regrets": 2, "die": 1.5, "dying": 1.5, "cold": 0.7, "apart": 1.5, "heartbreak": 2.5,
            "heartbroken": 2.5, "sad": 2, "sadness": 2, "leave": 0.7, "left": 0.5, "bleed": 1.5,
            "scars": 1.5, "darkness": 0.8, "wrong": 0.6, "ghost": 0.8, "fall": 0.4, "falling": 0.4},
    "romantic": {"love": 0.6, "lover": 1, "kiss": 1.5, "kissing": 1.5, "darling": 2, "baby": 0.4, "hold": 0.6,
                 "forever": 1, "beautiful": 1, "together": 1, "marry": 2, "honey": 1.5, "sweet": 0.8,
                 "angel": 1, "romance": 2, "perfect": 0.8, "touch": 0.6, "heart": 0.4},
    "happy": {"happy": 2, "smile": 1.5, "smiling": 1.5, "sunshine": 2, "sun": 0.8, "fun": 1.5, "laugh": 1.5,
              "laughing": 1.5, "alive": 1, "celebrate": 2, "shine": 1, "joy": 2, "bright": 1, "sunny": 2,
              "wonderful": 1.5, "glad": 1.5, "good": 0.3},
    "excited": {"party": 2, "dance": 1.2, "dancing": 1.2, "jump": 1.5, "club": 1.5, "wild": 1, "fire": 0.8,
                "loud": 1, "bounce": 1.5, "shake": 1, "floor": 0.8, "crazy": 0.6, "tonight": 0.5, "move": 0.6},
    "angry": {"hate": 2, "fight": 1.5, "mad": 1.2, "rage": 2.5, "enemy": 2, "war": 1.5, "scream": 1.5,
              "angry": 2.5, "fury": 2, "revenge": 2.5, "liar": 1.5, "burn": 1},
    "calm": {"calm": 2, "breathe": 1.5, "peace": 1.5, "chill": 2, "quiet": 1.2, "gentle": 1.5, "relax": 2,
             "breeze": 1.5, "coffee": 1.5, "morning": 1, "easy": 0.8, "slow": 0.8},
    "lonely": {"alone": 1.5, "lonely": 2.5, "nobody": 1.2, "myself": 0.8, "empty": 1.2, "miss": 1.2,
               "missing": 1.2, "without": 0.8, "far": 0.5},
    "tired": {"sleep": 1.5, "tired": 2.5, "sleepy": 2.5, "dream": 0.6, "dreams": 0.6, "rest": 1},
    "stressed": {"stress": 2.5, "pressure": 2, "anxious": 2.5, "anxiety": 2.5, "worried": 2, "nervous": 2,
                 "panic": 2, "overthinking": 2.5},
    "bored": {"bored": 2.5, "boring": 2.5},
}
LYRIC_PHRASES = {
    "lonely": {"on my own": 3, "by myself": 2.5, "all alone": 2.5, "no one": 1.5, "nobody knows": 1.5},
    "sad": {"used to know": 3, "let it go": 1.5, "let you go": 2, "party's over": 3, "it's over": 2.5,
            "we're over": 2.5, "strangers": 2, "never again": 2, "without you": 2, "anymore": 1,
            "memories": 1.2, "forget": 1, "cut me off": 2.5, "so lonely": 1.5, "fall apart": 2,
            "say goodbye": 2, "don't love me": 2.5, "doesn't love me": 2.5, "kiss her": 1.5},
    "romantic": {"in love": 1.5, "fall in love": 2, "my love": 1, "i love you": 1.5, "hold me": 1, "marry me": 3,
                 "all of me": 2.5, "all of you": 2.5, "give my all": 2, "love you": 1, "my baby": 0.8,
                 "my heart": 1, "you're my": 1, "my muse": 2, "your curves": 2},
    "excited": {"hands up": 2, "turn up": 2, "dance floor": 1.5, "let's go": 1, "all night": 1},
    "calm": {"take it easy": 2, "slow down": 1.5},
}
DESCRIPTION_PHRASES = {
    "sad": ["sad song", "breakup song", "heartbreak", "sad music", "បទសេដ", "បែកគ្នា"],
    "romantic": ["love song", "romantic song", "wedding song", "បទស្នេហ៍", "បទស្នេហា"],
    "excited": ["party song", "dance song", "edm", "remix", "បទរាំ", "ឡូយ"],
    "calm": ["lofi", "lo-fi", "chill", "acoustic", "relaxing"],
}


def mood_from_words(text):
    lower = text.lower()
    for mood, words in SONG_WORDS.items():
        for word in words:
            if KHMER_LETTERS.search(word):
                if word in text:
                    return mood
            elif re.search(r"\b" + re.escape(word) + r"\b", lower):
                return mood
    return None


def mood_from_lyrics(lyrics):
    lines = []
    for line in lyrics.lower().splitlines():
        line = line.strip()
        if line and line not in lines:
            lines.append(line)
    text = "\n".join(lines)
    words = re.findall(r"[a-z']+", text)
    if len(words) < 30:
        return None, {}
    scores = {mood: 0.0 for mood in LYRIC_WORDS}
    for word in words:
        for mood, table in LYRIC_WORDS.items():
            scores[mood] += table.get(word, 0)
    for mood, table in LYRIC_PHRASES.items():
        for phrase, weight in table.items():
            scores[mood] += text.count(phrase) * weight
    scores = {mood: round(score * 100 / len(words), 2) for mood, score in scores.items()}
    ranked = sorted(scores, key=scores.get, reverse=True)
    best, second = ranked[0], ranked[1]
    heavy = max(("sad", "lonely"), key=lambda m: scores[m])
    if best in ("excited", "happy", "calm") and scores[heavy] >= 0.6 * scores[best] and scores[heavy] >= 1.0:
        return heavy, scores
    if scores[best] >= 1.0 and scores[best] >= scores[second] * 1.15:
        return best, scores
    if best in ("sad", "lonely") and second in ("sad", "lonely") and scores[best] >= 1.0:
        return best, scores
    return None, scores


def find_lyrics(artist, song):
    """Lyrics from lrclib.net (free, no account). Only the song's name is sent."""
    query = {"track_name": song, "artist_name": artist} if artist else {"q": song}
    try:
        request = urllib.request.Request("https://lrclib.net/api/search?" + urllib.parse.urlencode(query),
                                         headers={"User-Agent": "Musicamp school project"})
        results = json.loads(urllib.request.urlopen(request, timeout=6).read())
    except Exception:
        return ""
    for item in results:
        if item.get("plainLyrics"):
            return item["plainLyrics"]
    return ""


def youtube_details(video_id):
    try:
        with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True,
                               "cachedir": False, "socket_timeout": 8}) as youtube:
            info = youtube.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
        return " ".join(info.get("tags") or []), (info.get("description") or "")[:600]
    except Exception:
        return "", ""


# ---------------------------------------------------------------------------
# 6. WHAT THE BROWSER CAN ASK FOR
# ---------------------------------------------------------------------------
def act_hear(body):
    """A recorded sentence -> what to do (the decisions of hands_free() in the full project)."""
    if body.get("audio_ulaw"):
        raw = from_mu_law(base64.b64decode(body["audio_ulaw"]))
    else:
        raw = base64.b64decode(body.get("audio") or "")
    music_playing, resume_if_quiet = bool(body.get("music_playing")), bool(body.get("resume_if_quiet"))
    remember_lyrics(body.get("video_id", ""), body.get("lyrics", ""))
    said, khmer = transcribe(raw, strict=music_playing)
    hint = re.sub(r"\s+", " ", str(body.get("hint") or "")).strip()[:200]
    if not said and hint and not music_playing:          # Chrome/Edge heard words live while you talked: use them
        said = hint
    if resume_if_quiet and (not said or not looks_like_request(said)):
        return {"kind": "resume", "said": said}
    if not said:
        seconds = float(body.get("seconds") or len(raw) / (2 * SAMPLE_RATE)) - 0.3 - KEEP_BEFORE_SECONDS
        return {"kind": "nothing", "unclear": (not music_playing and seconds >= 0.8)}
    if music_playing:
        request = command_during_music(said)
        if request is None:
            return {"kind": "ignored", "said": said}
        if request == "STOP":
            return {"kind": "stop", "said": said}
        if not request:
            return {"kind": "wake", "said": said}
        return {"kind": "answer", "said": request, "heard": said, "khmer": khmer}
    return decide(said, khmer)


def decide(said, khmer="", typed=False):
    """No music playing: is it for the robot? ('sign of the times' alone = a song name -> play it)"""
    if not looks_like_request(said) and is_song_name(said):
        return {"kind": "answer", "said": "play " + said, "heard": said, "khmer": khmer}
    if not looks_like_request(said) and not typed:
        return {"kind": "chatter", "said": said}
    after_name = after_wake_word(said)
    if after_name == "":
        return {"kind": "wake", "said": said}
    return {"kind": "answer", "said": after_name or said, "heard": said, "khmer": khmer}


def act_typed(body):
    """Typed at the bottom of the screen: the same decisions as speech (typed text is always for the robot)."""
    said = (body.get("text") or "").strip()
    lower = said.lower()
    if any(phrase in lower for phrase in MUSIC_STOP_PHRASES + STOP_WORDS) and not REQUEST_START.search(said):
        return {"kind": "stop", "said": said}
    return decide(said, "", typed=True)


def act_answer(body):
    """What you said -> the robot's reply + a song from YouTube (answer_feeling + play)."""
    answer = think(body.get("said", ""), body.get("khmer", ""))
    return {**play(answer), "brain": last_brain}


def act_ended(body):
    """The song ended / the video could not play (handle_song_event + play_other_upload)."""
    current = body.get("video_id", "")
    song, artist = body.get("song", ""), body.get("artist", "")
    if body.get("what") == "gave up":
        key = title_key(f"{artist} - {song}" if artist else song)
        if key not in other_upload_tried:
            other_upload_tried.add(key)
            for extra in ("lyrics", "audio", ""):
                video_id, title = find_on_youtube(f"{artist} {song} {extra}".strip())
                if video_id and video_id not in played_videos:
                    played_videos.add(video_id)
                    played_titles.append(title or "")
                    start = max(0, int(float(body.get("at") or 0)) - 3)
                    return {"kind": "other", "video_id": video_id, "video_title": title or "", "start": start}
    try:
        related = find_related(current) if current else None
    except Exception:
        related = None
    if related:
        answer = {"mood": last_mood, "reply": "Up next, a song like that one: {song}.", "name_from_youtube": True,
                  "song_title": clean_title(related[1]), "song_artist": "", "request_type": "request",
                  "search_query": related[1]}
        return {"kind": "play", **play(answer, related)}
    answer = think("next song", "")
    return {"kind": "play", **play(answer)}


def act_analyze(body):
    """The song's lyrics (to tell the singer from you) and - for a song you asked for - its mood."""
    global last_mood
    song, artist = body.get("song", ""), body.get("artist", "")
    lyrics = find_lyrics(artist, song) or (find_lyrics("", f"{artist} {song}".strip()) if artist else "")
    if body.get("request_type") != "request":
        return {"lyrics": lyrics, "mood": None}
    if lyrics:
        mood, _ = mood_from_lyrics(lyrics)
        if not mood and KHMER_LETTERS.search(lyrics):
            mood = mood_from_words(lyrics)
        if mood:
            last_mood = mood
            return {"lyrics": lyrics, "mood": mood, "why": "from its lyrics!"}
    tags, description = youtube_details(body.get("video_id", ""))
    mood = mood_from_words(f"{body.get('video_title', '')} {tags} {body.get('asked', '')}")
    if not mood:
        lower = description.lower()
        mood = next((m for m, phrases in DESCRIPTION_PHRASES.items() if any(p in lower for p in phrases)), None)
    if mood:
        last_mood = mood
        return {"lyrics": lyrics, "mood": mood, "why": "from its name and YouTube info!"}
    return {"lyrics": lyrics, "mood": None}


def with_answer(action):
    """Hearing + answering in ONE trip to the server (much quicker than asking twice)."""
    def both(body):
        result = action(body)
        if result.get("kind") == "answer":
            try:
                result["answer"] = act_answer({"said": result.get("said", ""), "khmer": result.get("khmer", "")})
            except Exception as error:                       # the browser then asks again by itself
                print("answer failed:", error)
        return result
    return both


ACTIONS = {"hear": with_answer(act_hear), "typed": with_answer(act_typed), "answer": act_answer, "ended": act_ended, "analyze": act_analyze}


def run(body, address=""):
    """One request from the browser (one at a time, because the memory is shared)."""
    global visitor
    with LOCK:
        visitor = address
        load_memory(body.get("memory"))
        started = time.time()
        result = ACTIONS[body["do"]](body)
        result["memory"] = save_memory()
        result["seconds"] = round(time.time() - started, 2)
        return result


class handler(BaseHTTPRequestHandler):
    """Vercel calls this for /api/robot."""

    def _send(self, status, data):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self):
        self._send(200, {"ok": True, "robot": "Musicamp",            # open /api/robot to see which brain is on
                         "brain": "Claude AI" if claude_client() else "backup", "problem": _claude_state["problem"]})

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 3_000_000:
                return self._send(413, {"error": "too big"})
            body = json.loads(self.rfile.read(length) or b"{}")
            if body.get("do") not in ACTIONS:
                return self._send(400, {"error": "unknown request"})
            address = self.headers.get("x-real-ip") or self.client_address[0]
            self._send(200, run(body, address))
        except Exception as error:
            self._send(500, {"error": f"{type(error).__name__}: {error}"})
