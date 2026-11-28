#!/bin/sh
# YT Server Stream - optional image intro (default 5 min), then ONE video, once, then idle.
# Env vars (set in Altare):
#   STREAM_KEY     (required) your YouTube stream key - keep secret
#   VIDEO_URL      direct-download link to the video file
#   IMAGE_URL      (optional) direct-download link to an intro image
#   IMAGE_MINUTES  (optional) how long the image shows, default 5
#   FORCE=1        (optional) stream the same content again

DATA=/data
mkdir -p "$DATA/www"
STATUS="$DATA/www/index.html"
VIDEO="$DATA/video.mp4"
IMAGE="$DATA/image.jpg"
INTRO="$DATA/intro.mp4"
LIST="$DATA/list.txt"
IMAGE_MINUTES="${IMAGE_MINUTES:-5}"

idle() { while true; do sleep 3600; done; }

say() {
  echo "[yt-stream] $1"
  printf '<html><body style="font-family:sans-serif"><h3>YT Server Stream</h3><p>%s</p></body></html>' "$1" > "$STATUS"
}

# Tiny status page so the app has a live port (5678) on Altare.
httpd -p 5678 -h "$DATA/www" 2>/dev/null &

# DNS safety net: some hosts hand the container no working resolver
# (curl error 6, "Could not resolve host"). Make sure public DNS
# servers are always available as a fallback.
if ! grep -q '1\.1\.1\.1' /etc/resolv.conf 2>/dev/null; then
  printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n' >> /etc/resolv.conf 2>/dev/null || true
  echo "[yt-stream] Added public DNS fallback servers (1.1.1.1, 8.8.8.8)"
fi

if [ -z "${STREAM_KEY:-}" ]; then
  say "STREAM_KEY is not set. Add it in Altare env vars, then restart the app."
  idle
fi

fetch() { # $1=url $2=destfile $3=hashfile -> downloads only if the URL changed
  H=$(printf '%s' "$1" | md5sum | cut -d' ' -f1)
  OLD=""
  [ -f "$3" ] && OLD=$(cat "$3")
  if [ ! -f "$2" ] || [ "$OLD" != "$H" ]; then
    if curl -L --fail -o "$2.tmp" "$1"; then
      mv "$2.tmp" "$2"
      printf '%s' "$H" > "$3"
      return 0
    fi
    return 1
  fi
  return 0
}

# --- Get the video ---
if [ -n "${VIDEO_URL:-}" ]; then
  say "Checking video..."
  if ! fetch "$VIDEO_URL" "$VIDEO" "$DATA/.videohash"; then
    say "Video download FAILED. Check VIDEO_URL is a direct-download link."
    idle
  fi
fi
if [ ! -f "$VIDEO" ]; then
  say "No video found. Set VIDEO_URL in Altare env vars, then restart the app."
  idle
fi

# --- Get the intro image (optional) ---
HAVE_IMAGE=0
if [ -n "${IMAGE_URL:-}" ]; then
  say "Checking intro image..."
  if fetch "$IMAGE_URL" "$IMAGE" "$DATA/.imghash"; then
    HAVE_IMAGE=1
  else
    say "Image download failed - continuing without the intro image."
  fi
fi

# Combo guard: never stream the same video+image combo twice by accident.
COMBO=$(cat "$DATA/.videohash" "$DATA/.imghash" 2>/dev/null; printf '%s' "$IMAGE_MINUTES")
COMBO=$(printf '%s' "$COMBO" | md5sum | cut -d' ' -f1)
if [ -f "$DATA/.streamed" ] && [ "$(cat "$DATA/.streamed")" = "$COMBO" ] && [ "${FORCE:-}" != "1" ]; then
  say "This content was already streamed once. For a new stream: change VIDEO_URL or IMAGE_URL, or set FORCE=1."
  idle
fi

# --- Build the playlist ---
: > "$LIST"
if [ "$HAVE_IMAGE" = "1" ]; then
  OLDINTRO=""
  [ -f "$DATA/.introhash" ] && OLDINTRO=$(cat "$DATA/.introhash")
  if [ ! -f "$INTRO" ] || [ "$OLDINTRO" != "$COMBO" ]; then
    say "Preparing the image intro (${IMAGE_MINUTES} min)..."
    W=$(ffprobe -v error -select_streams v:0 -show_entries stream=width -of csv=p=0 "$VIDEO")
    H=$(ffprobe -v error -select_streams v:0 -show_entries stream=height -of csv=p=0 "$VIDEO")
    FR=$(ffprobe -v error -select_streams v:0 -show_entries stream=avg_frame_rate -of csv=p=0 "$VIDEO")
    FPS=$(printf '%s' "$FR" | awk -F/ '{if ($2 > 0) printf "%d", $1/$2; else print 30}')
    [ -z "$W" ] && W=1080
    [ -z "$H" ] && H=1920
    [ -z "$FPS" ] && FPS=30
    AR=$(ffprobe -v error -select_streams a:0 -show_entries stream=sample_rate -of csv=p=0 "$VIDEO")
    [ -z "$AR" ] && AR=44100
    ffmpeg -y -loop 1 -i "$IMAGE" -f lavfi -i "anullsrc=r=${AR}:cl=stereo" \
      -t $((IMAGE_MINUTES * 60)) \
      -vf "scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,fps=${FPS},format=yuv420p" \
      -c:v libx264 -preset veryfast -b:v 4500k -maxrate 4500k -bufsize 9000k \
      -c:a aac -b:a 128k -shortest "$INTRO"
    if [ -f "$INTRO" ]; then
      printf '%s' "$COMBO" > "$DATA/.introhash"
    else
      say "Intro build failed - streaming the video only."
      HAVE_IMAGE=0
    fi
  fi
fi
if [ "$HAVE_IMAGE" = "1" ]; then
  printf "file '%s'\n" "$INTRO" >> "$LIST"
fi
printf "file '%s'\n" "$VIDEO" >> "$LIST"

# --- Go live ---
if [ "$HAVE_IMAGE" = "1" ]; then
  say "LIVE - image intro for ${IMAGE_MINUTES} min, then the video..."
else
  say "LIVE - streaming to YouTube now..."
fi
ffmpeg -re -f concat -safe 0 -i "$LIST" -c copy -f flv "rtmps://a.rtmps.youtube.com/live2/$STREAM_KEY"
if [ $? -ne 0 ]; then
  say "Stream-copy failed. Retrying with the video only, re-encoded..."
  ffmpeg -re -i "$VIDEO" -c:v libx264 -preset veryfast -b:v 4500k -maxrate 4500k -bufsize 9000k -pix_fmt yuv420p -c:a aac -b:a 128k -f flv "rtmps://a.rtmps.youtube.com/live2/$STREAM_KEY"
fi

printf '%s' "$COMBO" > "$DATA/.streamed"
say "Stream finished."
idle
