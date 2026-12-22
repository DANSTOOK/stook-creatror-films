import type { MenuCommand } from '@shared/types/ipc';

/**
 * Asking for a menu command from inside the page.
 *
 * Under Electron the menu lives in the main process: a button in the page
 * calls `appMenuInvoke` and the command comes back to the one router in App.
 * On Android there is no menu and no bridge, so the same buttons had to do
 * the work themselves - and they did it badly. The viewer's "Add media"
 * shouted straight at the media panel, which on a phone is not mounted
 * unless it is the panel on screen: the button did nothing at all, with no
 * error to show for it.
 *
 * So the buttons ask for the COMMAND, here, and the router answers. It is the
 * router that knows a command needs a panel brought forward first.
 */
export const MENU_COMMAND_EVENT = 'scf:menu-command';

export function invokeMenuCommand(command: MenuCommand): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<MenuCommand>(MENU_COMMAND_EVENT, { detail: command }));
}
