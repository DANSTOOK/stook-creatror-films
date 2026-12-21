import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { existsSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * El pintor, empaquetado para un WebView de Android.
 *
 * Es la configuración de escritorio menos Electron: ni el proceso principal, ni
 * el preload, ni `vite-plugin-electron-renderer`, que es el que reescribe los
 * imports de Node para que funcionen dentro del pintor. Aquí no hay Node debajo,
 * así que un import de Node tiene que **fallar al compilar**: si se colara, el
 * fallo aparecería en el teléfono y no aquí.
 *
 * La entrada es index.android.html, que carga src/android/main.ts - el puente
 * antes que el pintor.
 */
const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@renderer': resolve(__dirname, 'src/renderer'),
  '@main': resolve(__dirname, 'src/main'),
};

export default defineConfig({
  resolve: { alias },
  assetsInclude: ['**/*.glsl'],
  plugins: [
    react(),
    {
      // La entrada se llama index.android.html para no pisar la de escritorio,
      // pero un WebView que abre una carpeta busca index.html. Se renombra al
      // acabar en vez de duplicar el HTML, que es la otra forma de hacerlo y
      // deja dos ficheros que se separan en cuanto alguien toca uno.
      name: 'scf-android-index',
      closeBundle() {
        const desde = resolve(__dirname, 'dist-android/index.android.html');
        if (existsSync(desde)) renameSync(desde, resolve(__dirname, 'dist-android/index.html'));
      },
    },
  ],
  build: {
    outDir: 'dist-android',
    // El WebView de Android 17 es Chromium reciente; el de un teléfono de dos
    // años, no tanto. 119 es el de Android 14, que es el suelo que la Fase 1
    // dice que hay que probar.
    target: 'chrome119',
    emptyOutDir: true,
    rollupOptions: { input: resolve(__dirname, 'index.android.html') },
  },
  server: { port: 5274 },
});
