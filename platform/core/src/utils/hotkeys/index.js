import Mousetrap from 'mousetrap';
import pausePlugin from './pausePlugin';
import recordPlugin from './recordPlugin';
import allowNativeKeysPlugin from './allowNativeKeysPlugin';

recordPlugin(Mousetrap);
pausePlugin(Mousetrap);
// Registered after pausePlugin so its stopCallback wraps the pause check: while
// paused, still stop; otherwise stop only for keystrokes landing in a modal
// dialog or an `.ohif-text-select` region, where the browser's own keyboard
// behaviour should win.
allowNativeKeysPlugin(Mousetrap);

// mousetrap has no types. Exported through a const, its declaration is
// `any`; exported as the import itself, TypeScript writes a declaration that
// names the import without importing it.
const hotkeys = Mousetrap;

export default hotkeys;
