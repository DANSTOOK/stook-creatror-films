/**
 * Pedirle un fichero al sistema sin diálogo nativo.
 *
 * Vive en el pintor y no en `src/android` porque lo usan los dos lados de la
 * misma carencia: abrir un proyecto (src/android/proyectos.ts) y volver a
 * vincular un medio que no está (src/renderer/media/relink.ts).
 *
 * En el escritorio esto es `dialog.showOpenDialog` del proceso principal. En
 * Android no hay proceso principal, pero sí hay un selector de ficheros: el del
 * propio sistema, que es el que abre un `<input type="file">` del WebView. Es
 * exactamente el mismo camino por el que ya entran los medios (el «+» de la
 * biblioteca), así que no hace falta ningún permiso nuevo ni ningún paquete.
 *
 * Lo único delicado es cuándo termina la espera. Un `<input type="file">` sólo
 * avisaba al elegir algo, y cancelar dejaba la promesa colgada para siempre -
 * con ella colgado el botón que la esperaba. Chromium manda `cancel` desde hace
 * tiempo, pero no se confía sólo en eso: volver a la ventana sin que haya
 * llegado un fichero también cuenta como cancelar.
 */

/** Un fichero elegido por el usuario, o null si no eligió ninguno. */
export function elegirFichero(acepta: string): Promise<File | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);

  return new Promise<File | null>((resolver) => {
    const entrada = document.createElement('input');
    entrada.type = 'file';
    entrada.accept = acepta;
    // Fuera de la vista, pero en el documento: un input suelto no abre el
    // selector en todos los WebView.
    entrada.style.cssText = 'position:fixed;left:-9999px;width:1px;height:1px;opacity:0';
    document.body.appendChild(entrada);

    let resuelto = false;
    const terminar = (fichero: File | null): void => {
      if (resuelto) return;
      resuelto = true;
      window.removeEventListener('focus', alVolver);
      entrada.remove();
      resolver(fichero);
    };

    // Volver a la ventana sin fichero: el usuario le dio a atrás. Con un
    // respiro, porque el evento `change` llega justo después del foco.
    function alVolver(): void {
      window.setTimeout(() => {
        if (!entrada.files?.length) terminar(null);
      }, 700);
    }

    entrada.addEventListener('change', () => terminar(entrada.files?.[0] ?? null), { once: true });
    entrada.addEventListener('cancel', () => terminar(null), { once: true });
    window.addEventListener('focus', alVolver);

    entrada.click();
  });
}
