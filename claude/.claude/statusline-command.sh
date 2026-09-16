#!/usr/bin/env bash
input=$(cat)
cwd=$(echo "$input" | jq -r '.workspace.current_dir // empty')
[ -z "$cwd" ] && cwd="$(pwd)"
basename_cwd=$(basename "$cwd")
five=$(echo "$input" | jq -r '.rate_limits.five_hour.used_percentage // empty')
seven=$(echo "$input" | jq -r '.rate_limits.seven_day.used_percentage // empty')

prefix="[$(whoami)@$(hostname -s) $basename_cwd]"

if [ -n "$five" ]; then
  filled=$(echo "$input" | jq -r '[(.rate_limits.five_hour.used_percentage / 10 | floor), 10] | min')
  empty=$((10 - filled))
  bar="["
  [ "$filled" -gt 0 ] && bar="${bar}$(printf '#%.0s' $(seq 1 "$filled"))"
  [ "$empty" -gt 0 ] && bar="${bar}$(printf -- '-%.0s' $(seq 1 "$empty"))"
  bar="${bar}] 5h:$(printf "%.0f" "$five")%"
  [ -n "$seven" ] && bar="${bar} 7d:$(printf "%.0f" "$seven")%"
  echo "$prefix $bar"
else
  echo "$prefix"
fi
