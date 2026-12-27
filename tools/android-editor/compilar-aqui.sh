#!/usr/bin/env bash
#
# El APK, compilado en este Windows en vez de en la nube.
#
# Durante meses esto se hizo sólo en GitHub Actions porque Gradle no arrancaba
# aquí: Pipe.open() y Selector.open() fallaban con "Unable to establish loopback
# connection". La causa no era el Java, era la carpeta. Desde JDK 17 la tubería
# se hace con un socket de dominio Unix cuyo nombre sale de %TEMP%, y en el árbol
# de AppData de esta máquina el connect de AF_UNIX devuelve EINVAL. Apuntando
# TEMP a una carpeta de fuera, Gradle funciona. Está contado entero en
# docs/android-port-qa.md, "El APK se puede compilar aquí".
#
# Uso:   bash tools/android-editor/compilar-aqui.sh
#
# Variables que se pueden cambiar:
#   ALMACEN   el almacén de claves con el que firmar (por defecto, el estable
#             de Release-betas/firma). Tiene que llevar el alias
#             androiddebugkey y la contraseña android, que es lo que Gradle
#             busca en ~/.android/debug.keystore.
#   TEMP_OK   una carpeta donde el connect de AF_UNIX funcione.
set -eu

raiz=$(cd "$(dirname "$0")/../.." && pwd)
cd "$raiz"

ALMACEN=${ALMACEN:-"$raiz/../Release-betas/firma/scf-editor.keystore"}
# ANDROID_HOME viene con barras de Windows; en Git Bash hay que traducirlo o
# ls y find no encuentran nada.
sdk=$(cygpath -u "${ANDROID_HOME:-$HOME/Android/Sdk}" 2>/dev/null || echo "${ANDROID_HOME:-$HOME/Android/Sdk}")
TEMP_OK=${TEMP_OK:-'C:\Windows\Temp'}

echo "== 1/5  que la tubería de Java funcione con esta TEMP"
cat > "$(cygpath -u "$TEMP_OK" 2>/dev/null || echo /tmp)/TuberiaOk.java" <<'JAVA'
import java.nio.channels.*;
public class TuberiaOk { public static void main(String[] a) throws Exception {
  Pipe p = Pipe.open(); p.sink().close(); p.source().close();
  Selector s = Selector.open(); s.close();
  System.out.println("la tubería y el selector abren");
}}
JAVA
dir_tmp=$(cygpath -u "$TEMP_OK" 2>/dev/null || echo /tmp)
( cd "$dir_tmp" && TEMP="$TEMP_OK" TMP="$TEMP_OK" java TuberiaOk.java ) || {
  echo "ERROR: con TEMP=$TEMP_OK la tubería sigue sin abrir. Prueba otra carpeta" >&2
  echo "       de fuera de AppData y pásala en TEMP_OK." >&2
  exit 1
}

echo "== 2/5  la clave con la que se firma"
[ -f "$ALMACEN" ] || { echo "ERROR: no está el almacén $ALMACEN" >&2; exit 1; }
mkdir -p "$HOME/.android"
cp "$ALMACEN" "$HOME/.android/debug.keystore"
huella=$(keytool -list -v -keystore "$HOME/.android/debug.keystore" \
  -storepass android -alias androiddebugkey 2>/dev/null \
  | grep -oE "SHA256: [0-9A-F:]+" | sed "s/SHA256: //" | head -1)
[ -n "$huella" ] || { echo "ERROR: el almacén no abre con el alias androiddebugkey" >&2; exit 1; }
echo "   firmará con $huella"

echo "== 3/5  el pintor"
npm run build:android
du -sh dist-android

echo "== 4/5  el proyecto de Android y la plataforma que haya"
cd tools/android-editor
export TEMP="$TEMP_OK" TMP="$TEMP_OK" ANDROID_USER_HOME="$HOME/.android"
[ -d src-tauri/gen/android ] || npx tauri android init
app=src-tauri/gen/android/app/build.gradle.kts
pide=$(grep -oE 'compileSdk *= *[0-9]+' "$app" | grep -oE '[0-9]+' | head -1)
hay=$(ls "$sdk/platforms" 2>/dev/null \
  | grep -oE '[0-9]+$' | sort -n | tail -1)
# Los complementos de Tauri exigen 36 o más; la plantilla pide una que puede no
# estar publicada todavía. Se compila contra la más nueva que esté instalada.
if [ -n "$hay" ] && [ "$hay" != "$pide" ]; then
  echo "   la plantilla pide $pide; instalada está la $hay"
  sed -i "s/compileSdk = $pide/compileSdk = $hay/; s/targetSdk = $pide/targetSdk = $hay/" "$app"
fi
grep -nE "compileSdk|targetSdk" "$app"

echo "== 5/5  el APK"
npx tauri android build --apk --target aarch64 --debug

apk=$(find src-tauri/gen/android -name '*.apk' | head -1)
[ -n "$apk" ] || { echo "ERROR: no salió ningún APK" >&2; exit 1; }

# Con qué clave quedó firmado de verdad. Lo que se cree no cuenta. apksigner
# primero, que lee las firmas v2 y v3; keytool sólo ve la v1.
normaliza() { grep -oiE "([0-9a-f]{2}:){31}[0-9a-f]{2}|[0-9a-f]{64}" | head -1 | tr -d ":" | tr "A-F" "a-f"; }
firmador=$(find "$sdk/build-tools" \( -name apksigner -o -name apksigner.bat \) 2>/dev/null | sort | tail -1)
firmante=$("$firmador" verify --print-certs "$apk" 2>/dev/null | grep -i "SHA-256 digest" | normaliza)
esperada=$(printf %s "$huella" | normaliza)
echo
echo "APK:      $apk  ($(stat -c %s "$apk") bytes)"
echo "firmante: $firmante"
if [ "$firmante" != "$esperada" ]; then
  echo "ERROR: no quedó firmado con la clave esperada ($esperada)" >&2
  exit 1
fi
echo "         es la clave estable. Se instala encima de cualquier APK firmado igual."
