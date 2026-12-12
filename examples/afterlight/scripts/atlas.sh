#!/bin/sh
# Make a single playback clock for four already aligned videos. Only the
# first audio track is retained. Use a new output path outside the repository.
set -eu
if [ "$#" != 5 ]; then
  echo 'Usage: sh scripts/atlas.sh front.mp4 right.mp4 rear.mp4 left.mp4 output.mp4' >&2
  exit 2
fi
ffmpeg -nostdin -v warning -n \
  -i "$1" -i "$2" -i "$3" -i "$4" \
  -filter_complex '
    [0:v]fps=30:start_time=0,scale=960:750[a];
    [1:v]fps=30:start_time=0,scale=960:750[b];
    [2:v]fps=30:start_time=0,scale=960:750[c];
    [3:v]fps=30:start_time=0,scale=960:750[d];
    [a][b][c][d]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0:shortest=1[v]' \
  -map '[v]' -map '0:a:0?' -map_metadata -1 -map_chapters -1 \
  -c:v libx264 -preset veryfast -crf 21 -pix_fmt yuv420p -g 30 \
  -c:a aac -b:a 160k -movflags +faststart "$5"
