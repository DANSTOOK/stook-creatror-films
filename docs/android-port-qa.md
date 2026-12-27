# Llevar el editor a Android: estudio de viabilidad y plan de QA

**Rama:** `qa/android-port` · **Fecha:** 20 de diciembre de 2026 · **Estado:** estudio + las piezas de interfaz que no dependen de un aparato

Mide lo que hay, dice qué sobrevive a un teléfono o una tableta y qué no, y propone
un camino con su plan de pruebas. Lo único que ya está construido es lo que no
depende de tener el aparato delante: las tres clases de tamaño, el suelo táctil de
48 dp y el reordenado para teléfono (§4). El puerto en sí no se ha empezado, a
propósito. Todo
lo que afirma sobre Android está tomado de páginas oficiales, citadas al final;
donde la fuente oficial no responde, lo digo en vez de rellenarlo.

---

## 1. Lo que hay hoy, medido

| Parte | Líneas | Dónde corre | ¿Sobrevive a Android? |
|---|---:|---|---|
| Renderer (React + WebGL) | 85 508 | Chromium | **Sí**, casi entero |
| → motor (`engine/`) | 7 742 | WebGL2 + WebCodecs | Sí, con reservas de memoria |
| → efectos (`fx/`) + color | 4 323 | shaders GLSL | Sí |
| → componentes de interfaz | 35 735 | DOM | Sí, pero el **diseño** no cabe |
| Proceso principal | 12 531 | Node.js | **No**: hay que reescribirlo |
| → ffmpeg (exportar, medios) | ~2 900 | binario nativo | Reemplazo o recompilación |
| → matting (ONNX) | 1 231 | `onnxruntime-node` | Reemplazo |
| → voz (TTS) + subtítulos | 3 171 | servicios + binarios | Depende del proveedor |
| → Directo (RTMP) | 278 | ffmpeg | Reemplazo |
| **Superficie IPC** | **166 canales** | `contextBridge` | Cada uno hay que reimplementarlo |

**El dato que manda: 85 % del código es la página; el 12 % restante es todo lo
que Android no tiene.** No es un puerto de la interfaz, es una reescritura de la
capa nativa con la interfaz intacta.

### Lo que ya está a favor

- **El toque ya funciona.** `tests/ui/touch.mjs` prueba seis gestos reales en la
  línea de tiempo y el visor: tocar para seleccionar, arrastrar un clip, deslizar,
  pellizcar para acercar, mantener para el menú, arrastrar un título. La entrada
  está escrita con **Pointer Events** (43 `onPointerDown`, 26 `onPointerMove`), no
  con eventos de ratón — justo lo que hay que tener.
- **El motor es WebGL2 puro** (6 shaders, un solo paso de color) y el
  exportador ya tiene una ruta **WebCodecs** que codifica en la GPU sin sacar
  píxeles del dispositivo.
- **Sin módulos nativos en el renderer.** `gl-matrix`, `twgl.js`, `tone`, `zustand`:
  todo JavaScript.

### Lo que está en contra

- **Electron no corre en Android.** No existe, no está planeado, no hay atajo.
- **Diseño pensado para escritorio:** ventana mínima **1024×640**, cuatro paneles
  redimensionables a la vez, 260 px de medios + 300 px de inspector + 300 px de
  línea de tiempo. `layoutSizes.ts` sí adapta — estrecha los paneles por debajo de
  1440 px, los pliega bajo 1280 y acorta la línea de tiempo en una ventana de menos
  de 900 px de alto — pero **esos cortes se detienen en el mínimo de 1024**, porque
  debajo nunca hubo nada que mostrar. Una tableta o un teléfono van por debajo.
- **ffmpeg como proceso hijo** en 32 archivos del proceso principal.

---

## 2. Cómo se hace el puerto: tres caminos

### A. Tauri 2 — recomendado

Tauri 2 sí tiene Android. La página oficial pide Android Studio, el SDK
Platform, Platform-Tools, **NDK (Side by side)**, Build-Tools y las Command-line
Tools, con `JAVA_HOME`, `ANDROID_HOME` y `NDK_HOME`, y cuatro objetivos de Rust:

```
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

La página **no fija** una versión mínima de Android ni de NDK — hay que
comprobarlo en el proyecto real.

#### Lo que cuesta montar la cadena, medido en esta máquina (20 dic 2026)

La página oficial lista los pasos pero no avisa de dos cosas que costaron tiempo.
Van aquí para que la próxima vez no las cueste:

| Pieza | De dónde | Tamaño |
|---|---|---:|
| JDK 17 (Microsoft OpenJDK) | winget `Microsoft.OpenJDK.17` | ~180 MB |
| Rust + 4 objetivos de Android | winget `Rustlang.Rustup` | ~1 GB |
| Herramientas de línea de comandos | `dl.google.com/android/repository` | 143 MB |
| platform-tools, android-35, build-tools 35, **NDK 27.2** | sdkmanager | ~2,5 GB |

Unos **4 GB**, no los 10 que supuse: **no hace falta Android Studio**, solo las
herramientas de línea de comandos.

**Primer tropiezo: el `sdkmanager` nuevo no funciona aquí.** Desde la versión
16111833 es un envoltorio de un "Android CLI" nuevo que usa el cliente HTTP de
Java, y ese abre un socket de bucle local para su selector. En esta máquina eso
falla (`UnixDomainSockets.connect0 → Invalid argument`) y con ello **todo** lo de
red. No es el sandbox: falla igual sin él. La salida es bajar
`commandlinetools-win-13114758_latest.zip`, la última con el `sdkmanager`
clásico, que descarga sin bucle local.

**Segundo tropiezo: Rust en Windows no enlaza de fábrica.** Su objetivo por
defecto es `x86_64-pc-windows-msvc`, que pide el `link.exe` de Visual Studio —
unos 7 GB de Build Tools. No hace falta: con la cadena **GNU**
(`rustup default stable-x86_64-pc-windows-gnu`, ~300 MB) trae su propio
enlazador, y al APK no le afecta, porque los objetivos de Android enlazan con el
del NDK y no con el del anfitrión. Solo los scripts de compilación y las macros
se compilan para el anfitrión.

Sobre el motor web, Tauri es explícito: *«Tauri uses the system Android WebView,
which is based on Chromium. Tauri does not bundle a WebView with your app, so the
runtime version depends on the device's currently selected WebView provider.»*

**Eso es lo importante y es un riesgo real:** el motor que ejecuta tu editor no lo
eliges tú, lo elige el teléfono. En la práctica WebView es un componente
actualizable del sistema, así que en un móvil con Play Services al día será
Chromium reciente; en uno sin ellos, no.

A favor: el proceso principal se reescribe en **Rust**, que compila para
`aarch64` y puede llamar a las API de Android por JNI — justo lo que hace falta
para MediaCodec. El binario resultante es una fracción del de Electron.

### B. Capacitor

API 26+ (Android 8 o posterior). Cita oficial: *«Capacitor requires an Android
WebView with Chrome version 60 or later. On Android 8-9, Google Chrome provides
the WebView. On Android 10+ Capacitor uses the Android System WebView.»*

Más fácil de arrancar que Tauri, pero el "backend" son plugins Java/Kotlin y hay
que escribir uno por cada cosa nativa. Con **166 canales IPC**, eso es mucho
plugin. Y Chrome 60 como suelo es demasiado viejo para WebCodecs.

### C. PWA

Cero capa nativa, pero también cero MediaCodec, cero sistema de archivos de
verdad y cero exportación seria. Sirve de demostración, no de editor.

**Decisión propuesta: Tauri 2.** Rust por JNI es el único camino a MediaCodec sin
escribir un plugin por función.

---

## 3. Renderización y CPU de teléfono: lo que de verdad cambia

### 3.1 Exportar: ffmpeg.wasm **no**, MediaCodec **sí**

El comentario que ya está en `EncoderPipeline.ts` acertó en escritorio y acierta
más aquí: ffmpeg.wasm *«costaría un orden de magnitud en rendimiento»*. La propia
documentación de ffmpeg.wasm lo admite: incluso la versión multihilo es
«significativamente más lenta» que nativo, y los hilos exigen `SharedArrayBuffer`
con aislamiento de origen. Un transcode de 1080p medido en un i5 de 11.ª
generación: **5,2 s nativo frente a 60,4 s en WASM multihilo** — y eso en un
escritorio, con ventilador.

Lo que Android **sí garantiza** (tabla oficial de formatos):

| Códec | Decodificador | Codificador |
|---|---|---|
| H.264 Baseline | siempre | Android 3.0+ |
| H.264 Main | siempre | Android 6.0+ (*«decoder required, encoder recommended»*) |
| HEVC | Android 5.0+ | **no garantizado** |
| VP8 | Android 2.3.3+ | Android 4.3+ |
| VP9 | Android 4.4+ | **no garantizado** |
| AV1 | Android 10+ | Android 14+ (obligatorio desde 14) |
| APV | Android 16+ | Android 16+ (obligatorio desde 16) |

**Conclusión de entrega: H.264 Main es el único objetivo seguro.** HEVC y VP9 se
ofrecen solo si `MediaCodecList.findDecoderForFormat` los encuentra — la propia
documentación de `MediaCodec` recomienda preguntar antes en vez de suponer.

Dos avisos de la documentación oficial de `MediaCodec` que afectan al diseño:

- *«you should use a Surface for raw video data to improve codec performance»* —
  el compositor debería escribir en el `Surface` del codificador, **sin
  `readPixels`**. Hoy la ruta en crudo lee de vuelta la GPU y manda ~33 MB por
  segundo de 4K por IPC; en un móvil eso es inviable.
- *«holding onto input and/or output buffers may stall the codec, and this
  behavior is device dependent»* — el bucle de exportación tiene que soltar cada
  búfer de inmediato. Y en modo asíncrono, que es el preferido desde Lollipop.
- Desde Android 12 los codificadores imponen **un suelo mínimo de calidad** en VBR
  entre 320×240 y 1920×1080: un bitrate muy bajo puede no obedecerse.

### 3.2 WebCodecs: puede valer, pero hay que medirlo

Chrome escoge hardware por defecto y **cae a software en silencio** si no lo
encuentra; con `prefer-hardware` lo trata como requisito. En un teléfono, caer a
software no es "más lento": es la batería y el calor. Por eso la ruta de
exportación debe **exigir** hardware y, si no lo hay, bajar la resolución en vez
de codificar por software.

No encontré fuente oficial que diga qué códecs enruta Chrome en Android a
MediaCodec por WebCodecs. **Eso se mide en el dispositivo**, con
`VideoEncoder.isConfigSupported()` y `chrome://media-internals`. Es la primera
prueba que hay que hacer antes de comprometerse con nada.

### 3.3 WebGL2 y WebGPU

WebGPU llegó a Chrome en Android en **Chrome 121**, activado por defecto en
**Android 12 o posterior** y solo en GPU **Qualcomm o ARM**. No encontré fuente
oficial sobre WebGPU ni WebGL2 en **Android WebView**, que es lo que de verdad
importa para Tauri. Hay que comprobarlo en dispositivo.

**Plan: quedarse en WebGL2.** Los 6 shaders ya están escritos para él y es el
denominador común.

### 3.4 Memoria: el muro de verdad

Android *«sets a hard limit on the heap size for each app»*, y el límite varía
por dispositivo. `getMemoryClass()` devuelve megabytes: *«the baseline Android
memory class is 16 ... some devices with more memory may return 24 or even
higher»*. `largeHeap` sube ese techo, pero la documentación advierte que *«most
applications should not need this amount of memory»*.

Y la frase que decide el diseño: *«any memory an app modifies ... remains resident
in RAM and cannot be paged out»*. No hay memoria virtual que te salve.

Un solo fotograma 4K RGBA son **33 MB**. La caché de texturas de hoy está pensada
para una máquina con 16 GB. En un móvil:

- techo de **1080p** por defecto, 4K solo donde el dispositivo lo declare;
- caché de texturas dimensionada desde `getMemoryClass()`, no fija;
- descodificar a `VideoFrame` y cerrarlo en el acto, nunca acumular fotogramas;
- proxies obligatorios por encima de 1080p, no opcionales como en escritorio.

### 3.5 Calor: el límite que no se ve

Esta es la diferencia que la gente olvida. Android lo dice sin rodeos: *«Mobile
SoCs and Android have more dynamic performance behaviors than desktops and
consoles. These behaviors include thermal state management, varying CPU clocks,
and varying CPU core types.»*

Un teléfono no rinde lo mismo en el minuto 1 que en el minuto 5. Una exportación
larga se ralentiza sola. Las API oficiales (ADPF) son:

- **Thermal API** — *«Monitor the thermal state of a device so that the
  application can proactively adjust workload before it becomes unsustainable»*;
- **Fixed Performance Mode** — para medir sin que el reloj varíe: **imprescindible
  para que nuestras baterías A/B signifiquen algo**;
- **Power Efficiency Mode** (`PerformanceHintManager.Session`, Android 15).

Sin Fixed Performance Mode, cualquier comparación A/B en un teléfono mide el calor
del aparato, no el código. Esa es la regla A/B intercalada de esta casa, llevada
a Android.

---

## 4. La interfaz: qué se adapta y cómo

Los cortes oficiales de Android (window size classes) son:

| Clase | Ancho | Alto |
|---|---|---|
| Compact | < 600 dp | < 480 dp |
| Medium | 600–839 dp | 480–899 dp |
| Expanded | 840–1199 dp | ≥ 900 dp |
| Large | 1200–1599 dp | — |
| Extra-large | ≥ 1600 dp | — |

Y la regla que más va a doler: **el objetivo táctil mínimo es 48×48 dp, separado
por 8 dp**. Cita oficial: *«A touch target of 48x48dp results in a physical size
of about 9mm, regardless of screen size.»* También: *«Touch targets extend beyond
the visual bounds of an element»* — el icono puede verse de 24 dp si el área
táctil llega a 48.

Google añade que hay que *«avoid bad user experiences like compatibility modes and
letterboxing»* y soportar toda orientación y tamaño de ventana.

### Qué significa para este editor

| Clase | Dispositivo | Diseño propuesto |
|---|---|---|
| Compact (< 600 dp) | teléfono | **Un panel a la vez.** Visor arriba fijo, abajo una pestaña: Medios / Línea de tiempo / Inspector. El inspector, hoja inferior. |
| Medium (600–839) | tableta pequeña, teléfono apaisado | Visor + línea de tiempo siempre; medios e inspector en cajón. |
| Expanded (≥ 840) | tableta 10"+ | **Los cuatro paneles de hoy**, que es justo para lo que está escrito el diseño. |

El mínimo actual de ventana (1024×640) cae dentro de *Expanded*: **una tableta de
10 pulgadas apaisada ya puede con la interfaz de hoy casi sin tocarla.** Una
tableta de 10" ronda los 1280×800 dp. Ese es el primer objetivo sensato, y el más
barato con diferencia.

Un teléfono, en cambio, es rediseño de verdad: 360 dp de ancho contra 860 dp de
paneles fijos.

### Hecho ya en esta rama

Cinco piezas que no dependen de ningún aparato y que ya están escritas, probadas y
en esta misma rama:

1. **Las tres clases oficiales, en `layoutSizes.ts`.** `windowSizeClass(ancho)` con
   los cortes publicados (600 / 840) y `panelPlan(ancho)`, que dice qué paneles caben
   a la vez: los cuatro de hoy en *expanded*, los laterales sobre la imagen en
   *medium*, uno a la vez en *compact*. Una ventana sin medir cuenta como *expanded*,
   así que **en escritorio no cambia absolutamente nada**.
2. **El suelo de 48 dp, en `pointerTargets.ts`.** La zona de agarre crece solo para un
   puntero grueso (`(pointer: coarse)`, consultado en el momento del gesto, porque un
   portátil táctil cambia de uno a otro): media diana táctil (24 px) en vez de los 6 px
   dibujados — **pero nunca más de un tercio del clip**, para que el centro de un clip
   corto siga siendo agarrable. Un ratón conserva exactamente la precisión que tenía.
   Aplicado a los bordes de clip, los bordes de transición y las banderas del regla.

3. **El teléfono, de verdad en pantalla.** Bajo 600 dp el editor se reordena solo:
   la imagen arriba con una altura propia, **un** panel debajo, y abajo del todo un
   selector de tres pestañas — línea de tiempo, medios, inspector — donde llega el
   pulgar, cada una de 48 dp de alto. La altura de la imagen es una **proporción**
   (40 %) y no un número de píxeles, porque un teléfono de pie y uno de lado están
   los dos en esta clase; nunca baja de 210 px ni deja al panel de abajo menos que
   el mínimo de la línea de tiempo más la barra.
4. **Las cabeceras de pista, resueltas.** Eran el 43 % del ancho en un teléfono.
   Bajarles el número no bastaba (a 140 px cada pista de audio se leía «Audi…»
   mientras las de vídeo seguían enteras: parece un fallo, no una decisión). Lo
   que hace el sitio es **sacar los cuatro botones**: en un teléfono se van al
   menú de la pista, que abre una pulsación larga, y la cabecera se queda con el
   nombre y una marca por cada estado que esté **encendido**. La mayoría de las
   pistas no tiene ninguno, así que la mayoría de las cabeceras son solo el
   nombre, y **104 px** sostienen «Video 1» y «Audio 1» enteros. La insignia de
   pista principal pasa a ser un punto del mismo color, con el mismo texto para
   un lector de pantalla. La línea de tiempo gana **64 px de 390**: en la captura
   se ve llegar hasta 0:04 donde antes llegaba a 0:02.
5. **Todos los controles, de una sola vez.** Las tres alturas de control son
   variables CSS, así que una regla `@media (pointer: coarse)` las sube enteras:
   denso 24 → **40**, normal 28 → **44**, principal 32 → **48**. No todas llegan a
   48 a propósito: un botón denso vive en una fila que se repite —una cabecera de
   pista, una lista— de unos 44 px de alto, y un botón de 48 en una fila de 44 no
   cabe; habría que crecer también la fila y la línea de tiempo mostraría tres
   pistas. 40 es lo que cabe, y es un 67 % más de lo que había.
   Es `pointer: coarse` y no `any-pointer`, a propósito: un portátil táctil con
   ratón tiene el dedo como puntero *secundario*, y ahí el editor debe seguir
   siendo el de siempre.
   Dos cosas que no leían la variable y se arreglaron al medirlas: **32 botones**
   con su propia clase de altura (`h-6`, `h-7`) —ahora un `min-height` los
   alcanza a todos sin recorrer treinta archivos— y **el borde entre paneles**, que
   es lo mejor que salió de esta pasada: su agarradera se dibuja transparente y
   solo se colorea **al pasar el ratón por encima**, cosa que un dedo no hace
   nunca. En una tableta era una línea de 6 px invisible que había que encontrar
   por suerte. Ahora, con puntero grueso, la agarradera está siempre visible y el
   borde mide 16 px — no 48, porque un muro de 48 px entre cada par de paneles
   sería absurdo y tampoco hace falta: es un arrastre en un solo eje, y el otro
   es el alto entero de la ventana.

Probado: **17 unitarias** nuevas y, en el aparato emulado, `tests/ui/touch.mjs`
**15/15**. El paso 7 comprueba que **20 px por dentro del final de un clip, un dedo
lo recorta en vez de moverlo** (300 → 230 fotogramas, el inicio intacto), donde un
ratón a esa distancia seguiría agarrando el cuerpo. El paso 8 encoge la ventana a
**390×844** — el mínimo de 1024 hay que levantarlo primero — y comprueba el orden
de los tres bloques, los 48 px de cada pestaña, que tocar «Inspector» cambia el
panel **sin tocar la imagen**, y que al volver a ensanchar la ventana el editor de
siempre vuelve entero. Las baterías de ratón siguen pasando (`transitions-f4`
35/35, `workspaces` 5/5, `track-rows` 10/10).

### Lo que quedaba de interfaz, y lo que apareció al comprobarlo

De los tres puntos que este documento apuntaba como pendientes, dos ya estaban
hechos y el tercero se mantiene. Lo que sí salió de ir a mirarlos uno por uno
fueron **dos fallos de verdad**, los dos de la misma familia: una pieza que solo
se ve al pasar el ratón por encima, cosa que un dedo no hace nunca.

1. **El menú de la aplicación ya es un menú en la página**, y esto corrige lo
   que este documento decía antes. `appMenu.ts` construye el modelo, pero la
   barra de título lo dibuja con el mismo componente que los menús contextuales
   (`TitleBar.tsx` → `ContextMenu`), no con una barra nativa. Lo único que
   cambiaría en Android es de dónde sale el modelo, no cómo se pinta.

   Y abrir un submenú **ya funciona con el dedo**: el `onClick` lo abre, el
   hover solo lo adelanta. Pero al mirarlo apareció un fallo de verdad, y uno
   que creó el trabajo táctil de esta misma rama: el panel del menú no tenía
   altura máxima, y la única lógica de borde era voltearlo sobre el cursor, que
   cambia qué extremo se corta en vez de arreglarlo. A 28 px por ítem el menú
   mayor medía unos 492 px y cabía en los 640 de alto mínimo de la ventana; a
   44 px pasó a unos 748, así que en un teléfono apaisado dos tercios no tenían
   forma de alcanzarse. Ahora se recorta a la ventana y se desplaza. Medido en
   la aplicación real (paso 10 de `touch.mjs`): en una ventana de 380 px el
   submenú mayor, de 12 ítems, queda de 8 a 372 y hay que desplazarlo para
   llegar al final.
2. Teclado: se mantiene (teclados Bluetooth en tabletas), pero nada puede
   depender solo de él.
3. Clic derecho → mantener pulsado. **Ya está hecho** (paso 5 de `touch.mjs`).
4. **Meter un clip en la línea de tiempo: la única puerta estaba invisible.**
   Arrastrar desde el panel de medios hasta la línea de tiempo **no es un gesto
   que un dedo tenga**: el arrastrar y soltar de HTML no se dispara nunca con el
   tacto, y no hay forma de emularlo desde la página. Así que la puerta que
   queda es el botón **«+»** de la esquina de la ficha, «añadir en el cursor»… y
   ese botón se dibuja transparente y solo aparece **al pasar el ratón por
   encima**. Medido en la aplicación real con el tacto activado (paso 12 de
   `touch.mjs`): **opacidad 0** antes, **1** ahora.

   Que se pueda *pulsar* no era el problema —un botón con opacidad 0 sigue
   recibiendo el toque, y la prueba lo confirma: el clip entra igual— sino que no
   había forma de **saber que estaba ahí**. Un dedo tenía exactamente dos
   caminos, los dos a ciegas.

   La papelera que vive a su lado va en sentido contrario, y sigue lo que ya se
   hizo con las cabeceras de pista: **se sale de la esquina y se queda en el menú
   de la pulsación larga**, donde ya estaba y además marcada como destructiva.
   `removeAsset` es un `set` pelado, **sin ningún deshacer**: 40 px de papelera
   pegados a la única puerta de entrada son un clip perdido por un pulgar gordo.
   El menú de la pulsación larga, por cierto, es más completo que la esquina:
   añadir en el cursor, añadir al final, añadir en pista nueva, mover a una
   carpeta y quitar.

   Nada de esto cambia en el escritorio: la regla vive dentro de
   `@media (pointer: coarse)`, y en este portátil esa consulta solo da verdadero
   cuando la prueba enciende la emulación táctil.

---

## 5. Lo que no viaja

| Función | Por qué | Qué hacer |
|---|---|---|
| **Directo / RTMP** | ffmpeg + sockets en el principal | Rust + MediaCodec, o dejarlo fuera de la v1 |
| **Recorte de fondo (ONNX)** | `onnxruntime-node` no tiene Android | ONNX Runtime Mobile con NNAPI, o quitarlo |
| **Segundo monitor** | Android no tiene ventanas sueltas así | Quitar; usar pantalla completa |
| **Aceleración NVENC/QSV** | API de escritorio | MediaCodec |
| **Diálogos de archivo** | `dialog.showOpenDialog` | Storage Access Framework |
| **Captura de pantalla** | API de escritorio | MediaProjection |
| **Plantillas / proyectos** | rutas de archivo | Almacenamiento con alcance (scoped storage) |

---

## 6. Plan de QA

### Fase 0 — Medir antes de prometer (1 semana, sin escribir puerto)

**La sonda ya está escrita:** `tools/android-probe/index.html`. Una sola página
que contesta 0.1 a 0.6 y no envía nada a ninguna parte; el resultado se copia al
portapapeles con el botón del final.

Se usa de dos maneras, y conviene las dos:

- **En el Chrome del teléfono**, abriendo la página. No instala nada.
- **Como APK**, que es lo que de verdad hace falta: mide el **WebView del
  sistema**, no Chrome. Son motores distintos y la diferencia importa
  justo donde más (0.3, el codificador por hardware). Esto también contesta
  la pregunta de si el puerto Tauri 2 compila, que hasta ahora era teoría.

El APK sale de `tools/android-probe/src-tauri`, un proyecto Tauri 2 de verdad:

```
cd tools/android-probe
npm install
npx tauri android init     # genera el proyecto Gradle (no se versiona)
npx tauri android build --apk --target aarch64 --debug
```

El `--target aarch64` no es un detalle: sin él sale **un** APK universal con
las cuatro arquitecturas dentro, y pesaba **442 MB** para una página que mide el
aparato. Y el `.so` de depuración nunca se limpia solo. Medido con el
`llvm-strip` del propio NDK sobre la librería que salió de aquí:

| | Tamaño |
|---|---:|
| sin tocar | 122,0 MB |
| `--strip-debug` | 21,3 MB |
| strip completo | 12,2 MB |

El perfil quita la información de depuración pero **no** los símbolos: si la
sonda se cae en el aparato de alguien, los nombres de función son justo lo que
hace falta, y los 9 MB que cuestan valen eso.

Las dos cosas juntas: **442,2 MB → 28,6 MB**, quince veces menos. El archivo se
sigue llamando `app-universal-debug.apk` porque Gradle conserva ese nombre de
variante, pero ya solo lleva arm64 dentro; los 28,6 MB lo demuestran.

#### Dónde está el APK

<https://github.com/DANSTOOK/stook-creatror-films/releases/tag/sonda-v2>

(La `sonda-v1` sigue publicada: es la que dio la medición de abajo. La `v2` mide
el minuto sola y respeta las barras del sistema.)

El artefacto de una ejecución **no servía**: solo lo descarga quien tenga sesión
en GitHub y caduca a los 90 días, así que la sonda no llegaba al aparato que
existe para medir. Empujar una etiqueta `sonda-v*` publica el APK, y lo hace
llamando al **mismo flujo** que usa la rama (`android-probe-release.yml` →
`android-probe.yml` con `workflow_call`): no hay dos recetas que puedan
separarse con el tiempo, y lo publicado es lo que se probó. Lo sube el token de
Actions, no una credencial de nadie.

Comprobado contra la API pública y sin sesión ninguna, las dos: el adjunto se
llama `sonda-scf-arm64-depuracion.apk` y el enlace de descarga responde **200**
con el tipo `application/vnd.android.package-archive`. La `v1` pesa **30 038 015
bytes** y la `v2` **30 038 783**, los mismos números que da la API. Que esta
diga `target_commitish: main` es solo su campo por defecto, no dónde está el
código: las etiquetas apuntan a `qa/android-port`.

Va marcada como **prelanzamiento** a propósito, y la primera línea de las notas
dice que no es el editor: está firmada con la clave de depuración de Android.
Para instalarla hay que permitir orígenes desconocidos, porque no viene de la
tienda.

Dos detalles de la configuración que cuestan un intento si no se ven:
`identifier` no puede quedarse en `com.tauri.dev` (Tauri lo rechaza), y
`frontendDist` no puede apuntar a la carpeta del proyecto, o `node_modules`
entero acaba dentro del APK; por eso `copy-page.mjs` copia la página a
`dist/` y el paquete contiene solo eso.

Y uno de Git Bash, que me costó una compilación entera: un `PATH` con rutas
`C:/...` separadas por `:` se rompe, porque `C:` se lee como separador.

**Pero el APK no se compila en este PC, y no por falta de herramientas.** Gradle
no puede arrancar aquí: su demonio se levanta, escucha en `localhost` y el
cliente nunca llega a conectarse. La causa, medida y no supuesta, es que el
`PipeImpl` del Java de esta máquina no abre la tubería que necesita **cualquier
selector NIO**:

| Prueba | Resultado |
|---|---|
| `Socket` clásico sobre bucle local | funciona |
| `SocketChannel` NIO sobre bucle local | funciona |
| AF_UNIX suelto, en la carpeta del usuario | funciona |
| `Selector.open()` | **falla** |

Falla con los dos proveedores (`WEPollSelectorProvider` y el clásico de
Windows) y apuntando el directorio temporal a tres sitios distintos. No es el
cortafuegos —está apagado y no hay reglas para Java— ni el sandbox: falla igual
desactivándolo. Y es la **misma** causa que tumbó al `sdkmanager` nuevo: un solo
fallo explicaba los dos síntomas.

Eso deja una pescadilla que se muerde la cola: el `sdkmanager` clásico es el
único que funciona aquí, y **no puede instalar `platforms;android-37`**, que es
justo la que pide la plantilla de Tauri. Su esquema de repositorio es anterior a
esa plataforma.

Por eso el APK sale de `.github/workflows/android-probe.yml`, en un runner de
Ubuntu, donde nada de esto pasa y el SDK ya viene puesto.

#### Tres intentos hasta el APK, y por qué importan

1. **La #1 falló con "exit code 1" y nada más.** El log completo de una
   ejecución solo se descarga con autenticación, así que desde fuera no había
   forma de leer la causa. Se arregló haciendo que el propio paso publique las
   líneas de error como **anotaciones**, que sí son públicas. Un cambio solo, sin
   arreglar nada a la vez, para que la siguiente diera la causa de verdad en vez
   de confirmar una corazonada.
2. **La #2 la dio:** `npm error Missing script: "tauri"`. El proyecto Gradle
   generado **llama de vuelta al CLI** — su `BuildTask.kt` ejecuta
   `npm run -- tauri android android-studio-script` — y `tauri android init`
   eligió npm porque así se invocó el CLI. Ese script no es un atajo cómodo: sin
   él no hay APK.
3. **Y de paso, leyendo el proyecto generado en vez de esperar a que fallara:**
   pide `compileSdk = 37` y el flujo instalaba la 35. Ahora el paso **lee** la
   versión del propio proyecto, porque un 37 escrito a mano se queda viejo en
   silencio, que es exactamente como llegó ahí el 35.

Una cosa más de la #2, pequeña pero que engaña: "thiserror" contiene "error", y
nueve de las diez anotaciones fueron líneas de avance de `cargo`. El filtro
ahora las excluye.

Sabe cuándo **no** puede fiarse de sí misma: si la pestaña pasa a segundo plano o
se apaga la pantalla, el navegador deja de dibujar, y entonces dice que la medida
no cuenta en vez de dar 0,3 fps por bueno. (Comprobado: 180 fps con la página a
la vista, 0,3 con ella oculta.)

Una página de prueba, servida a un teléfono y a una tableta reales, que conteste:

| # | Pregunta | Cómo | Criterio |
|---|---|---|---|
| 0.1 | ¿Hay WebGL2 en el WebView del aparato? | `getContext('webgl2')` + `MAX_TEXTURE_SIZE` | ≥ 4096 |
| 0.2 | ¿Los 6 shaders compilan y dan el mismo color? | el `gradeCheck` de esta casa, en el móvil | < 1/255 de diferencia |
| 0.3 | ¿Hay `VideoEncoder` por hardware? | `isConfigSupported` con `prefer-hardware` | H.264 Main 1080p sí |
| 0.4 | ¿A cuántos fps compone 1080p? | el banco de pruebas de hoy | ≥ 24 fps |
| 0.5 | ¿Cuánto aguanta antes de calentarse? | 5 min componiendo, Thermal API | caída < 30 % |
| 0.6 | ¿Cuánta memoria hay? | `getMemoryClass()` en varios | fija el techo real |

**Si 0.3 falla, el proyecto cambia de forma**: habría que exportar por JNI a
MediaCodec desde el principio, no por WebCodecs. Por eso va primero.

#### Primera medición real (21 dic 2026)

El APK corriendo en un teléfono de verdad. **Cuatro de las seis preguntas de la
tabla ya tienen respuesta, y la que decidía la forma del proyecto sale a favor.**

La medición tal cual salió, sin tocar, queda guardada en
`docs/android-probe-runs/2026-12-21-adreno-840.json`: las siguientes se comparan
contra esta, y a mano no se puede comparar nada.

| # | Respuesta | Criterio |
|---|---|---|
| 0.1 | WebGL2 sí, Adreno 840, `MAX_TEXTURE_SIZE` **8192** | ≥ 4096 — **pasa con el doble** |
| 0.2 | compila y enlaza en **8 ms**; rojo 54 pedido, 54,54,54 obtenido | < 1/255 — **exacto, diferencia 0** |
| 0.3 | H.264 Main 1080p **y High 4K por hardware**; HEVC 1080p por hardware | H.264 Main 1080p — **pasa, y de sobra** |
| 0.4 | **120,9 fps** componiendo 1080p (363 cuadros en 3 s) | ≥ 24 — **pasa, pero ver abajo** |
| 0.5 | **0 % de caída** en dos minutos seguidos; Android declara `Thermal Status: 0` | < 30 % — **pasa, pero mide menos de lo que parece** |
| 0.6 | **10,8 GiB** de RAM real, 2995 MB de tope para el montón de JS, y **1 GiB de texturas 1080p vivas a la vez** sin un error | fija el techo real — **lo fija por abajo** |

**0.3 es la importante, y cambia el plan a mejor.** Este documento decía que si
0.3 fallaba habría que exportar por JNI a MediaCodec desde el principio. No
falla: WebCodecs entrega el codificador por hardware **desde la propia página**,
y no solo 1080p sino **H.264 High a 4K**. El camino de Rust + MediaCodec deja de
ser el plan y pasa a ser el repuesto. VP9 y AV1 solo salen por software: o no se
ofrecen, o se avisa de lo que cuestan.

**0.4 no mide lo que parece.** 120,9 fps es el techo de la pantalla, no el del
aparato: `requestAnimationFrame` va al ritmo del vsync y esta es de 120 Hz. Lo
que se aprende es «el compositor no es el cuello de botella»; cuánto margen
sobra por encima, esta prueba no puede decirlo.

Y un número del JSON que **no** hay que leer: `slices: [36,1]`. Los tramos se
cuentan de diez en diez segundos y la prueba 4 dura tres, así que 361 cuadros
divididos entre 10 dan 36,1. No es una caída de rendimiento; es un tramo
incompleto. La caída de verdad la mide la prueba 5, que es la que falta.

**0.6 no queda resuelta.** `navigator.deviceMemory` está acotada por la norma a
un máximo de 8, así que «8 GB» quiere decir «ocho o más». El muro de memoria de
§3.4 sigue sin medir.

Otras dos cosas que salieron de propina:

- **`KHR_parallel_shader_compile`: no.** Compilar un shader bloquea el hilo.
  Son 8 ms cada uno, tolerable de uno en uno, pero seis efectos compilados a la
  vez en el primer uso son 50 ms de tirón. Hay que compilarlos antes, no al
  pedirlos.
- **WebGPU está presente** en el WebView, y los búferes de color en coma
  flotante también (`EXT_color_buffer_float`), que es lo que hace falta para
  trabajar en lineal.

**Un aviso sobre lo que esto NO demuestra.** Es **un** aparato, y de los buenos:
un Adreno 840 es GPU de gama alta de 2025. Esto marca el **techo**, no el suelo.
Además el agente de usuario viene congelado —`Android 10; K; wv`, que es lo que
Chrome declara desde hace versiones para todos— así que de ahí no se lee ni la
versión real de Android ni el modelo; lo único cierto es el `wv`: es un WebView,
y su versión la actualiza el usuario por su cuenta. En un aparato de hace tres
años con el WebView sin actualizar, WebCodecs y WebGPU pueden no estar.

**Y un fallo que el JSON no puede contar, porque se ve y no se mide.** En la
captura del aparato, **las barras del sistema están encima del contenido**: el
reloj pisa el título y la barra de navegación de abajo tapa la línea del códec.
La causa, mirada en el fuente y no supuesta: la página **sí** declara
`viewport-fit=cover` —que es lo que se quiere, para que el fondo llegue a los
bordes— pero entonces el contenido hay que apartarlo a mano con
`env(safe-area-inset-*)`, y no lo hacía. Arreglado en la `sonda-v2`: el relleno
del `body` suma el inset de cada lado.

En la sonda es una molestia —los números se leen igual— pero **en el editor sería
grave**: la fila de pestañas de 48 dp del diseño de teléfono vive justo donde
está la barra de navegación, es decir, justo donde no se puede tocar. Va a la
Fase 1 como requisito, no como detalle.

#### El minuto del calor, medido por cable (21 dic 2026)

Teléfono **SM-S948B con Android 17**, conectado por USB y manejado desde el PC:
la medida se lanzó y se recogió por el DevTools del propio WebView, así que el
JSON de abajo es el que escribió la página, no una transcripción de una captura.

| | |
|---|---|
| Tramos de 10 s | **120 → 120 → 120 → 120 → 120 → 120 fps** |
| Caída del primero al último | **0 %** |
| Cuadros en el minuto | 7203 |
| Y un **segundo** minuto seguido | byte a byte **el mismo resultado** |
| Lo que declara Android al acabar | `Thermal Status: 0` — ni un escalón de estrangulamiento |

**Pero esto mide menos de lo que parece, y conviene decirlo antes que
celebrarlo.** La prueba dibuja un paso a 1080p por cuadro dentro de
`requestAnimationFrame`, que va al ritmo del vsync: el techo son los 120 Hz de
la pantalla. «120 planos» quiere decir **«no bajó nunca del techo»**, y que el
aparato ni se despeinó —lo confirma el 0 del servicio térmico, que no es una
opinión de la página sino lo que dice el propio Android—. Lo que **no** dice es
cuánto aguanta a plena carga: una exportación real no está limitada por el
vsync, y además suma decodificar y codificar encima de componer.

Así que §3.5 queda **medio contestada**: este aparato no se estrangula pronto ni
por poco, que era el miedo. Para la otra mitad hace falta una prueba que no vaya
atada al vsync —un bucle suelto, o directamente un ciclo de codificación— y eso
es trabajo de la Fase 1, no de una sonda de una página.

Las dos mediciones salieron idénticas, así que se guarda una:
`docs/android-probe-runs/2026-12-21-sm-s948b-sostenido.json`.

#### El muro de memoria, por cable y con una lección de método

`navigator.deviceMemory` dice 8 porque **la norma la topa en 8**, no porque el
aparato tenga 8. Con el cable puesto se lee lo de verdad:

| | |
|---|---|
| RAM real (`/proc/meminfo`) | **11 350 972 kB ≈ 10,8 GiB** |
| Swap (zram) | 12 GB, con ~7,3 GB libres |
| `dalvik.vm.heapgrowthlimit` / `heapsize` | 256 MB / 512 MB |
| Tope del montón de JS en el WebView | **2995 MB** |
| Texturas de 1920×1080 RGBA vivas a la vez | **128 = 1013 MiB**, sin un solo error |

**Los 256 MB de Dalvik no son el muro de este editor**, y conviene no
asustarse con ese número: acotan el montón **Java**. El motor vive en el
renderizador del WebView, cuyo propio tope de JS ya es **once veces** ese
número, y los cuadros de vídeo y las texturas son memoria nativa y de GPU, que
no pasa por ahí.

**La lección de método, que casi me cuela un número falso.** La primera versión
de la prueba creaba las texturas con `texImage2D(..., null)`: 320 texturas,
«2531 MiB», ni un error. Pero al mirar `/proc/meminfo` antes y después, la
memoria disponible del sistema se había movido **792 kB**. No había reservado
nada: con `null`, el driver **aplaza** la reserva hasta que la textura se usa.
Repetida subiendo un cuadro de verdad a cada una, la disponible cae de **3224 a
2853 MB** mientras viven y vuelve a **3977** al soltarlas. Eso sí es una
medida. Quien escriba la caché de cuadros tendrá que medirla así, o se creerá
que le caben el triple.

Y el techo de arriba **sigue sin encontrarse**: 128 texturas era un tope que
puse yo, no un fallo. Lo puse a propósito, porque pasado cierto punto Android
empieza a matar las aplicaciones de fondo del dueño del teléfono, y eso no es
un coste que deba pagar una medición. Lo que queda demostrado es el suelo:
**un gigabyte de cuadros 1080p sin comprimir cabe de sobra**, que son unos 4
segundos a 30 fps de caché sin comprimir, o muchísimo más si se guardan
comprimidos.

#### Las barras del sistema, medidas y corregidas en el aparato

El arreglo no se puede comprobar en un escritorio, donde los insets valen 0, así
que se comprobó en el teléfono: se inyectó en la página ya abierta la regla
exacta de la `sonda-v2` y se volvió a capturar la pantalla.

Lo que declara este aparato: **`safe-area-inset-top: 40px`, `bottom: 48px`**,
los lados a 0. Con la regla, el relleno del `body` pasa de `16px` a
**`56px 16px 64px`**, que es exactamente apartar la barra de estado y la de
navegación.

| Antes | Después |
|---|---|
| ![el reloj encima del contenido](android-probe-runs/2026-12-21-barras-encima.png) | ![el título ya debajo de la barra](android-probe-runs/2026-12-21-barras-corregidas.png) |

En la primera, el reloj se come la fila «Rojo sin saturación» y la barra de
navegación tapa el JSON. En la segunda, el título empieza donde tiene que
empezar.

#### Lo que salió de la Fase 0, hecho (21 dic 2026)

Tres cosas salieron de medir, y dos están hechas y probadas en esta rama.

**1. Las barras de Android, en el editor de verdad.** No solo en la sonda: la
fila de pestañas del teléfono vive justo donde Android pinta la barra de
navegación, y la barra de título justo bajo la de estado. Ahora el editor lee
cuatro variables —`--safe-top`, `--safe-bottom`, `--safe-left`,
`--safe-right`— que valen `env(safe-area-inset-*)` y **0 en cualquier ventana
de escritorio**.

Variables y no `env()` suelto a propósito: con `env()` una prueba no puede
fingir las barras, y esto había que probarlo. El paso 13 de `touch.mjs` les da
los valores **medidos en el aparato** (40 arriba, 48 abajo) y comprueba que la
fila de pestañas se aparta los 48 **sin perder los 48 dp de diana** —acaba en
790 de 844— que la barra de título crece de 44 a 84 y el botón del menú empieza
en 48, y que **con las barras a 0 nada se mueve**: 44 px y 0 de hueco, como
siempre.

**2. Los shaders, donde no hay compilación en paralelo.** El Adreno 840 **no
tiene `KHR_parallel_shader_compile`**, y eso no era un detalle: `compileNext`
pedía **seis programas por fotograma**. Con la extensión, pedirlos es gratis
—el driver compila de fondo y el fotograma solo pregunta—; sin ella, cada
pregunta es un enlace que bloquea, unos 130 ms, y seis en el mismo fotograma
son **casi un segundo con la ventana congelada** justo al abrir el panel de
transiciones. Ahora el número sale de `compileBatchSize(parallel)`: seis donde
el driver compila de fondo, **uno** donde no. Una congelación se convierte en
unos pocos fotogramas lentos.

**3. La carga suelta del vsync: no se pudo, y esto es lo que se aprendió.**
La idea era repetir el minuto de la prueba 5 sin `requestAnimationFrame`, para
medir a plena carga en vez de contra el techo de 120 Hz. Se escribió, y se tiró.

El instrumento no sirve. La forma evidente de medir trabajo terminado es
dibujar N veces y llamar a `gl.finish()`, que por norma no vuelve hasta que la
GPU ha acabado. Medido aquí: **4096 pasadas completas a 1080p en 0,5 ms**. Eso
son 17 Tpíxel/s, que no los hace ninguna GPU de este mundo. `finish()` **no
espera**, y encima nada lee el framebuffer, así que el driver puede tirar el
trabajo entero. Dos reescrituras después —primero contando envíos en ventanas
de 40 ms, luego con bloques calibrados— los tramos seguían saliendo
`16471 → 294,9 → 6050 → 6046 → 5617` y el veredicto llegó a imprimir una caída
del **−1805 %**. Un indicador que miente con aplomo es peor que no tenerlo, así
que la prueba 6 se quitó de la sonda.

Lo que haría falta es un instrumento de verdad:
`EXT_disjoint_timer_query_webgl2`, que mide tiempo de GPU en lugar de tiempo de
reloj. **Está presente en este escritorio**; en Android no se pudo comprobar
—el teléfono estaba en uso— y Chrome lo suele capar. La alternativa es medir un
ciclo de exportación real, con su decodificación y su codificación. Las dos
cosas son trabajo de la Fase 1 con el motor de verdad, no de una página suelta.

### Fase 1 — Tableta apaisada (la fruta madura)

Objetivo: tableta de 10" en *Expanded*, donde la interfaz actual casi vale.

**Y una tableta en vertical (*Medium*, 600-839 dp) no necesita nada**, cosa que
este documento daba por pendiente y no lo estaba. El editor ya pliega sus
paneles laterales por debajo de 1280 px y los abre como cajones sobre la
imagen, que es exactamente lo que pide esa clase — y con un umbral más generoso
que sus 840. Medido en la aplicación a 700 px (paso 11 de `touch.mjs`): la
imagen se lleva **640 de los 700** y **no hay ninguna columna lateral**.

Por eso se ha **borrado** `sidePanelsOverlay` del plan de paneles en vez de
implementarlo: estaba declarado y probado, pero ningún componente lo usaba, e
implementarlo habría sido un segundo mecanismo para una conducta que ya existe.
Queda `onePanelAtATime`, que sí decide algo.
Entrega: importar, cortar, color, títulos, exportar 1080p H.264.
Fuera: Directo, matting, segundo monitor.

#### El editor arranca sin proceso principal (21 dic 2026)

Lo que sigue no es un plan: está compilado, corriendo y probado en esta rama.

`npm run build:android` compila el pintor para un WebView — la configuración de
escritorio menos Electron, menos el preload, menos
`vite-plugin-electron-renderer`, de modo que un `import` de Node **falle aquí
al compilar** en vez de en el teléfono. Son **2,5 MB de JS, 725 kB comprimido**.
En el sitio de `window.filmora` va un puente (`src/android/`) que fabrica los
mismos 166 canales con un Proxy.

El Proxy no es pereza, es el instrumento. `FilmoraApi` tiene 168 miembros, y
escribirlos a mano sería escribir 168 veces la misma suposición sobre cuáles
hacen falta. Así **el editor dice él mismo** a cuáles llama, en qué orden y
cuántas veces. Y lo que dice es esto:

| | Miembros que pide | Rechazados |
|---|---:|---:|
| Pantalla de inicio, primera versión | 10 | 3 |
| Pantalla de inicio **y editor entero**, hoy | **1** | **0** |

El único que queda es `setAppearance`. Abrir un proyecto en blanco y tener
delante el visor, el transporte y la línea de tiempo con sus pistas **no cuesta
ni un canal más** que la pantalla de inicio.

**La diferencia entre las dos filas fue arreglar una pregunta mal hecha.**
`hasNativeBridge()` comprobaba que `window.filmora` existiera, que no es lo
mismo que «hay un proceso principal detrás». Con el puente puesto contestaba
que sí, y los **28** sitios que la consultan tomaban el camino nativo, que allí
no existe. Ahora contesta el propio puente — el preload dice `native: true`, el
de Android `false` — y el pintor usa los caminos de navegador que ya tenía. En
el escritorio no cambia nada: ninguna prueba fabrica un `window.filmora` falso,
así que todas siguen donde estaban.

**Y lo que de verdad decide si la Fase 1 es posible: importa vídeo.** Sin
diálogo del sistema, sin ffmpeg, sin proceso principal — el selector de
archivos del navegador, que en Android es el del sistema. Un `testsrc2` de
640×360 y 3 s entra, el WebView lo decodifica y lo mide solo (**3,0 s de 3**),
y de ahí llega a la línea de tiempo por donde llegaría un dedo, el «+» de la
ficha: **Video 1, 1 corte de 90 fotogramas**.

Eso toca el reparto de más abajo. De los 29 canales de la tubería de medios,
los de **importar** resultan no necesitar código nativo en absoluto, y de los 28
del almacenamiento, los de **elegir archivo** tampoco: el navegador los trae
puestos. Queda por medir lo mismo con **guardar** y **exportar**, que es donde
el navegador no tiene a dónde escribir — y ahí sí hará falta el SAF.

`tests/ui/android-arranque.mjs` lo mantiene honrado: sirve el empaquetado por
HTTP, lo abre en una ventana **sin preload** y comprueba las quince cosas, el
vídeo incluido. Usa Electron sólo como navegador, porque es el Chromium que hay
instalado; nada del proceso principal del editor se arranca. **15/15.**

#### Los 166 canales, contados y repartidos (21 dic 2026)

Hasta ahora este documento decía «**166 canales**, cada uno hay que
reimplementarlo», y con eso no se puede planificar nada: no dice si la Fase 1
son días o meses. Contados de verdad contra lo que la Fase 1 promete entregar
—importar, cortar, color, títulos y exportar 1080p H.264— salen tres montones
muy distintos:

| | Canales | Qué significa |
|---|---:|---|
| **Se apagan** | **83** | La Fase 1 no los promete. No hay nada que portar. |
| **Nativo de verdad** | **57** | Hacen falta y el WebView no los sustituye. |
| **Núcleo portable** | **26** | Hacen falta, pero son lógica o la carpeta privada de la app. |

**La mitad del muro no existe.** Los 83 que se apagan son Whisper (16), las
voces (12), el matting (12), YouTube (10), los proxies (6), la copia en la nube
(5), el Directo (5), grabar la pantalla (4), la fototeca (2), Lottie (2),
arrastrar desde el escritorio (2) —que en un teléfono no se puede hacer— y
siete de `media:` que son extras (detectar ritmo y escenas, guardar fotograma,
pegatina o sonido, seguir un objeto).

**Y los 57 que quedan no son 57 problemas, son dos.** Esto es lo que el recuento
de antes escondía:

| Problema | Canales | Grupos |
|---|---:|---|
| **El almacenamiento de Android (SAF)** | **28** | `dialog:` 8, `projects:` 14, `relink:` 3, `fs:` 3 |
| **La tubería de medios** | **29** | `export:` 17, `media:` 12 |
| Cualquier otra cosa | **0** | — |

Ni un solo canal nativo cae fuera de esos dos. Resolver el acceso al
almacenamiento y la tubería de medios **es** el puerto; el resto es trabajo
ordinario. Y de la tubería ya se sabe lo más caro por la Fase 0: **hay
codificador por hardware desde la propia página**, H.264 Main 1080p y High 4K,
así que lo que falta no es el códec sino escribir el archivo y mezclar.

Los 26 de núcleo son el armazón —estado del documento, apariencia,
portapapeles, menú, pantalla completa, relanzar—, el registro, las plantillas,
los picos y miniaturas de la línea de tiempo, y los dos de GPU, que en Android
se contestan con lo que haya.

El inventario entero, canal por canal, con su montón, su razón y en qué fichero
del proceso principal está registrado, queda en
`docs/android-ipc-inventory.json`. De los 166, **151 están registrados con
`ipcMain`** y los otros **15 son avisos de principal a pintor** (los de
progreso, que se mandan con un ayudante local y por eso no aparecen en una
búsqueda de `ipcMain`).

Pruebas: toda la batería de UI que ya existe, corriendo contra el WebView
(Playwright se conecta por depuración remota), más las de Fase 0 en cada
compilación.

### Fase 2 — Teléfono

El rediseño *Compact*, la auditoría de 48 dp, y las pruebas de gestos de
`touch.mjs` repetidas a 360 dp de ancho.

### Fase 3 — Lo nativo

MediaCodec por JNI, SAF, MediaProjection, ONNX móvil.

### Reglas de medición

- **A/B intercalado siempre**, como en escritorio, y además **con Fixed
  Performance Mode activado**: sin él se mide el calor, no el código.
- Tres dispositivos como mínimo: uno de gama alta reciente, uno de gama media de
  dos años, una tableta.
- Nada se da por bueno en emulador: el emulador no tiene ni el WebView ni los
  codecs ni el calor del aparato real.

---

## 7. Lo que yo haría

**Fase 0 primero, y nada más, hasta que esté medida.** Cuesta una semana y decide
si el resto del plan es de tres meses o de nueve. Las dos preguntas que lo
deciden son 0.3 (codificador por hardware desde el WebView) y 0.5 (calor).

Y si hubiera que elegir una sola cosa: **la tableta apaisada**. La interfaz ya
está escrita para ese tamaño, el toque ya funciona y probado, y el 85 % del código
viaja sin tocarlo. El teléfono es otro producto, no otra resolución.

---

## Fuentes

Páginas oficiales consultadas el 20 de diciembre de 2026:

- [Tauri 2 — Prerequisites](https://v2.tauri.app/start/prerequisites/)
- [Tauri 2 — Webview Versions](https://v2.tauri.app/reference/webview-versions/)
- [Capacitor — Android](https://capacitorjs.com/docs/android)
- [Android — Adaptive apps](https://developer.android.com/adaptive-apps)
- [Android — Window size classes](https://developer.android.com/develop/ui/compose/layouts/adaptive/window-size-classes)
- [Google — Touch target size (accesibilidad)](https://support.google.com/accessibility/android/answer/7101858)
- [Android — MediaCodec](https://developer.android.com/reference/android/media/MediaCodec)
- [Android — Supported media formats](https://developer.android.com/guide/topics/media/platform/supported-formats)
- [Android — Memory overview](https://developer.android.com/topic/performance/memory-overview)
- [Android — ActivityManager](https://developer.android.com/reference/android/app/ActivityManager)
- [Android — ADPF](https://developer.android.com/games/optimize/adpf)
- [Chrome — WebGPU en Android (Chrome 121)](https://developer.chrome.com/blog/new-in-webgpu-121)
- [Chrome — Video processing with WebCodecs](https://developer.chrome.com/docs/web-platform/best-practices/webcodecs)

No respondidas por fuente oficial, y por tanto marcadas arriba como pendientes de
medir en dispositivo: WebGPU y WebGL2 dentro de **Android WebView**; qué códecs
enruta Chrome en Android a MediaCodec a través de WebCodecs; los límites de
memoria nativa y de GPU (la documentación solo cubre el heap de Java); y la
versión mínima de Android de Tauri 2.

## Un pulgar es redondo, y un teléfono de lado es ancho (21 dic 2026)

El primer APK del editor (`editor-v1`, `editor-v2`) volvió del dispositivo con
dos quejas: botones que no reaccionan, y una disposición que sigue sin caber.
Cada una tenía una sola causa, y ninguna era la que parecía.

### Los botones sí reaccionaban: nunca se acertaba en ellos

Medidos en el teléfono, con `pointer: coarse` activo, **49 de los 58 botones en
pantalla quedaban por debajo del suelo de 48 dp en al menos un eje**. No por
descuido general: las reglas táctiles subían `min-height` y se paraban ahí, así
que los botones de icono medían **44 de alto y 28 de ancho** — unos 9 mm en una
dirección y 4,7 en la otra. Un pulgar es redondo. Apretado entre dos iconos
separados 28 px cae en el hueco o en el vecino.

El arreglo es el otro lado del suelo: `min-width` para los botones que solo
llevan un icono (los que llevan palabras ya son más anchos, así que la regla
nunca estira ninguno), más los tres que tienen altura propia y no leían la
variable: el menú de la aplicación, el nombre del proyecto y el botón de
reproducir. El nombre de la pista, que es como se renombra una pista, medía 16
px de alto en una fila de 96; ahora 32 — no los 44 completos, porque en esa
fila mandan el ojo, el altavoz y el candado.

Quedan cuatro por debajo, a propósito: el desplegable «Fit» (40 de ancho) y los
tres nombres de pista (32 de alto).

### La disposición seguía apilándose

Un teléfono de lado da **780 px de ancho y 360 de alto**. Las filas de un editor
de escritorio suman unos 170 antes de dibujar un fotograma: barra de título
sobre la barra de estado, cabecera de la imagen, transporte, pestañas. A la
imagen le quedaban **44 px**.

Los editores que viven en Android no hacen esto. KineMaster es apaisado y se
dispone como un editor de computadora; CapCut es vertical con botones grandes.
Ninguno de los dos pliega el uno dentro del otro. Así que la disposición gira
con el teléfono: `phoneSideBySide(ancho, alto)` es cierto solo en una ventana
compacta **más ancha que alta**, y entonces la imagen va **al costado** del
panel con el 56 % del ancho, no encima con una fracción del alto.

Medido a 767×360, que es el tamaño del dispositivo: **la imagen pasa de 44 px de
alto a 145**, y la línea de tiempo enseña sus tres pistas en vez de una tira
cortada.

### Lo que ensanchar destapó

La barra bajo la imagen lleva diez controles: posición, duración, cinco de
transporte, bucle, zonas seguras, forma del cuadro, resolución de reproducción y
pantalla completa. Lado a lado a tamaño de dedo son unos 450 px de fila, y un
teléfono de pie tiene 372. Cabían **solo porque medían 28 px**, que es la misma
razón por la que no se podían pulsar; ensanchados, se encimaban y la posición se
imprimía sobre el botón de reproducir.

Por debajo de 900 px de ancho la fila se queda con lo que necesita la
reproducción y suelta lo que es un ajuste: la duración (la línea de tiempo la
enseña), los dos extremos (la línea de tiempo busca), las zonas seguras, la
forma del cuadro y la resolución — las dos últimas están en Ajustes del
proyecto, a una pestaña de distancia. **El bucle se queda**: es reproducción, y
en un teléfono no hay una R que pulsar.

El nombre del proyecto, que se dibuja centrado sobre toda la barra de título,
se aparta por debajo de 900 px en vez de imprimirse encima del selector de
espacio de trabajo. Ahí tampoco hace falta: el panel de abajo lo lleva en su
propia cabecera.

### Qué no se tocó

Nada de esto llega a una ventana de escritorio: cada regla está detrás de un
puntero grueso o de un ancho que ningún escritorio tiene. 1280×800 queda igual,
control por control, verificado con captura.

**Publicado como `editor-v3`.**

## La pantalla de inicio nunca se enteró de nada (21 dic 2026)

`editor-v3` arregló el editor y el teléfono lo confirmó: de lado la imagen va
al costado de la línea de tiempo, se importa una grabación de pantalla, se
reproduce, el Inspector responde y la Biblioteca enseña su clip. Pero la
pantalla de inicio volvió igual que antes — «no es nada interactivo».

No estaba congelada. **La mayor parte no estaba en la pantalla.**

Es dos columnas dentro de un `overflow-hidden`: el formulario de proyecto
nuevo a 340 px fijos, y al lado Crear, En blanco, Abrir y los proyectos
recientes. En un escritorio las dos caben de alto y el recorte no se ve nunca.
En el teléfono sí, y es peor que un recorte: **sin nada que desplazar, lo que
no cabía simplemente no existía**. De lado el formulario se cortaba en
«Format» y el botón Crear quedaba reducido a una tira con Abrir cortado por el
borde. No había forma de llegar a ninguno de los dos.

Por debajo de 900 px de ancho o 520 de alto:

- las dos columnas se vuelven una sola que **se desplaza**, con 16 px de
  margen en vez de 40;
- **el orden se invierte**: Crear, En blanco, Abrir y los recientes arriba, los
  ajustes que usan debajo. Apilado tal como está escrito, Crear caía a 740 px
  en una columna con 316 a la vista — cuatro pantallas bajo el pliegue. El
  botón lleva su propio resumen («16:9 · 1920×1080 · 30 fps · …»), así que
  sigue diciendo qué va a crear;
- los tres botones grandes **envuelven** en vez de compartir una fila que no
  los aguanta: Crear a todo lo ancho, En blanco y Abrir debajo a medias;
- la lista de recientes deja de ser un desplazador dentro del desplazador —
  eran 256 px de hueco vacío y una trampa para el dedo;
- los cinco chips del kit suben de 28 px al suelo táctil.

Escritorio a 1280×800: las dos columnas, intactas.

### Y los paneles de dentro, medidos uno por uno

«En algunos menús mejoró pero aún le falta mucho.» Medido en los tres paneles
que abren las pestañas, a 767×360:

- **Inspector**: los tres desplegables de Ajustes del proyecto — forma, tamaño
  y fotogramas por segundo — medían **24 px de alto**. La causa es la misma
  clase de siempre vista por el otro lado: `--control-h-dense` sube a 40 con el
  puntero grueso, pero `h-control-dense` es una clase de Tailwind con **24
  escrito dentro**, así que todo lo que la lleva se quedaba en 24 dijera lo que
  dijera la variable. Eso es casi todo el Inspector: posición, escala, cada
  número de cada panel. Un suelo sobre la clase los alcanza a todos.
- **El interruptor** (fondo transparente) medía 26×16: 7 mm por 4. Está
  dibujado, no compuesto — el pulgar es un degradado radial en el fondo — así
  que crecerlo es crecer el dibujo con él: la pista, la celda del pulgar, su
  radio y lo que recorre al encenderse. Ahora 48×28, que es lo que Material le
  da a un interruptor en un teléfono.
- **Biblioteca**: 15 controles, ninguno por debajo del suelo. Nada que hacer.
- **Línea de tiempo**: limpia salvo los nombres de pista, ya subidos a 32.

## El salto grande: arrancar, guardar y exportar (21 dic 2026)

Cuatro cosas que no eran cuatro problemas sueltos, sino el mismo malentendido
repetido: el editor preguntaba «¿hay un escritorio debajo?» cuando quería
preguntar otra cosa.

### La pantalla de inicio estaba apagada, no rota

El botón grande, «Crear proyecto», salía **deshabilitado** en el teléfono. No
era el diseño: `disabled={!native}`, y `native` es `window.filmora.native`, que
en Android es `false` a propósito - detrás del puente no hay proceso principal,
y decir otra cosa haría que veintiocho sitios del pintor intentaran lo que
aquí no se puede hacer.

Pero crear un proyecto no necesita un proceso principal. Necesita **dónde
escribirlo**, y eso el navegador sí lo tiene: el OPFS, ficheros de verdad,
privados de la aplicación, que sobreviven a cerrarla y no piden permiso. Así
que la pregunta se ha partido en dos (`canStoreProjects`, en importMedia.ts) y
el almacenamiento de proyectos se ha escrito sobre OPFS
(src/android/proyectos.ts): crear, guardar, listar, abrir un reciente,
renombrar, olvidar y recuperar lo no guardado.

Medido después del cambio, en 767×360: el botón crea, el proyecto queda en el
índice, y el siguiente arranque ofrece «Untitled project 2» - lo que prueba que
la lista de recientes se lee de verdad y no de un hueco.

El primer intento nombró los ficheros con un UUID, con el argumento de que el
nombre visible vive en el índice. El título de la ventana salió
«e105555d-f43c-41a6-b5c4-d26771e48a51»: el nombre del fichero también se ve.

### Girar el teléfono dejaba el editor de escritorio dentro de 384 px

En una de las capturas el teléfono vertical mostraba el editor de **tres
paneles**, cortado por la derecha y sin las pestañas de abajo. No era ninguno
de los dos diseños de teléfono.

El WebView dispara su `resize` con el giro a medias: llega con el ancho de
antes y el alto de después. Leído una sola vez, en ese único aviso, el editor
se quedó con 780×767 - más de 600 de ancho y más de 480 de alto, que es la
clase del escritorio - y ahí se quedó, porque no llegó un segundo aviso.

Dos cambios (src/renderer/layout/useViewportSize.ts): la medida sale ahora de
la caja de `<html>` en vez de `window.innerWidth`, que con `overflow: hidden` y
`height: 100%` es el mismo número en un escritorio pero es la página ya
colocada; y se vuelve a mirar a los 0, 120 y 400 ms de cada aviso, así que un
giro que informa mal se corrige solo en medio segundo.

### De lado, media pantalla era negro

El visor se quedaba el 56 % del ancho fuera cual fuera el vídeo. Con un
proyecto 9:16 eso son 437 px de los 780 para una imagen de 186: 250 px de
barras negras, mientras el panel de al lado tenía 322 y las seis pestañas del
Inspector no cabían en ellos.

Ahora el ancho se le pregunta a la imagen: tan alta como la columna permita,
¿cuánto mide de ancho este proyecto? El 56 % pasa a ser el techo, y el suelo es
lo que la fila de transporte necesita para seguir entera (320 px). Un vídeo
vertical le devuelve al panel 106 px.

### Las filas de botones se cortaban por la mitad

Dos sitios, el mismo fallo. Las pestañas del Inspector son `flex-auto min-w-0`:
cuando no caben, todas encogen y la última palabra se parte - «Info» salía como
«In». Y la fila de herramientas de la línea de tiempo es `overflow-hidden`:
medido en una tableta de 800 px en vertical, **diez** controles quedaban
cortados y el peor se iba 388 px fuera. Voz, Ajuste, el mezclador y los
fotogramas clave no estaban escondidos: estaban detrás del borde, sin forma de
llegar a ellos.

Con el dedo, las dos filas se deslizan, que es lo que hace Android con sus
propias pestañas. Tres tropiezos antes de que funcionara, y los tres se han
dejado escritos en index.css porque los tres se repetirán:

1. `timeline-toolbar` ya existía como clase; la nueva se llamaba igual y pisaba
   la cabecera del panel.
2. `overflow-x: visible` junto a `overflow-y: hidden` **no es visible**: la
   norma lo convierte en `auto`. Tailwind pone `overflow-hidden` en los dos
   ejes, así que había que devolver los dos.
3. Y lo que costó encontrar: las reglas de este fichero salen **antes** que las
   utilidades de Tailwind (`.flex-1` en el byte 47309, el bloque de puntero
   grueso en el 30270). Una regla de una clase empata con una utilidad de una
   clase, y al empatar manda la última. Nombrando la clase dos veces deja de
   empatar.

### Exportar

Lo que faltaba no era el codificador: era el que pone las cajas.

El pintor ya comprime con WebCodecs, y en el escritorio ffmpeg **sólo
empaqueta** los trozos comprimidos que recibe. En Android el WebView trae el
mismo WebCodecs, y por debajo el mismo MediaCodec por hardware que usan los
editores de la Play Store. Así que se ha escrito el empaquetador MP4
(src/android/mp4.ts, 11 pruebas) y el motor que lo usa (src/android/exportar.ts),
y los ocho canales de exportación dejan de rechazarse.

El `mdat` se escribe a un fichero del OPFS según va llegando, con el tamaño a
cero, y se corrige al final: un minuto de 1080p a 10 Mb/s son 75 MB, y diez
minutos son 750 que un teléfono no tiene de sobra.

Medido en el navegador, de punta a punta: 60 fotogramas codificados con
WebCodecs salen como un MP4 de **2,000 s exactos a 640×360** que se carga,
busca a 1,0 s y decodifica un fotograma con color. Con sonido: un tono de 440 Hz
en estéreo entra como float32 y sale como AAC que `AudioContext` lee a 48 kHz,
dos canales, **2,005 s y pico 0,302** - se escribió 0,300.

#### Cómo se mide esto, y contra qué

Las pruebas propias de Android (CTS, `VideoEncoderDecoderTest`) miden el
codificador como **fotogramas entre segundos de reloj**, y la referencia de UL
para edición de vídeo cronometra el camino entero: decodificar, pasar por los
sombreadores, codificar y empaquetar. Es lo que mide esto, y se guarda con cada
exportación: `factorTiempoReal` = segundos de vídeo entre segundos de reloj.
Por encima de 1 va más rápido que mirarlo. En la primera medida, en el portátil,
salió **2,3×**.

Los editores de Android que se han mirado para esto: **LibreCuts** (en F-Droid,
H.264 por hardware), **OpenCut** y **Videomator** (MediaCodec + MediaMuxer
puros), **orbiter** (Media3 Transformer). Todos llegan al mismo sitio por el
mismo camino; lo que cambia aquí es que el camino lo recorre el WebView.

#### Lo que todavía no está medido

**Sacar el fichero del WebView.** Una descarga `blob:` no funciona en el WebView
de Android (tauri#10280, wry#349), así que la entrega va por el selector del
sistema (SAF) con los complementos de diálogo y de ficheros de Tauri, llamados
por el puente que Tauri inyecta siempre. Eso no se puede comprobar en el
navegador: hace falta el aparato. Pase lo que pase, el MP4 queda escrito en el
almacenamiento de la página, así que el trabajo no se pierde.

## Cuatro cerrojos en fila entre Export y un fichero (21 dic 2026)

El aviso fue de dos palabras —«no funciona exportar»— y detrás había cuatro
fallos distintos, cada uno capaz de parar el camino por sí solo. Ninguno se
veía desde el anterior, así que hubo que quitarlos en orden.

**1. El botón estaba apagado.** `disabled={!nativeAvailable}` en la barra de
título, el mismo error que tenía Crear proyecto en la pantalla de inicio y que
se había arreglado allí sin mirar aquí. Exportar no necesita proceso
principal: el WebView comprime con WebCodecs y `src/android/exportar.ts` pone
las cajas del MP4. Ahora la pregunta la hace `canExport()`, que el puente
contesta con `exportInPage`.

**2. El botón no cabía.** La fila pedía 473 px en una ventana de 384. Dos
causas sumadas. Una, `paddingRight` reservaba sitio para los botones de
ventana de Windows a través de `env(titlebar-area-*)`, que en Android no está
definido: el valor de respaldo daba **146 px** de relleno, el 38% de la barra.
Dos, el menú del logo y el de los tres puntos llaman a `appMenuInvoke`, que en
Android rechaza: 88 px de botones que no hacían nada. Quitando los tres, la
fila pide 377 y cabe; en horizontal el mismo relleno pasa a ser el de la barra
de navegación. En vertical no había forma de exportar porque el botón estaba
más allá del borde derecho.

**3. Abrir el diálogo tumbaba la aplicación.** Pantalla negra, y en la consola
`TypeError: Cannot read properties of undefined (reading 'find')`. El
`gpuReport` del puente devolvía `{ vendor, renderer, preference, blocked }`
cuando `GpuReport` es `{ devices, preference, appliedPreference, encoders }`;
el diálogo hace `gpu?.devices.find(...)` al pintarse y React se lleva por
delante el árbol entero. Arreglado en el puente, y además el diálogo ahora
pregunta con interrogante en cada paso, para que un informe incompleto
degrade en vez de matar la aplicación.

**4. «Elige antes la carpeta donde guardar», con la carpeta a la vista.**
Faltaba `resolveExportTarget`, que es quien convierte carpeta + nombre +
formato en la ruta final. Sin él `outputPath` se quedaba vacío y la primera
comprobación de `startExport` es `if (!folder || !settings.outputPath)`.

**Lo que la medición escondía.** La pantalla de inicio tampoco se movía con el
dedo: `.scf-home { overflow-y: auto }` empataba con el `overflow-hidden`
escrito en el elemento y, saliendo antes en el fichero, perdía. Mis
comprobaciones decían que sí se desplazaba porque `scrollHeight > clientHeight`
sigue siendo cierto con `overflow: hidden`, y porque asignar `scrollTop` desde
una prueba sigue funcionando. Desde fuera parecía que se movía; con el dedo no
se movía nada. **Para desplazamiento hay que comprobar `overflow` computado,
no la diferencia de alturas.** Y aparte, `.scf-home` es un flex en fila, así
que su columna se estiraba al alto de la línea (675 px con 2900 de contenido)
y todo lo que sobraba quedaba fuera de su caja: por eso el relleno de la barra
de navegación no protegía la fila del idioma. En el teléfono la pantalla pasa
a bloque.

**Comprobado de punta a punta en vertical, 384×767**, desde el botón Export:
1:00 de vídeo a 1920×1080, 1800 fotogramas, en 5,1 s de reloj —**11,7× el
tiempo real**—, y el MP4 resultante carga, dura 60,000 s exactos, mide
1920×1080 y busca al segundo 30.

## Barrido de toda la aplicación con un dedo (21 dic 2026)

Un recorrido sistemático en vez de ir por capturas: una función que, en cada
pantalla, busca tres cosas -contenido recortado sin forma de deslizarlo,
controles por debajo de 40 px que no estén envueltos en una fila mayor, y lo
que cae fuera del borde sin un carril que lo alcance- pasada por la pantalla
de inicio, las tres pestañas del editor, Ajustes, el mezclador y el buscador,
en vertical (384×767), apaisado (767×360) y tableta táctil (767×1024).

**Lo primero fue deshacer un error mío.** Al quitar el botón «…» de la barra
en Android lo di por muerto porque llamaba a `appMenuInvoke`. Cuatro de sus
seis entradas no lo llaman: Buscar, Mezclador y Ajustes son funciones del
pintor. Es decir, había dejado el teléfono sin manera de llegar a los ajustes
-y por tanto al idioma- una vez dentro del editor. Vuelve, con las dos que sí
necesitan proceso principal fuera. El sitio sale de apretar la barra en el
teléfono: separaciones de 2 px, sin rayitas, Export con menos aire y el hueco
central sin mínimo. El del logo sí se queda fuera: lo abre entero el proceso
principal.

**Lo que no se podía tocar.** Dos controles se pintan con `opacity-0` y sólo
aparecen al pasar el ratón, que un dedo nunca hace: la X que quita un
proyecto de recientes y la papelera de una plantilla. Ninguno tiene menú de
pulsación larga detrás, así que en el teléfono no había forma de quitar un
reciente. (El de borrar pista también es invisible y se queda así: la
pulsación larga sobre la cabecera ya abre un menú con «Eliminar pista».)

**Los seis colores de acento**, en Ajustes, eran círculos de 24 px. El primer
intento -dejar el dibujo y agrandar sólo la zona de toque con un
pseudoelemento- no funciona: donde esa zona pisa al vecino, el vecino está
pintado encima y se queda el toque. Medido, la zona útil quedaba en 13 px.
Ahora el botón mide 44 y el color se pinta en su caja de contenido, así que
el círculo sigue siendo de 24.

**La misma trampa, cuatro veces.** Las reglas de este fichero se imprimen
antes que las utilidades de Tailwind, así que una regla de una clase *empata*
con una utilidad y pierde. Pasó con `overflow-y` en la pantalla de inicio, con
el hueco de la fila de acentos, y con `width`/`height` de los círculos -donde
entró el relleno pero no el tamaño, y los colores quedaron pintados en 4 px:
seis puntos en vez de seis círculos-. **Si una declaración tiene utilidad
equivalente escrita en el elemento, la clase va dos veces.**

**Lo que el panel de pruebas no puede decir.** Por debajo de 768 px emula
dedo; por encima, no. Así que una tableta de 800 px se mide ahí como si
tuviera ratón y todas las reglas `pointer: coarse` salen apagadas: 60 falsos
positivos de 28 px y la fila de herramientas sin su carril. Para mirar una
tableta de verdad hay que usar 767×1024, que ya no es clase teléfono y sí
emula dedo. Ahí: cero recortes y cero fuera de pantalla.

## Nueve agarraderas en 30 px, y diecinueve diálogos más anchos que el teléfono (21 dic 2026)

### El marco de transformación en el visor

Lo que se ve al seleccionar un clip -la caja con sus agarraderas, para mover,
escalar y girar- estaba dibujado para un ratón y sólo para un ratón:
`HANDLE_CSS_PX = 7`. Siete píxeles en esta pantalla son menos de milímetro y
medio: no es que no reaccionara, es que no se podía acertar.

Tres cambios, todos sólo bajo `pointer: coarse`:

- **Dibujo**: 7 → 11 px, que es lo que pinta CapCut. El brazo del giro, 26 → 38,
  porque tiene que librar al pulgar que está en la agarradera de arriba.
- **Zona de toque**: un círculo transparente debajo de cada marca, con la misma
  función de arrastre. Círculo y no cuadrado: dos cuadrados separados un
  objetivo todavía se solapan por sus diagonales.
- **Umbral del arrastre**: 3 → 8 px. Un dedo no está quieto; a tres píxeles la
  imagen se movía cada vez que se la seleccionaba.

**El límite que hay que respetar.** Nueve agarraderas no caben todas a 48 px en
una caja pequeña, y dos zonas que se solapan son *peor* que dos pequeñas: SVG
le da el toque a la que se pintó al final, así que la primera deja de contestar
en silencio -la misma trampa que los círculos de acento-. Por eso
`gripGrabPx(base, coarse, vecina)` corta cada zona a la mitad de la distancia a
su vecina más cercana: justo donde las dos se tocan y ninguna se ha comido a la
otra. Y cuando el lado corto de la caja no llega a un objetivo entero (48 px),
las cuatro agarraderas de los lados -las que estiran un solo eje- no se dibujan:
en un bloque de título de 30 px de alto, nueve agarraderas dejaban 14 px a cada
una. Estirar un eje sigue estando en los campos de escala del inspector.

Medido en 384×767, con el dedo emulado:

| caja | agarraderas | zona de cada una |
| --- | --- | --- |
| título 146×28 | 5 (cuatro esquinas + giro) | 29 px, el giro 48 |
| título 234×67 | 9 | 33 px las esquinas, 38-48 los lados |

Antes: 7 px dibujados y 7 de zona, las nueve. Con las nueve forzadas en la caja
de 28 px de alto, las esquinas medían 14.

### Y los diálogos

`Dialog.tsx` reparte `widthClass` y cada diálogo pide los suyos **en píxeles
fijos**: 420, 440, 460, 480, 500, 520, 560, 640. Diecinueve de veinte. El
teléfono mide 384. Centrado, un cuadro de 440 cuelga 28 px por cada lado de una
pantalla que no tiene nada con qué desplazarse en horizontal: la ✕ fuera por un
lado y el botón principal fuera por el otro. El único que estaba bien es el de
exportación, que pide `min(980px, 95vw)`.

Un techo, no un reemplazo -el ancho que pide cada uno es el correcto donde hay
sitio-, y en `max-width`, que gana a `width` venga en el orden que venga:

```css
.scf-dialog.scf-dialog {
  max-width: calc(100vw - 1rem - var(--safe-left) - var(--safe-right));
  max-height: min(90vh, calc(100vh - 1rem - var(--safe-top) - var(--safe-bottom)));
}
```

La clase va dos veces por `max-h-[90vh]`, que pesa exactamente igual. La altura
sale 90vh en un escritorio -ahí las dos barras miden cero- y la ventana menos
sus barras en el teléfono, así que un pie de diálogo ya no puede quedar debajo
de la barra de navegación. El pie, además, ahora envuelve: tres botones
-"No guardar", Cancelar, Guardar- no caben seguidos en 368 px.

Medido en 384×767: Ajustes 368 px de ancho en x=8, nada de su contenido fuera
de la caja; "¿Guardar los cambios?" 368×175, los tres botones en una fila de 25
a 359 y de 44, 44 y 48 px de alto. Y un repaso de los catorce ficheros de
diálogo: ninguno lleva anchos fijos dentro del cuerpo, así que la regla sola los
arregla todos.

### Lo que se pasó

`vitest` 2176 en 177 ficheros. Baterías: `run` 127/127, `viewer-select` 9/9,
`touch` 28/28, `playhead-layers` 20/20, `interface-motion` 18/18,
`export-simple` 7/7, `android-arranque` 15/15.

## El menú largo acababa debajo de la barra de navegación (21 dic 2026)

Los menús se colocan desde un script (`ContextMenu.place`), y lo único que
tenían por límite era `innerWidth`/`innerHeight` con un margen de 8 px. En
Android la ventana va de borde a borde: `innerHeight` cuenta la franja de
detrás de la barra de estado y la de navegación como si fuera sitio. Así que
un menú abierto cerca del borde de abajo terminaba con sus últimas entradas
debajo de la barra -y el menú de pulsación larga es la única forma que tiene un
dedo de llegar a algunas cosas, "Eliminar pista" entre ellas-.

Los cuatro bordes ahora entran además por lo que ocupan las barras, y un menú
volcado -el que crece hacia arriba desde el punto- se sube además lo que haga
falta: volcado, el menú acaba *en* el punto, que es lo correcto hasta que el
punto mismo cae dentro de la franja de la barra.

**Cómo se leen las barras desde un script.** No se puede: una propiedad
personalizada que guarda un `env()` se devuelve como el texto
`env(safe-area-inset-top, 0px)`, no como una longitud. `safeInsets()` las mide
-una caja escondida cuyo relleno son las cuatro variables, leído como píxeles
usados- y lo hace **a través de las variables**, no de `env()` directamente,
por la misma razón por la que la interfaz las usa: `env()` no se puede fingir
desde la página y una prueba no tendría forma de poner ahí una barra de 48 px.

Medido en 390×844 con 40 arriba y 48 abajo, abriendo el menú de una pista a
10 px del borde inferior: antes de 536 a **834** -38 px por debajo del tope de
796-; ahora de 490 a **788**. Queda como comprobación 14 de `touch.mjs`.

## Seis fallos que sólo aparecieron con el teléfono enchufado (22 dic 2026)

Hasta aquí todo se había medido en el panel del navegador a 384 px con el
puntero grueso simulado. El `editor-v9` se probó por primera vez **en el
aparato** (SM-S948B, Android 17), hablando con su WebView por CDP:

```
adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>
```

El WebView del APK de depuración abre ese zócalo, así que desde el PC se puede
medir y pulsar sobre la aplicación que está corriendo en el teléfono. Ventana
real: **384×832 CSS**, dpr 3,75, `--safe-top: 40px`, `--safe-bottom: 48px`,
`(pointer: coarse)` cierto y `(hover: hover)` **falso**. Esa última es la que
destapó dos de los seis.

Lo que salió bien, y queda comprobado en el aparato y no por simulación:

- La pantalla de inicio **se desplaza con el dedo**: 0 → 649, que es su tope
  exacto. La fila del idioma acaba en 712 con la barra empezando en 784, y el
  selector nativo de Android se abre y cambia el idioma de verdad.
- El menú de pulsación larga: 9 entradas de 383 a 681, entero entre las dos
  barras, con «Eliminar pista» alcanzable.
- **Importar desde la galería funciona.** Se abre el selector de Android
  (Galería, Fotos, Drive) y el vídeo entra en la biblioteca.
- Ocho de las nueve agarraderas del gizmo contestan entre 37 y 48 px.

### 1. La agarradera de girar no se podía tocar

La novena contestaba **1 px por 1 px**, y en su propio centro la pulsación
caía en el selector de zoom que tiene detrás.

El brazo de girar mide 38 px para un dedo (26 para un ratón) y el lienzo del
gizmo sólo sobresale 20 del cuadro (14 para un ratón). Un `<svg>` recorta por
su propio borde, así que para **cualquier clip que llene el cuadro** -un vídeo
a escala 1, el caso normal- la agarradera se dibujaba fuera y se perdía
entera. No tenue, no a medias: no estaba. En el teléfono su geometría decía
y 84-97 y el lienzo empezaba en 109.

No se arregla ensanchando el lienzo: en vertical la imagen deja 8 px hasta la
barra de herramientas del visor, así que un lienzo bastante hondo para el
brazo se montaría encima de ella y le robaría las pulsaciones. **El brazo se
vuelve hacia dentro** cuando no cabe fuera, a la misma distancia del borde de
arriba. Comprobación 15 de `touch.mjs`: zona de 81×81 px, dentro del lienzo.

### 2. «Añadir medios» no hacía nada

En el teléfono sólo se monta **un panel**, y es la biblioteca la que escucha
`MENU_IMPORT_EVENT` y la que tiene el `input[type=file]`. Con la línea de
tiempo en pantalla la biblioteca no existe: la página no tenía ninguna entrada
de ficheros y el botón del visor vacío gritaba a un componente que no estaba.
Sin error, sin aviso, sin nada.

Ahora los botones de la página piden el **comando** (`menuCommand.ts`), no la
acción, y es el router de `App` -que siempre está montado- quien sabe que
«importar» necesita traer antes el panel. Y como en el teléfono «guardado» no
es un estado del panel sino que no existe, traerlo significa hacerlo el panel
en pantalla. La petición espera en un pestillo (`requestImport`), igual que ya
esperaban las pestañas de la biblioteca y por la misma razón.

### 3. El botón Atrás cerraba la aplicación

Pulsar Atrás con el menú de una pista abierto cerró el editor entero, proyecto
incluido. wry manda el Atrás al historial del WebView -`goBack()` si hay a
dónde ir, y si no deja que la actividad termine- y esta es una página que
nunca navega, así que **todos los Atrás eran el último**.

`backStack.ts`: una capa que se puede cerrar -menú, diálogo- empuja una
entrada mientras está abierta, y Atrás se la gasta a ella en vez de a la
aplicación. La entrada se devuelve cuando la capa se cierra por cualquier otro
camino, para que no quede ninguna muerta que haga que un Atrás no haga nada.
La invariante es una **cuenta**, no un orden: una entrada nuestra por capa
abierta, así cuadra aunque se cierre primero la de abajo. Seis casos en
`tests/BackButton.test.ts`.

### 4. Las filas del menú medían 28 px

La misma trampa que `h-control-dense` ya tenía documentada una talla más
abajo: `h-control` lleva los 28 px escritos dentro de la clase de Tailwind, y
la variable que el puntero grueso sube a 44 no la tocaba. Nueve filas de 28 px
-once milímetros- con «Eliminar pista» entre ellas. Un suelo en el bloque de
`(pointer: coarse)` las arregla todas de golpe.

### 5. «Pista de vídeo» se leía «Víde…»

La cabecera mide 103 px y el nombre salía recortado a unos 35, con media
cabecera vacía al lado. Lo que faltaba se lo llevaba el botón de borrar, que
es `opacity-0` hasta que pasas el ratón por encima: **en un teléfono no hay
ratón**, así que no aparecía nunca y aun así ocupaba sus 44 px.

`[data-hover-only] { display: none }` bajo puntero grueso. Lo que hacía está
en el menú de pulsación larga, que es como se llega a él con el dedo.

### 6. Dos objetivos que se saltó el barrido

Medidos en el aparato: el par rejilla/lista de la cabecera de la biblioteca,
**24×20 px**, y el deslizador del tamaño de miniatura, **64×16**. Suelo para
los dos; el deslizador conserva su ancho dibujado y crece sólo el sitio que
contesta.

## Por qué no exportaba: un esquema de URL, no los códecs (22 dic 2026)

Con el `editor-v10` en el teléfono, los cinco arreglos del día anterior
quedaron comprobados en el aparato (el giro llegó a 107,3° arrastrando con el
dedo; el menú a 44 px por fila; Atrás cerró menú y diálogo sin tocar la
aplicación; el nombre de pista pasó de ~35 a 83 px; «Añadir medios» desde la
línea de tiempo abrió el selector de Android y el vídeo entró). Entonces se
pulsó **Exportar**, y falló:

> no hay forma de comprobar qué fotograma de «20261221_202113.mp4» muestra el
> reproductor, así que la exportación se detuvo antes que arriesgar un
> fotograma equivocado. Convierte el clip a MP4 y vuelve a exportar.

El fichero ya era un MP4. El mensaje no mentía, pero señalaba al sitio
equivocado.

**Lo que no era.** Se midieron las capacidades del WebView del aparato:
`requestVideoFrameCallback` presente, `VideoDecoder` y `VideoEncoder`
presentes, y `VideoDecoder.isConfigSupported` dijo que sí tanto a
`avc1.42E01E` como a `hvc1.1.6.L93.B0` a 1920×1080. Ni los códecs, ni
WebCodecs, ni el fichero.

**Lo que era.** `SequentialVideoReader.ts`, una línea:

```ts
if (!url.startsWith('media:')) return null;
```

`media://` es el protocolo que sirve el proceso principal de Electron, y es el
que contesta a peticiones Range. En Android no hay proceso principal: un
fichero elegido allí es una URL `blob:`. Así que la puerta se cerraba para
**todos** los clips, siempre:

1. sin lector secuencial → ningún clip se decodifica por tablas, y cada uno
   cae al camino de «buscar y comprobar»;
2. ese camino pide los tiempos de los fotogramas a `presentationTimes`, que
   usa el mismo lector → null;
3. su único recurso es `filmora.videoFrameTimes`, que es **ffmpeg en el
   proceso principal** → tampoco existe en Android;
4. sin forma de comprobar el fotograma, una exportación estricta se niega
   antes que escribir uno que no puede avalar.

Tres capas de prudencia bien escritas, encadenadas a partir de una condición
sobre el esquema de la URL en vez de sobre los bytes.

**El arreglo.** `rangeFetch.ts` sabe ahora leer las dos cosas: un `media://`
por Range como siempre, y un `blob:` resolviéndolo una vez a su `Blob` y
cortándolo con `slice`, que lee de la misma manera del mismo disco -un blob
grande es almacenamiento de Chrome, en disco pasados unos megas- sin copiar el
fichero a memoria. `readableByRange()` sustituye a las dos comparaciones de
esquema que quedaban, en el lector de vídeo y en el de audio.

`tests/BlobRange.test.ts` construye un MP4 con ffmpeg y comprueba que los
tiempos de sus 60 fotogramas salen **idénticos** leídos por `blob:` y por
`media:`, que el blob se resuelve una sola vez por muchas lecturas, y que un
esquema que no se puede leer a trozos sigue diciendo que no.

**Lo que esto todavía no demuestra.** Que la exportación termine en el
teléfono. Quita el muro que la paraba en el primer fotograma, y el camino de
entrega está cableado entero -`plugin:dialog|save` y `plugin:fs|write_file`,
con `dialog:allow-save` y `fs:allow-write-file` en las capacidades y ambos
complementos registrados en `lib.rs`-, pero nada de eso se ha visto correr: el
teléfono se descolgó del USB dos veces, las dos justo después de trabajo
pesado de vídeo.

## Un segundo sordo, un vídeo mudo y un mezclador que no estaba (24 dic 2026)

Cuatro cosas de la Fase 3, todas encontradas midiendo y no mirando. El orden de
abajo es el orden en que aparecieron, que es también el de lo que más duele.

### El primer segundo después de abrir un proyecto no contestaba a nada

Una sonda que recorría la aplicación entera a 390x844 se paraba siempre en el
mismo sitio: tocaba la ficha «Medios» y no había selector de ficheros en el
documento quince segundos después. La ficha no se había abierto. Lo que la sonda
enseñó al preguntar por el botón:

```
+0ms    {"alcanza":false,"encima":"html"}
+150ms  {"alcanza":false,"encima":"html"}
+300ms  {"alcanza":false,"encima":"html"}
+600ms  {"alcanza":false,"encima":"html"}
+1000ms {"alcanza":true,"encima":"svg < button[phone-tab-media] < nav[phone-tabs]"}
```

`elementFromPoint` contestando `html` quiere decir que **dentro de la página no
hay nada que se pueda tocar**. Eso es lo que hace una transición de vista
mientras dura: el navegador enseña una foto y la página de debajo no recibe
nada. Y la ventana muerta no son los 480 ms de la animación (200 de salida, 280
de entrada): la transición captura, ejecuta el cambio -que al abrir un proyecto
es montar el editor entero dentro de `flushSync`- y sólo entonces anima.

Con ratón eso sale gratis, y por eso llevaba ahí desde que existen las
transiciones: la mano viaja, y cuando el dedo llega al botón hace rato que
terminó. Un dedo no viaja. Ya está en el cristal, y toca en cuanto aparece la
cosa.

Con `(pointer: coarse)` se aplica el cambio sin transición, que es el mismo
camino que ya tomaba «menos movimiento». Medido después: el botón contesta desde
+0 ms. La prueba de arranque reabre ahora el proyecto como un teléfono -pantalla
de teléfono y toque emulado por CDP- y lo vigila; comprobado que **falla si se
quita el arreglo**, que es lo único que hace útil a una prueba.

### La línea de tiempo era de bloques de color liso

`content:thumbs` y `content:peaks` -la tira de fotogramas y la onda- se pedían y
se rechazaban. El interruptor que decidía si pedirlas era:

```ts
typeof window.filmora?.contentPeaks === 'function'
```

En el puente de Android eso contesta que sí **a todo**, porque es un Proxy. Así
que se pedían las dos, se rechazaban las dos, y en el corte no había ni una
imagen de lo que lleva dentro ni una onda que enseñe dónde habla alguien.

Los dos canales están clasificados como *núcleo*, que quiere decir «esto se
contesta dentro de la página». Ahora:

- La tira la saca `src/renderer/media/pageClipContent.ts` con un `<video>`
  oculto, buscando fotograma a fotograma -la única manera que da el navegador-,
  uno cada dos segundos hasta 48, de 72 px de alto, en una cola de una sola fila
  para que importar diez ficheros no abra diez vídeos a la vez.
- La onda **no se toca**: donde no hay proceso principal ya la saca la
  reproducción del mismo buffer que descomprime de todas formas
  (`useAudioPlayback`, `peaksHere`, que mira este mismo interruptor). Medirla
  aparte era descomprimir cada sonido dos veces.

Y el vídeo de la prueba se genera ahora con una pista de sonido: uno mudo no
tiene onda que dibujar, y la primera versión de la comprobación era un fallo
inventado. Medido: 2 fotogramas de 128x72 y 2048 cubos de onda para un vídeo de
3 s, sin una línea de ffmpeg.

### Todo lo que se exportaba salía mudo

El MP4 que sale de la página no traía pista de sonido ninguna. Y la mezcla se
hacía entera -el diálogo decía «Rendering audio... 0:03 of 0:03»- antes de
tirarse a la basura. El rastro, puesto a mano en `codificarSonido`:

```
entrada: encoder=function trozos=1 muestreo=48000 canales=2
soporte=false
```

El codificador de AAC del sistema admite una lista corta y cerrada de calidades.
El de Windows -Media Foundation, que es lo que WebCodecs usa allí- sólo acepta
96, 128, 160 y 192 kbps a 48 kHz. Y `recommendedAudioBitrateKbps` pide **256**
para estéreo. `isConfigSupported` contestaba que no, `codificarSonido` devolvía
null, y el vídeo salía sin sonido sin decir una palabra.

Ahora se pide primero lo que quiere el proyecto y, si no entra, se baja por una
escalera: 192, 160, 128, 96. Un MediaCodec de Android admite más que el de
Windows, así que esto no rebaja a nadie; sólo deja de rendirse en el primer
«no». Y si de verdad no hay manera, se avisa, porque un vídeo mudo sin avisar es
lo peor de los dos mundos.

De paso: que no haya selector del sistema ya no se cuenta como avería. En un
navegador -y en las pruebas- no hay Tauri debajo, y el aviso salía con el texto
crudo de un `Error`, en español, dentro de una interfaz en inglés.

### «Mezclador» se marcaba en el menú y no pasaba nada

En la disposición de un panel el mezclador no se pintaba en ningún sitio: los
dos sitios donde va acoplado están dentro de ramas que en el teléfono no se
montan. El menú de los tres puntos lo ofrecía, se marcaba al tocarlo, y la
pantalla se quedaba igual. Ahora ocupa el panel, con su botón de cerrar, y tocar
cualquier ficha lo cierra y devuelve lo que había debajo.

Y la ficha de voz tiraba un error a la página: pedía `ttsStatus` sin coger el
rechazo, y en Android eso está apagado.

### Catorce miembros fuera del reparto

El generador del reparto (`tools/android-port/reparto-api.mjs`) sólo miraba la
línea del nombre del miembro, y el preload parte en dos las firmas largas. Se
quedaban fuera catorce, `projectsCreate`, `openProject`, `saveProjectAs`,
`projectsOpenRecent` y `resolveExportTarget` entre ellos: el puente los daba por
desconocidos y adivinaba su forma por el nombre. Ahora se mira hasta el
siguiente miembro. 150 → 164.

### Lo que hay ahora para probar el puerto sin el teléfono delante

| Batería | Qué responde | Hoy |
| --- | --- | --- |
| `npm run test:android:ui` | arranca, importa, guarda, cierra, reabre, y nada se queda fuera del reparto | 22/22 |
| `npm run test:android-export:ui` | exporta de verdad: saca el fichero del OPFS a disco y lo descodifica entero con ffmpeg | 9/9 |
| `npm run test:android-recorrido:ui` | el viaje entero con un dedo, y qué canales ha rechazado el puente | 8/8 |

El andamio común está en `tests/ui/android-webview.mjs`: servir el empaquetado
por HTTP y abrirlo en una ventana sin preload, con el dedo emulado.

Lo que la de exportación mide, que es lo que se preguntaba desde el principio:
un MP4 de 3,6 MB, `h264 1920x1080` con sus 90 fotogramas leídos uno a uno, `aac`
estéreo a 48 kHz, 2,98 s de los 3 pedidos. Que el diálogo diga «listo» no prueba
nada; esto sí.

**Lo que sigue sin demostrarse.** Nada de esto se ha visto en el teléfono: el
aparato lleva descolgado del USB desde el 22. Lo que queda por ver allí es el
selector del sistema (SAF) poniendo el fichero donde se elija, y cuánto tarda
una exportación de verdad en un MediaCodec en vez de en el Chromium de este
ordenador.

## Tres bibliotecas que no existían, y un buscador vacío (24 dic 2026, de noche)

Cuatro hallazgos más, todos del recorrido, y todos de la misma familia: cosas
que estaban en el código y no llegaban al dedo.

**Tres de las once bibliotecas.** El carril de la biblioteca es un `tablist`
vertical. Una regla de puntero grueso escrita para las filas de fichas
horizontales -para que el inspector pueda deslizar sus seis pestañas en vez de
cortar «Info» por la mitad- se aplicaba a todos los `tablist`, y a éste le
cambiaba el desplazamiento por el contrario. Medido a 390x844: el carril mide
339 px con 523 de fichas, computado `overflow: auto hidden`, y `e.scrollTop =
300` lo movía a 184. Es decir: se desplazaba por código y no con el dedo. Voz,
subtítulos y animación quedaban detrás del borde sin forma de llegar a ellas.

**El buscador de órdenes, vacío.** Se llena aplanando el modelo del menú de la
aplicación. Ese canal está clasificado como núcleo -se contesta en la página- y
no lo contestaba nadie, así que en el teléfono, donde no hay barra de menú ni
botón del logo, no había forma de llegar a lo que no estuviera en los tres
puntos o en una de las tres fichas. Ahora lo contesta `src/android/menu.ts` con
29 órdenes, y `appMenuInvoke` las reparte por donde ya se reparten las de los
botones de la página: sin esa segunda mitad el buscador salía lleno y el
mezclador no se abría al tocarlo.

**Dos promesas más sin coger.** `captionsStatus` y `mattesStatus`, por lo mismo
que `ttsStatus`: el puente es un Proxy, así que `if (!api?.loQueSea)` allí no
filtra nada y el rechazo acababa de error en la página al abrir esas fichas.

**Pantalla completa del visor.** La orden estaba en el menú y no hacía nada: el
código pedía al proceso principal que la ventana creciera y el aviso se perdía en
el puente, porque un `send` sin nadie detrás no se queja. Ahora, sin proceso
principal, usa el pantalla completa del navegador - el mismo camino que ya usaba
el visor cuando vive en una ventana aparte.

### Lo que aprendió la propia prueba

La primera versión de la comprobación de desbordes buscaba lo que se sale por
los lados, y resultó no poder fallar nunca: el armazón recorta, así que un
intruso de 600 px metido a propósito no asomó ni un píxel. Lo que de verdad
falla en un teléfono es lo contrario -lo recortado que no se puede traer- y
nada más cambiarla salieron las tres bibliotecas.

Y midiendo agarraderas hay que esperar a que se pare: los diálogos entran con un
muelle que los escala, y a los 2 s un botón de 40 px todavía medía 38. La
medición se hace ahora dos veces y sólo cuenta lo que sigue corto en las dos.

| Batería | Qué responde | Hoy |
| --- | --- | --- |
| `npm run test:android-recorrido:ui` | el viaje entero con un dedo, lo que no se alcanza, y qué canales ha rechazado el puente | 14/14 |

## La tableta, y arrastrar con el dedo (25 dic 2026, de madrugada)

Dos huecos del puerto que no cubría ninguna batería, y los dos se llenaron esta
noche.

**La clase de ventana de en medio.** Las otras tres baterías abren la ventana a
390x844 y a 844x390: un teléfono de pie y tumbado, las dos compactas. La de en
medio -600 a 839 px, una tableta de pie- no la tocaba ninguna, y ahí la interfaz
es otra: no hay fichas abajo, los paneles se pliegan solos y se abren como
cajones por encima de la imagen. `npm run test:android-tableta:ui` la recorre a
768x1024 y a 1024x768. Encontró que los cajones no se cerraban con el dedo -sólo
con Escape, que en una tableta no existe-, el nombre del proyecto en 28 px y la X
de un aviso en 24.

**Arrastrar un corte.** En un teléfono no hay otra forma de mover un corte de
sitio, y no lo probaba nadie: el recorrido tocaba, mantenía el dedo quieto y
pellizcaba. Ahora lo arrastra y mira el proyecto, del fotograma 0 al 45.

### Lo que hay que saber para medir una interfaz que se mueve

Las dos cosas que más tiempo costaron esta noche no eran fallos del editor, y
las dos son trampas de la medición:

| Lo que parecía | Lo que era |
| --- | --- |
| El arrastre con el dedo no movía el corte | Esperando a cada envío de evento, **cada uno tardaba tres segundos**: el menú del dedo quieto se abría a los 0,5 s y cancelaba el arrastre antes de que llegara el primer movimiento. Encolados y esperados juntos, el navegador los junta y el arrastre funciona. |
| El mezclador se salía 10 px por el borde | Pasa **dos segundos** en `translateX(16px)` con opacidad 0 y luego aparece de golpe en su sitio. Medido antes, parecía que no cabía. |
| Un botón de 40 px medía 38 | Un `matrix(0.96)` de la animación de entrada. `offsetHeight` mide el mando; `getBoundingClientRect`, lo que se ve. |

De ahí tres reglas que ahora están en el andamio: medir la maquetación y no la
pantalla, no acusar a una agarradera hasta que repita altura dos veces, y no
juzgar dónde está una caja hasta que haya llegado -ni transparente ni desplazada.

Y una comprobación nueva vale lo que vale su primer fallo: las dos primeras
versiones de esto no podían fallar, y la tercera encontró tres bibliotecas
inalcanzables.

### Lo que sigue sin poder probarse aquí

- `npm run test:screen-record:ui` se queda esperando la miniatura de la pantalla
  a capturar. La ventana de prueba va oculta a propósito, y oculta no hay
  miniatura que mirar. No es del puerto: no se puede comprobar sin enseñar una
  ventana.
- Del teléfono, lo de siempre: el selector del sistema poniendo el fichero donde
  se elija, y cuánto tarda de verdad una exportación en un MediaCodec.

## Salir al inicio sin perder nada, y menos cosas en pantalla (25 dic 2026)

Dicho así: «al salirse al inicio parece que no se guarda bien lo que lleve
editando», y «que sea más intuitiva, adaptada a celular, más simple y sencilla
en la visualización». Son dos cosas, y la primera eran dos fallos.

### Atrás se llevaba la aplicación

En el teléfono no hay más que Atrás para volver: con 390 px no hay barra de menú
ni flecha en la de arriba. Y Atrás, sin ningún menú ni diálogo abierto, no tenía
a dónde ir. `wry` lo manda al historial del WebView; esta página nunca navega;
así que cada Atrás era el último y terminaba la actividad, con lo que hubiera sin
guardar dentro.

Los menús y los diálogos ya sostenían una entrada del historial para que Atrás
los cerrara a ellos en vez de a la aplicación (`layout/backStack.ts`). Ahora el
editor sostiene otra: Atrás vuelve al inicio pasando por la pregunta de guardar,
y si se cancela la entrada se repone -una entrada gastada y no repuesta dejaría
el siguiente Atrás contra la aplicación otra vez.

### Y el guardado automático estaba apagado en el teléfono

Su guardia era `hasNativeBridge()`, es decir «¿hay proceso principal?». En
Android no lo hay, así que no corría ni a los cinco minutos ni nunca. Justo donde
más falta hace: allí la aplicación no la cierra el usuario, la cierra Android
cuando necesita memoria. Ahora la guardia es «¿hay dónde escribir?», y además
guarda al irse de la pantalla (`visibilitychange` a oculto y `pagehide`), que en
un teléfono es el momento y puede no haber otro. Con fichero lo escribe; sin
fichero todavía deja la instantánea que el inicio ofrece de vuelta.

La ventana de prueba no se puede esconder -Chromium la da por visible aunque lo
esté, y `Emulation.setPageVisibilityOverride` no existe en este CDP-, así que la
batería llama al mismo camino por su nombre (`__scfAutosave.now()`).

### Lo que se quitó de en medio

| Lo que había | Lo que hay |
| --- | --- |
| El carril de la biblioteca de pie: 62 px de los 390, once nombres en letra de 10 px, «Backgrou...» cortado y dos fichas por debajo del borde | Una fila cruzada arriba que se arrastra con el pulgar, y el panel con el ancho entero |
| Cuatro botones de «sacar el panel a otra ventana», uno por panel | Ninguno: en Android no hay segunda ventana. Uno de ellos le robaba el sitio a la papelera de la línea de tiempo |
| «Master» en una fila, y debajo otra vez con su cuenta, su regulador de tamaño y el par rejilla/lista | El nombre y la cuenta. La lista de carpetas vuelve en cuanto hay una subcarpeta |
| «Suelta más archivos aquí», 185 px de rectángulo de puntos | Una franja de 56 px que dice «Añadir más», con las palabras de un teléfono: aquí no se suelta nada ni hay Explorador |
| Miniaturas de 78 px, cuatro por fila | Tres por fila a 112, como las de CapCut |
| «Lín...» y un botón inútil ocupando 104 px de la barra de la línea de tiempo, con la papelera cortada al otro extremo | La barra entera para las herramientas |
| Cabeceras de pista de 104 px (27% de la línea) | 72, que es lo que mide «Video 1» |
| Sin proyectos todavía, una caja vacía de 256 px entre los botones y el formulario | Una línea |

Y un fallo que esto destapó: el carril cruzado se lleva 45 px de alto, y con
ellos la ficha de subtítulos dejó de caber. El tercer botón -«Pista de subtítulos
nueva»- quedaba fuera de alcance. Dos causas, las dos arregladas: una caja que
repartía alto sin ser `flex` (su hijo medía lo que medía su contenido y se salía
por arriba hasta un `overflow: hidden`), y el estado vacío de los paneles, que
centraba sin poder desplazarse -centrar lo que no cabe reparte lo que sobra por
arriba **y** por abajo, y lo de abajo no hay manera de alcanzarlo.

Lo encontró el recorrido con el dedo, no una mirada: ahora dice también **qué**
mando se queda fuera, que es lo que convirtió «92 px escondidos» en una línea de
código.

## La misma clave en cada versión (26 dic 2026)

Hasta la `editor-v13`, cada APK iba firmado con una clave distinta. No era una
decisión: Gradle, cuando construye en depuración y no encuentra
`~/.android/debug.keystore`, se inventa uno; y la máquina que compila en la nube
nace limpia cada vez. Android identifica una aplicación por el par
`applicationId` + clave, así que dos APK del mismo proyecto firmados con claves
distintas son, para el sistema, dos aplicaciones sin relación: no se instala uno
encima del otro -«App not installed»- y al desinstalar el viejo para poner el
nuevo se va con él su almacenamiento privado, que es donde viven los proyectos.

Es decir: justo lo que había que comprobar -que el trabajo sobrevive- era lo
único que la propia forma de publicar garantizaba que no pasara.

Ahora la clave se guarda una vez y se reutiliza. El secreto del repositorio
`ANDROID_DEBUG_KEYSTORE_B64` lleva un almacén PKCS12 en base64; el flujo lo
escribe en `~/.android/debug.keystore` antes de construir, que es exactamente
donde Gradle lo busca, con el alias `androiddebugkey` y la contraseña `android`
que esa ruta tiene por convención. No hace falta tocar el `build.gradle.kts` que
Tauri genera, y eso importa: ese fichero no está en el repositorio, lo crea
`tauri android init` en cada compilación, y parchearlo a golpe de `sed` se rompe
con cada versión de la plantilla.

Sin el secreto el flujo no falla: avisa y construye como antes, con una clave
inventada. Lo que sí falla es que la clave no sea la esperada. Después de
construir, el APK se lee con `apksigner verify --print-certs` -y con `keytool
-printcert -jarfile` si no hubiera `apksigner`- y la huella se compara con la
del almacén. Si no coinciden, el trabajo se cae ahí en vez de publicar un APK
que al instalarse vuelva a borrarlo todo. `apksigner` primero por una razón
concreta: lee las firmas v2 y v3, y `keytool` solo la v1, que un APK moderno
puede no llevar.

Las dos huellas se comparan normalizadas -sin dos puntos y en minúsculas-
porque `keytool` las escribe `38:C8:…` y `apksigner` `38c8…`.

Para poner el secreto, una sola vez: Settings → Secrets and variables →
Actions → New repository secret, nombre `ANDROID_DEBUG_KEYSTORE_B64`, y de
contenido el base64 del almacén. El almacén y su base64 están fuera del
repositorio, en `Release-betas/firma/`.

Y una advertencia que las notas de la publicación repiten: esto vale de la
primera versión firmada así en adelante. Viniendo de una anterior hay que
desinstalar una última vez, y lo que estuviera guardado se va con ella.

## El GIF, sin ffmpeg y sin MP4 por medio (26 dic 2026)

Era lo último que en el teléfono decía «aquí no». El GIF del escritorio son dos
pasadas de ffmpeg sobre un MP4 que se acaba de exportar: `palettegen` mira el
vídeo entero y saca 256 colores, `paletteuse` lo recorre otra vez aplicándolos.
En Android no hay ffmpeg, y el camino que parecía obvio -exportar el MP4 y
convertirlo- pide un demuxer y un decodificador enteros para deshacer lo que se
acaba de hacer.

El camino corto estaba a la vista desde el principio y no lo vi: el pintor ya
sabe entregar los fotogramas **sin comprimir**. Es el modo `rawvideo`, con el
que alimenta a ffmpeg en el escritorio, y se pide con `hardwareEncoder: 'none'`
-que es, literalmente, «que no comprima nadie»-. Un GIF trae su propia
compresión, así que no hace falta codificador de vídeo ninguno: los cuadros se
cuantizan y se escriben según salen. Sin fichero intermedio, sin pérdida doble y
sin memoria creciendo, porque lo que se guarda de cada cuadro son sus bytes ya
comprimidos y no su imagen.

`src/android/gif.ts`, con las tres piezas separadas para poder probarlas
sueltas: bajar el cuadro a la caja del GIF promediando; elegir 256 colores por
corte mediano y mandar cada píxel al suyo con difuminado de Floyd-Steinberg; y
el LZW de 1989. Paleta por cuadro y no una global para toda la película: una
global obliga a mirarla entera antes de empezar, que en un teléfono son decenas
de megas de cuadros en memoria, y además sale peor -una escena oscura no tiene
por qué compartir colores con la siguiente-.

Lo que hay que saber desde el principio es qué GIF se quiere, porque un cuadro
que no se guarda no vuelve: cuáles se quedan y de qué ancho. Va en
`gifTarget` de los ajustes de exportación, que en el escritorio nadie mira.

### El fallo que sólo se veía mirando

La primera versión pasó las pruebas de unidad y la batería entera -ffmpeg
descodificaba el GIF, 320x180, treinta cuadros, 2,9 s- y era basura: rayas
magenta y cian de lado a lado donde la fuente son barras de color planas. Lo
dijo el ojo, no una aserción.

La causa: el pintor dibuja **siempre a la medida del proyecto**
(`FrameRenderer.renderExact` usa su propio `frame`, que le pone el visor), y yo
estaba leyendo el cuadro con el ancho que decían los ajustes de la exportación
-640 cuando llegaban filas de 1920-. Cada fila empezaba donde no era. En el
escritorio no se nota porque es ffmpeg quien escala, y quien recibe el tamaño
aparte.

Así que el tamaño de origen se pasa ahora explícito en `gifTarget.source`, y
además se comprueba contra el número de píxeles que trae el cuadro: si no
cuadra, se deduce de la proporción, y si tampoco, se para con un error en vez de
escribir basura. La batería de exportación de Android lo cubre -el GIF sale a
disco y lo lee ffmpeg-, pero la lección es la de siempre: un formato de imagen
se comprueba mirándolo.

## Lo primero que ve quien lo abre, y dos frases de escritorio (26 dic 2026)

El recorrido de bienvenida -seis paradas con un foco encima de cada parte del
editor, la primera vez que se abre- **no apareció nunca en el teléfono**. No
estaba apagado a propósito. El puente de Android es un Proxy que fabrica una
función para cada miembro que no conoce, `automated` no estaba entre los que
conoce, y una función es cierta: `if (done || window.filmora?.automated)
return;` salía siempre por ahí.

Y si hubiera aparecido habría sido peor. De sus seis paradas, cuatro no existen
en un teléfono: los paneles se montan de uno en uno -el que diga la ficha de
abajo-, así que `[data-panel="media"]` sólo está cuando ya estás en Medios, y el
selector de espacios de trabajo no se monta nunca. El recorrido se habría
quedado sin nada que iluminar, oscureciendo la pantalla entera para contar que
los clips se sueltan con el ratón, que C corta, que M pone un marcador y que el
botón derecho enseña más cosas.

Ahora hay cinco paradas suyas -el visor, las tres fichas de abajo y Exportar-,
todas sobre algo que en un teléfono está de verdad en la pantalla, y contando el
gesto que sí se puede hacer: tocar Añadir en un medio, mantener pulsado un corte
para su menú. Arrastrar se sigue diciendo, porque arrastrar es exactamente lo
que se hace con el dedo; lo que se fue es el botón derecho, el doble clic y el
Explorador.

`tests/ui/android-bienvenida.mjs` lo comprueba: que sale, que son cinco, que
cada una ilumina algo con tamaño dentro de la pantalla, que la tarjeta no se
sale por los lados, y que ninguna explica un gesto de ratón. Las demás baterías
abren la página con `?automatizado=1` -el puente lo lee de la dirección, porque
aquí no hay preload que les pase nada- justo para que el recorrido no les caiga
encima; ésta la abre sin la consulta, que es como la abre un teléfono recién
instalado.

De paso, dos frases que seguían hablando de un escritorio donde se leían en un
teléfono: la línea de tiempo vacía decía «arrastra vídeo, audio o imágenes desde
la biblioteca o desde el Explorador» -no hay nada que arrastrar ni Explorador-, y
el visor vacío «impórtalos y arrástralos a la línea de tiempo». Ahora dicen la
ficha y el gesto que hay: Medios, y tocar Añadir.

Y la cabecera del diálogo: el de exportación lleva el título y tres botones, y
en 358 px el título se quedaba en «Ex...». Donde hay botones arriba y la ventana
es de una mano, el título se va a los lectores de pantalla -que es quien de
verdad lo necesita, porque `aria-labelledby` apunta ahí- y los botones se quedan
con el ancho entero.

## El APK se puede compilar aquí (27 dic 2026)

Dos sitios de este repositorio dicen que el APK se compila en la nube porque
«el Java de este Windows está roto»: la cabecera de `android-probe.yml`
-«su PipeImpl no consigue abrir la tubería que necesita cualquier selector NIO
("Unable to establish loopback connection")»- y, repitiéndolo, la de
`android-editor.yml`. El síntoma era verdad. La conclusión, no: no es el Java,
es *dónde* pone el socket.

`Pipe.open()` y `Selector.open()` fallan, pero un loopback TCP a mano funciona,
y los canales NIO a mano también. La excepción trae causa, y la causa lo dice
todo:

    Caused by: java.net.SocketException: Invalid argument: connect
        at java.base/sun.nio.ch.UnixDomainSockets.connect0(Native Method)

Desde JDK 17, `PipeImpl` pide primero un socket de **dominio Unix** -Windows 10
y 11 los admiten- y sólo cae al TCP si falla el `bind`. Aquí el `bind` funciona;
lo que falla es el `connect`. Al no fallar donde está escrito el repliegue, no
hay repliegue: falla la tubería, y con ella el selector y el demonio de Gradle.

El nombre del socket sale de `UnixDomainSocketsUtil.getTempDir()`, que mira
`NetProperties.get("jdk.net.unixdomain.tmpdir")` y, si no está, la variable
`TEMP`. Y probando carpeta por carpeta aparece el patrón:

| Carpeta | `bind` | `connect` |
|---|---|---|
| `%TEMP%` (`...\AppData\Local\Temp`) | bien | **Invalid argument** |
| una subcarpeta suya | bien | **Invalid argument** |
| `...\AppData\Local` y `...\AppData` | bien | **Invalid argument** |
| `C:\Users\defaultuser0\Desktop` | bien | bien |
| `C:\Windows\Temp` | bien | bien |

No es el nombre corto 8.3 de `%TEMP%` -la misma carpeta escrita entera falla
igual- ni un punto de análisis repetido: `fsutil` dice que no lo es. Es el
árbol de `AppData` entero, que en esta máquina lleva una ACL de caja de arena
(`CodexSandboxUsers`) y ahí el `connect` de AF_UNIX devuelve EINVAL. Fuera de
`AppData` funciona.

La propiedad `-Djdk.net.unixdomain.tmpdir=...` **no** sirve: `NetProperties`
lee `conf/net.properties` del JDK, no las propiedades del sistema. Lo que sirve
es la variable del proceso:

    TEMP='C:\Windows\Temp' TMP='C:\Windows\Temp'

Con eso, `Pipe.open: BIEN`, `Selector.open: BIEN`, y Gradle arranca.

### La receta, y lo que salió

Está en `tools/android-editor/compilar-aqui.sh`. Dos cosas más hicieron falta:

- **La plataforma.** La plantilla de Tauri pide `compileSdk 37`, que todavía no
  está publicada; aquí había la 35, y `tauri-plugin-dialog`, `tauri-plugin-fs`
  y `tauri-android` exigen 36 o más. El propio AGP se bajó la 36 y sus
  build-tools durante el primer intento, así que basta con poner 36 en el
  `build.gradle.kts` generado -que está en `.gitignore`, no se commitea-. Es
  lo mismo que hace el flujo cuando prueba de 37 hacia abajo.
- **La clave.** Gradle firma con `~/.android/debug.keystore`, y aquí no había
  ninguno, así que se copia el almacén estable antes de compilar.

Resultado: `app-universal-debug.apk`, 36 548 742 bytes (34,9 MB), `arm64-v8a`,
`com.danstook.scfeditor.debug`, `compileSdk`/`targetSdk` 36, firmado con
`38c8b3f69a0eb974786823954db42ffebb5fc2596422b43c4a5f56783c61a8d0`, que es la
huella del almacén estable. Comprobado con `apksigner verify --print-certs`,
que lee las firmas v2 y v3; `keytool -printcert -jarfile` sólo ve la v1 y aquí
no la hay.

Esto no quita el secreto `ANDROID_DEBUG_KEYSTORE_B64` de en medio: mientras no
esté puesto, el APK que publica una etiqueta sigue yendo con una clave inventada
por compilación. Lo que cambia es que ya no hace falta la nube para tener un APK
que se pueda probar en el teléfono.

### Lo que hay que hacer una vez, y duele

El APK instalado en el teléfono salió de la nube, firmado con una clave
inventada. Éste va con la clave estable. Android no deja instalar encima de otro
firmado distinto, así que esta vez hay que desinstalar antes, y lo guardado en
la versión anterior se va con ella. Es la última vez que pasa: a partir de este
APK, todos los firmados con el mismo almacén se instalan encima sin tocar los
proyectos.
