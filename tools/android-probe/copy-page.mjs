// La página de la sonda vive en index.html, que es lo que se abre en un
// navegador sin empaquetar nada. Tauri necesita una carpeta que contenga
// SOLO lo que va dentro del APK, así que se copia ahí: apuntar frontendDist
// a esta carpeta metería node_modules y src-tauri en el paquete.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'dist'), { recursive: true });
copyFileSync(join(here, 'index.html'), join(here, 'dist', 'index.html'));
console.log('index.html -> dist/index.html');
