export default interface Hotkey {
  commandName: string;
  commandOptions?: Record<string, unknown>;
  context?: string;
  keys: string[];
  /** Alternate key combinations for the default shortcut, e.g. 'shift+del'. */
  aliases?: string[];
  label: string;
  isEditable?: boolean;
}
