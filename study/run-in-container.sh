#!/bin/sh
# Runs inside study/Dockerfile: record every project, then compare the upgrades.
set -u
node /shadow-upgrade/scripts/study-collect.js /study/projects.json --work /work --out /study/cases.json "$@"
collected=$?
if [ "$collected" -ne 0 ]; then
  echo "study: no project could be recorded; see the messages above." >&2
  exit "$collected"
fi
node /shadow-upgrade/scripts/study.js /study/cases.json --out /study/results.md --json /study/results.json --cache-dir /work/.cache --not-recorded /study/not-recorded.json
