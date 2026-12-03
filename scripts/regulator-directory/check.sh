#!/bin/bash
# Usage: check.sh <key> <url> <outdir>  -> writes <outdir>/<key>.tsv: key, url tried, http code, final url, title
key="$1"; url="$2"; out="$3"
UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36"
try() {
  local u="$1" tmp="$out/$key.body"
  local res; res=$(curl -sSL --compressed -m 120 --connect-timeout 60 -A "$UA" -o "$tmp" -w "%{http_code}\t%{url_effective}" "$u" 2>/dev/null) || res="000	$u"
  local title; title=$(head -c 300000 "$tmp" 2>/dev/null | tr '\n\r' '  ' | grep -o -i '<title[^>]*>[^<]*' | head -1 | sed 's/<title[^>]*>//' | tr -s ' ' | cut -c1-120)
  rm -f "$tmp"
  printf '%s\t%s\t%s\t%s\n' "$key" "$u" "$res" "$title"
}
line=$(try "$url")
code=$(echo "$line" | cut -f3)
if [[ "$url" == http://* ]]; then
  https="https://${url#http://}"
  l2=$(try "$https"); c2=$(echo "$l2" | cut -f3)
  if [[ "$c2" =~ ^(2|3) ]]; then line="$l2"; fi
fi
echo "$line" > "$out/$key.tsv"
