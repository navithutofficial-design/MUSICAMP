"""Download Musicamp's background videos (run ONCE, on your computer):

    python get_backgrounds.py

It saves them in website/media/: one video + one picture for the welcome screen and for each mood.
All videos are from mixkit.co under the "Mixkit Stock Video Free License" (free, no credit needed).
With ffmpeg (pip install imageio-ffmpeg) every video is also made smaller and loops without a visible jump.
To change a background: change its number below (the number at the end of the video's Mixkit address;
check that its page says "Free License"), delete its old .mp4 and .jpg in media/, and run this again.
"""
import os
import re
import subprocess
import sys
import urllib.request

VIDEOS = {
    "welcome": 2168,    # pink and blue sunset over the sea, palm trees
    "calm": 4148,       # milky way over dark mountains
    "happy": 4999,      # golden sun rays over a lake and mountains
    "excited": 4157,    # fireworks over a beach and city lights
    "sad": 22729,       # rain in a foggy forest
    "lonely": 3350,     # full moon over a snowy forest
    "romantic": 44499,  # orange sunset on a beach
    "angry": 4422,      # thunderstorm behind a mountain
    "stressed": 1218,   # slow, quiet river between green mountains
    "tired": 3132,      # evening falls over a small town
    "bored": 42342,     # flying over a big city at night
}
MEDIA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "media")
SITE = os.environ.get("MIXKIT_SITE", "https://assets.mixkit.co")
FADE = 1.5              # seconds: the end of the video melts into its start


def find_ffmpeg():
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        import shutil
        return shutil.which("ffmpeg")


def get(url, path):
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(request, timeout=60) as answer, open(path, "wb") as file:
        while chunk := answer.read(1 << 18):
            file.write(chunk)


def make_loop(ffmpeg, source, target):
    """1080p, no sound, small, and the last 1.5 s melts into the first 1.5 s."""
    info = subprocess.run([ffmpeg, "-hide_banner", "-i", source], capture_output=True, text=True, errors="replace").stderr
    h, m, s = re.search(r"Duration: (\d+):(\d+):([\d.]+)", info).groups()
    seconds = int(h) * 3600 + int(m) * 60 + float(s)
    rate = re.search(r"([\d.]+) fps", info)
    rate = rate.group(1) if rate else "30"
    look = f"fps={rate},scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1,format=yuv420p"
    if seconds > 4 * FADE:
        steps = (f"[0:v]{look},settb=AVTB,split[a][b];[a]trim=start={FADE},setpts=PTS-STARTPTS[main];"
                 f"[b]trim=end={FADE},setpts=PTS-STARTPTS[head];"
                 f"[main][head]xfade=transition=fade:duration={FADE - 0.1}:offset={seconds - 2 * FADE - 0.05:.3f}[v]")
    else:
        steps = f"[0:v]{look}[v]"
    done = subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", source, "-filter_complex", steps,
                           "-map", "[v]", "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "24",
                           "-maxrate", "6M", "-bufsize", "12M", "-movflags", "+faststart", target],
                          capture_output=True, text=True, errors="replace")
    if done.returncode:
        raise RuntimeError(done.stderr.strip()[-300:])


def main():
    try:
        import truststore                      # this computer needs it for HTTPS
        truststore.inject_into_ssl()
    except ImportError:
        pass
    os.makedirs(MEDIA, exist_ok=True)
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        print("(ffmpeg not found: the videos work, but are bigger and jump a little when they loop.")
        print(" Better: press Ctrl+C, run  python -m pip install imageio-ffmpeg  and start this again.)")
    failed = []
    for name, number in VIDEOS.items():
        video, picture = os.path.join(MEDIA, name + ".mp4"), os.path.join(MEDIA, name + ".jpg")
        part = video + ".part"
        try:
            if not os.path.exists(picture):
                get(f"{SITE}/videos/{number}/{number}-thumb-720-0.jpg", picture + ".part")
                os.replace(picture + ".part", picture)
            if os.path.exists(video):
                print(f"  {name}: already there")
                continue
            print(f"  {name}: downloading...", flush=True)
            try:
                get(f"{SITE}/videos/{number}/{number}-1080.mp4", part)
            except Exception:
                get(f"{SITE}/videos/{number}/{number}-720.mp4", part)
            if ffmpeg:
                make_loop(ffmpeg, part, video + ".new.mp4")
                os.replace(video + ".new.mp4", video)
                os.remove(part)
            else:
                os.replace(part, video)
            print(f"  {name}: ready ({os.path.getsize(video) / 1e6:.1f} MB)")
        except Exception as error:
            failed.append(name)
            print(f"  {name}: FAILED ({error})")
    print("All backgrounds are ready!" if not failed else f"Not ready: {', '.join(failed)} - run this again.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
