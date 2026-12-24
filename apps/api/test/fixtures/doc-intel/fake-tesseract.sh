#!/bin/sh
# TEST DOUBLE of the tesseract binary for integration tests: prints canned TSV for one invented English licence page. It reads no file.
case "$1" in
  --version) echo "tesseract 0.0.0-test-double"; exit 0 ;;
  --list-langs) printf 'List of available languages in "/fake" (4):\nara\neng\nfra\nspa\n'; exit 0 ;;
esac
printf 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n'
printf '1\t1\t0\t0\t0\t0\t0\t0\t1654\t1169\t-1\t\n'
n=0
emit() { # line text, one word per field
  n=$((n+1)); w=0
  for word in $1; do w=$((w+1)); printf '5\t1\t1\t1\t%s\t%s\t0\t0\t10\t10\t93.0\t%s\n' "$n" "$w" "$word"; done
}
emit "MEDICAL PRACTICE LICENCE"
emit "Full name: Daniel Hartwell"
emit "Number: ML-551259"
emit "Issue date: 2021-09-21"
emit "Expiry date: 2027-09-21"
