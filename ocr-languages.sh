#!/bin/bash
set -euo pipefail
umask 077
base="${HOUSEFILE_HOME:-$HOME/.housefile}"
mkdir -p "$base/tessdata"
cd "$base/tessdata"
while read -r lang digest; do
  curl --fail --show-error --silent --max-time 60 "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/$lang.traineddata" -o "$lang.part"
  printf '%s  %s\n' "$digest" "$lang.part" | shasum -a 256 -c -
  mv "$lang.part" "$lang.traineddata"
done <<'LANGUAGES'
eng 7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2
deu 19d219bbb6672c869d20a9636c6816a81eb9a71796cb93ebe0cb1530e2cdb22d
fra ced037562e8c80c13122dece28dd477d399af80911a28791a66a63ac1e3445ca
ita b8f89e1e785118dac4d51ae042c029a64edb5c3ee42ef73027a6d412748d8827
LANGUAGES
echo "Restart Housefile with the launcher to use these OCR languages."
