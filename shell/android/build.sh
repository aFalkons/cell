#!/bin/bash
# Compila la shell senza Gradle: aapt2 → javac → d8 → zipalign → apksigner (pochi secondi).
#   shell/android/build.sh            solo APK
#   shell/android/build.sh install    APK + installa + imposta come home (poi si collega: bun run pair)
#   shell/android/build.sh dev        come install, e carica l'interfaccia da Vite (bun run dev) col cavo
# Se esiste shell/web/dist, viene inclusa nell'APK come interfaccia di riserva.
set -euo pipefail
cd "$(dirname "$0")"

SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
BT=$SDK/build-tools/34.0.0
JAR=$SDK/platforms/android-34/android.jar
export JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@17}
export PATH=$JAVA_HOME/bin:$PATH
PKG=it.cellagent.shell
OUT=build

rm -rf "$OUT" && mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/assets"
if [ -d ../web/dist ]; then
  cp -R ../web/dist "$OUT/assets/web"
fi

"$BT/aapt2" link -o "$OUT/base.apk" -I "$JAR" --manifest AndroidManifest.xml -A "$OUT/assets"
# stubs/: classi nascoste di Android, solo per compilare (sul telefono ci sono quelle vere): non vanno nell'APK
mkdir -p "$OUT/stubs"
javac --release 17 -nowarn -classpath "$JAR" -d "$OUT/stubs" $(find stubs -name '*.java')
javac --release 17 -nowarn -classpath "$JAR:$OUT/stubs" -d "$OUT/classes" $(find src -name '*.java')
"$BT/d8" --release --min-api 34 --lib "$JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT/dex" && zip -q -u ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

# Chiave di firma locale (resta sul Mac, fuori da git)
[ -f debug.keystore ] || keytool -genkeypair -keystore debug.keystore -storepass android -keypass android \
  -alias cell -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Cell shell" >/dev/null 2>&1
"$BT/apksigner" sign --ks debug.keystore --ks-pass pass:android --out "$OUT/cell-shell.apk" "$OUT/aligned.apk"
echo "APK: shell/android/$OUT/cell-shell.apk ($(du -h "$OUT/cell-shell.apk" | cut -f1))"

if [ "${1:-}" = install ] || [ "${1:-}" = dev ]; then
  # Si riapre la shell solo se era già in primo piano: non si strappa via il telefono da quello che stai facendo
  FRONT=$(adb shell dumpsys activity activities | grep -c "topResumedActivity.*$PKG/" || true)
  adb install -r "$OUT/cell-shell.apk"
  adb shell cmd package set-home-activity "$PKG/.MainActivity"
  if [ "$1" = dev ]; then
    adb reverse tcp:5173 tcp:5173 >/dev/null
    adb shell am start -W -n "$PKG/.SetupActivity" --es dev http://localhost:5173/ --ez debug true >/dev/null
  elif [ "$FRONT" -gt 0 ]; then
    adb shell am start -W -n "$PKG/.MainActivity" >/dev/null
  fi
  echo "installata e impostata come home"
fi
