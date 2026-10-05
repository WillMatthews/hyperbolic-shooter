#!/usr/bin/env python3
"""Generate the arena announcer clips (public/sfx/announcer/*.mp3).

Original voice, synthesised with Kokoro-82M (voice bm_fable) and processed with
ffmpeg into a deep, compressed, reverberant arena announcer. Run with the
kokoro-tts project's environment:

    cd ~/coding/experiments/kokoro-tts && \
      .venv/bin/python ~/coding/hypo/tools/announcer.py [--voice bm_fable] [--only rampage]
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

import soundfile as sf

sys.path.insert(0, str(Path.cwd()))
from engine import SAMPLE_RATE, Engine  # noqa: E402  (kokoro-tts/engine.py)

OUT = Path(__file__).resolve().parent.parent / 'public' / 'sfx' / 'announcer'

# key -> spoken line. Keys are what the server sends in {t:'announce', key}.
LINES = {
    # multi-kills (kills within a few seconds of each other)
    'double_kill': 'Double Kill!',
    'multi_kill': 'Multi Kill!',
    'mega_kill': 'Mega Kill!',
    'ultra_kill': 'Ultra Kill!',
    'monster_kill': 'Monster Kill!',
    'ludicrous_kill': 'Ludicrous Kill!',
    # sprees (kills without dying)
    'killing_spree': 'Killing Spree!',
    'rampage': 'Rampage!',
    'dominating': 'Dominating!',
    'unstoppable': 'Unstoppable!',
    'godlike': 'Godlike!',
    'wicked_sick': 'Wicked Sick!',
    # specials
    'first_blood': 'First Blood!',
    'headshot': 'Headshot!',
    'spree_ended': 'Spree ended!',
    'payback': 'Payback!',
    'non_euclidean': 'Non-Euclidean!',
    'round_the_world': 'Around the world!',
    'lead_taken': 'You have taken the lead!',
    'lead_lost': 'You have lost the lead!',
    'fight': 'Fight!',
    # team modes (tdm, ctf)
    'red_leads': 'Red team leads!',
    'blue_leads': 'Blue team leads!',
    'teams_tied': 'Teams are tied!',
    'red_wins': 'Red team wins the match!',
    'blue_wins': 'Blue team wins the match!',
    'red_flag_taken': 'Red flag taken!',
    'blue_flag_taken': 'Blue flag taken!',
    'red_flag_dropped': 'Red flag dropped!',
    'blue_flag_dropped': 'Blue flag dropped!',
    'red_flag_returned': 'Red flag returned!',
    'blue_flag_returned': 'Blue flag returned!',
    'red_team_scores': 'Red team scores!',
    'blue_team_scores': 'Blue team scores!',
}

# deep + punchy: pitch down ~12%, low-shelf boost, gentle drive, hard
# compression, a short slap + longer arena tail, then loudness-normalise
FILTER = ','.join([
    f'asetrate={SAMPLE_RATE}*0.88', f'aresample={SAMPLE_RATE}', 'atempo=1.06',
    'highpass=f=70', 'bass=g=6:f=140', 'treble=g=3:f=4500',
    'acompressor=threshold=-20dB:ratio=6:attack=3:release=120:makeup=6',
    'asoftclip=type=tanh:param=0.8',
    'aecho=0.8:0.55:45|190|420:0.35|0.22|0.12',
    'apad=pad_dur=0.6',
    'loudnorm=I=-12:TP=-1:LRA=7',
])


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--voice', default='bm_fable')
    ap.add_argument('--speed', type=float, default=0.92)
    ap.add_argument('--only', nargs='*', help='subset of keys')
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    eng = Engine()
    with tempfile.TemporaryDirectory() as tmp:
        for key, text in LINES.items():
            if args.only and key not in args.only:
                continue
            samples, _ = eng.synthesise(text, voice=args.voice, speed=args.speed)
            raw = Path(tmp) / f'{key}.wav'
            sf.write(raw, samples, SAMPLE_RATE)
            dst = OUT / f'{key}.mp3'
            subprocess.run(
                ['ffmpeg', '-y', '-loglevel', 'error', '-i', str(raw), '-af', FILTER,
                 '-ar', '44100', '-ac', '1', '-b:a', '96k', str(dst)],
                check=True,
            )
            print(f'{key:16s} {dst.stat().st_size / 1024:5.1f} KB  "{text}"')
    return 0


if __name__ == '__main__':
    sys.exit(main())
