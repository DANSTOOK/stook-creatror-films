/**
 * El arranque del editor en Android: el puente primero, el pintor después.
 *
 * El orden importa y no es un detalle de estilo. Hay módulos del pintor que
 * leen `window.filmora` al cargarse, no al usarse, así que si el import del
 * pintor se escribiera arriba del todo - que es donde lo pondría cualquiera -
 * se ejecutaría antes que esta línea y encontraría el puente sin poner. Por eso
 * el pintor se trae con un import dinámico, que es lo único que garantiza el
 * orden en un módulo de ES.
 */
import { installAndroidBridge } from './bridge';

installAndroidBridge();

void import('../renderer/main');
