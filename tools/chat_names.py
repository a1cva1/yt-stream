#!/usr/bin/env python3
"""Collect subscriber names from the live chat and feed the overlay files.

Usage: chat_names.py <CHANNEL_ID> <WORKDIR>

Writes three files into WORKDIR, which ffmpeg reads live (drawtext reload=1):
  typed.txt  - the name currently being "typed" into the chat box
  msgs.txt   - the last 7 posted messages (oldest first, newest at bottom)
  count.txt  - how many names have been shown this stream

Cycle (8 seconds, synced with the ffmpeg overlay expressions):
  0.0 - 3.2s : the name is typed out, letter by letter
  3.4s       : the message posts into the chat list (balloons + pop in ffmpeg)
  3.4 - 8.0s : the panel rests, then the next name comes
When the chat is quiet, a call-to-action line is typed instead.
Only public chat names are collected - no login, no API key.
"""
import os
import random
import re
import sys
import threading
import time
from collections import deque

import requests

CYCLE = 8.0
TYPE_END = 3.2
POST_AT = 3.4

SUFFIXES = [
    "just subscribed!",
    "Subscribed!",
    "New subscriber!",
    "just subscribed!",
    "Subscribed! Welcome!",
]

CTA_LINES = [
    "Subscribe + comment to see your name!",
    "Your name could be here - subscribe!",
    "Comment to join the list!",
]

pool = []            # names waiting to be shown (shuffled)
pool_lock = threading.Lock()
seen = set()         # names already collected this stream


def write_file(workdir, name, text):
    tmp = os.path.join(workdir, name + ".tmp")
    dst = os.path.join(workdir, name)
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, dst)


def find_live_video(channel_id):
    """Poll the channel /live page until a live video id shows up."""
    url = "https://www.youtube.com/channel/%s/live" % channel_id
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}
    while True:
        try:
            html = requests.get(url, headers=headers, timeout=20).text
            m = re.search(r'"videoId":"([\w-]{11})"', html)
            if m and ('"isLive":true' in html or "liveStreamability" in html
                      or '"isLiveBroadcast"' in html):
                print("Live video found: %s" % m.group(1), flush=True)
                return m.group(1)
            m2 = re.search(r'canonical" href="https://www\.youtube\.com/watch\?v=([\w-]{11})"', html)
            if m2:
                print("Live video found: %s" % m2.group(1), flush=True)
                return m2.group(1)
        except Exception as e:
            print("live lookup failed: %s" % e, flush=True)
        print("Waiting for the stream to go live...", flush=True)
        time.sleep(20)


def chat_collector(channel_id):
    from chat_downloader import ChatDownloader
    video_id = find_live_video(channel_id)
    url = "https://www.youtube.com/watch?v=%s" % video_id
    while True:
        try:
            print("Attaching to live chat: %s" % url, flush=True)
            chat = ChatDownloader().get_chat(url, message_groups=["messages"])
            for item in chat:
                try:
                    if item.get("message_type") != "text_message":
                        continue
                    name = (item.get("author") or {}).get("name", "").strip()
                    if not name or len(name) > 40:
                        continue
                    with pool_lock:
                        if name not in seen:
                            seen.add(name)
                            pool.append(name)
                            print("New chatter collected: %s (pool=%d)"
                                  % (name, len(pool)), flush=True)
                except Exception:
                    continue
        except Exception as e:
            print("chat connection dropped (%s) - retrying in 10s" % e, flush=True)
            time.sleep(10)


def next_name():
    with pool_lock:
        if pool:
            i = random.randrange(len(pool))
            return pool.pop(i)
    return None


def main():
    if len(sys.argv) < 3:
        print("usage: chat_names.py <CHANNEL_ID> <WORKDIR>")
        return 1
    channel_id, workdir = sys.argv[1], sys.argv[2]
    os.makedirs(workdir, exist_ok=True)
    write_file(workdir, "typed.txt", "")
    write_file(workdir, "msgs.txt", "")
    write_file(workdir, "count.txt", "0")

    t = threading.Thread(target=chat_collector, args=(channel_id,), daemon=True)
    t.start()

    shown = deque(maxlen=7)
    count = 0
    cta_i = 0
    t0 = time.time()
    current_text = ""
    current_is_name = False
    posted_this_cycle = False
    last_typed = None

    while True:
        elapsed = time.time() - t0
        cycle_no = int(elapsed // CYCLE)
        phase = elapsed % CYCLE

        # start of a new cycle: pick what to type
        if phase < 0.15 and (posted_this_cycle or current_text == ""):
            name = next_name()
            if name:
                current_text, current_is_name = name, True
            else:
                current_text = CTA_LINES[cta_i % len(CTA_LINES)]
                cta_i += 1
                current_is_name = False
            posted_this_cycle = False

        if phase <= TYPE_END:
            n = int((phase / 3.0) * len(current_text)) if current_text else 0
            typed = current_text[:max(0, min(n, len(current_text)))]
            if typed != last_typed:
                write_file(workdir, "typed.txt", typed)
                last_typed = typed
        else:
            if last_typed != "":
                write_file(workdir, "typed.txt", "")
                last_typed = ""
            if phase >= POST_AT and not posted_this_cycle and current_is_name:
                suffix = SUFFIXES[count % len(SUFFIXES)]
                shown.append("* %s - %s" % (current_text, suffix))
                count += 1
                write_file(workdir, "msgs.txt", "\n".join(shown))
                write_file(workdir, "count.txt", str(count))
                print("Posted to panel: %s (total %d)" % (current_text, count),
                      flush=True)
                posted_this_cycle = True

        time.sleep(0.12)


if __name__ == "__main__":
    sys.exit(main())
