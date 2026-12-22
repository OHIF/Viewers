import objectHash from 'object-hash';
import { hotkeys as mouseTrapAPI } from '../utils';
import Hotkey from './Hotkey';
import migrateOldHotkeyDefinitions from '../utils/hotkeys/migrateHotkeys';
import pubSubServiceInterface from '../services/_shared/pubSubServiceInterface';

type Keys = string | string[];

const PREFERRED_KEYS = 'user-preferred-keys';

/** The keys of a definition as one string, which is empty for a command without a key. */
function toCombination(keys?: Keys): string {
  return Array.isArray(keys) ? keys.join('+') : (keys ?? '');
}

/** The keys that the user chose, by the hash of their command. */
function readPreferredKeys(): Record<string, Keys> {
  return JSON.parse(localStorage.getItem(PREFERRED_KEYS) || '{}');
}

/**
 *
 *
 * @typedef {Object} HotkeyDefinition
 * @property {String} commandName - Command to call
 * @property {Object} commandOptions - Command options
 * @property {String} label - Display name for hotkey
 * @property {String[]} keys - Keys to bind; Follows Mousetrap.js binding syntax
 */
export class HotkeysManager {
  private _servicesManager: AppTypes.ServicesManager;
  private _commandsManager: AppTypes.CommandsManager;
  private isEnabled: boolean = true;
  public hotkeyDefinitions: Record<string, any> = {};
  public hotkeyDefaults: any[] = [];

  public static EVENTS: Record<string, string> = {
    HOTKEY_PRESSED: 'event::hotkeysManager:hotkeyPressed',
  };
  public EVENTS: Record<string, string>;
  public listeners: Record<
    string,
    Array<{ id: string; callback: (data: unknown) => void }> | undefined
  > = {};
  public subscribe: (
    eventName: string,
    callback: (data: unknown) => void
  ) => { unsubscribe: () => void };
  public _broadcastEvent: (eventName: string, callbackProps: unknown) => void;
  public _unsubscribe: (eventName: string, listenerId: string) => void;
  public _isValidEvent: (eventName: string) => boolean;

  constructor(
    commandsManager: AppTypes.CommandsManager,
    servicesManager: AppTypes.ServicesManager
  ) {
    this._servicesManager = servicesManager;
    this._commandsManager = commandsManager;

    this.EVENTS = HotkeysManager.EVENTS;
    this.subscribe = pubSubServiceInterface.subscribe.bind(this);
    this._broadcastEvent = pubSubServiceInterface._broadcastEvent.bind(this);
    this._unsubscribe = pubSubServiceInterface._unsubscribe.bind(this);
    this._isValidEvent = pubSubServiceInterface._isValidEvent.bind(this);

    // Check for old hotkey definitions format and migrate if needed
    migrateOldHotkeyDefinitions({
      generateHash: this.generateHash,
    });
  }

  /**
   * Exposes Mousetrap.js's `.record` method, added by the record plugin.
   *
   * @param {*} event
   */
  record(event) {
    return mouseTrapAPI.record(event);
  }

  cancel() {
    mouseTrapAPI.stopRecord();
    mouseTrapAPI.unpause();
  }

  /**
   * Disables all hotkeys. Hotkeys added while disabled will not listen for
   * input.
   */
  disable() {
    this.isEnabled = false;
    mouseTrapAPI.pause();
  }

  /**
   * Enables all hotkeys.
   */
  enable() {
    this.isEnabled = true;
    mouseTrapAPI.unpause();
  }

  /**
   * Returns commands to their default keys and forgets the keys that the user
   * chose for them, so that each mode uses its own again.
   *
   * @param hotkeyDefaults - The defaults of the active mode, unless given
   */
  restoreDefaultBindings(hotkeyDefaults: any[] = this.hotkeyDefaults) {
    this.setHotkeys(
      hotkeyDefaults.filter(definition => this._isRegistered(definition)),
      { persist: false }
    );

    const preferredKeys = readPreferredKeys();
    hotkeyDefaults.forEach(definition => delete preferredKeys[this.generateHash(definition)]);
    localStorage.setItem(PREFERRED_KEYS, JSON.stringify(preferredKeys));
  }

  /**
   *
   */
  destroy() {
    this.hotkeyDefaults = [];
    this.hotkeyDefinitions = {};
    mouseTrapAPI.reset();
  }

  /**
   * Stores the keys that the user chose, and binds them for the commands of the
   * active mode. Outside a mode, as in the worklist, it binds nothing: each mode
   * applies the stored keys when it starts.
   *
   * @param {HotkeyDefinition[] | Object} hotkeyDefinitions The definitions that the user edited
   */
  setUserHotkeys(hotkeyDefinitions: unknown[] | Record<string, unknown>) {
    const definitions = this.getValidDefinitions(hotkeyDefinitions);
    this._storeKeys(definitions);
    this.setHotkeys(
      definitions.filter(definition => this._isRegistered(definition)),
      { persist: false }
    );
  }

  /**
   * Returns the definitions with the keys that the user chose, if any.
   *
   * @param {HotkeyDefinition[] | Object} hotkeyDefinitions Contains hotkeys definitions
   * @returns {HotkeyDefinition[]}
   */
  getUserDefinitions(hotkeyDefinitions: unknown[] | Record<string, unknown>) {
    const preferredKeys = readPreferredKeys();
    return this.getValidDefinitions(hotkeyDefinitions).map(definition => {
      // An empty string is a choice too: the command has no key.
      const keys = preferredKeys[this.generateHash(definition)];
      return keys == null ? definition : { ...definition, keys };
    });
  }

  /** Register commands. A mode's own bindings must never become user preferences. */
  setHotkeys(
    hotkeyDefinitions: unknown[] | Record<string, unknown> = [],
    options?: { persist: boolean }
  ) {
    try {
      const definitions = this.getValidDefinitions(hotkeyDefinitions);
      definitions.forEach(definition => this.registerHotkeys(definition, options));
    } catch (error) {
      const { uiNotificationService } = this._servicesManager.services;
      uiNotificationService.show({
        title: 'Hotkeys Manager',
        message: 'Error while setting hotkeys',
        type: 'error',
      });
    }
  }

  generateHash(definition) {
    return objectHash({
      commandName: definition.commandName,
      commandOptions: definition.commandOptions || {},
    });
  }

  /**
   * Set default hotkey bindings. These
   * values are used in `this.restoreDefaultBindings`.
   *
   * @param {HotkeyDefinition[] | Object} [hotkeyDefinitions=[]] Contains hotkeys definitions
   */
  setDefaultHotKeys(hotkeyDefinitions: unknown[] | Record<string, unknown> = []) {
    const definitions = this.getValidDefinitions(hotkeyDefinitions);
    this.hotkeyDefaults = definitions;

    // A mode can define a command twice to give it another key. That is not a
    // choice of the user, and must not follow them into the other modes.
    this.setHotkeys(this.getUserDefinitions(definitions), { persist: false });
  }

  /**
   * Take hotkey definitions that can be an array or object and make sure that it
   * returns an array of hotkeys
   *
   * @param {HotkeyDefinition[] | Object} [hotkeyDefinitions=[]] Contains hotkeys definitions
   */
  getValidDefinitions(hotkeyDefinitions) {
    const definitions = Array.isArray(hotkeyDefinitions)
      ? [...hotkeyDefinitions]
      : this._parseToArrayLike(hotkeyDefinitions);

    // make sure isEditable is true for all definitions if not provided
    definitions.forEach(definition => {
      if (definition.isEditable === undefined) {
        definition.isEditable = true;
      }
    });

    return definitions;
  }

  /**
   * Take hotkey definitions that can be an array and make sure that it
   * returns an object of hotkeys definitions
   *
   * @param {HotkeyDefinition[]} [hotkeyDefinitions=[]] Contains hotkeys definitions
   * @returns {Object}
   */
  getValidHotkeyDefinitions(hotkeyDefinitions) {
    const definitions = this.getValidDefinitions(hotkeyDefinitions);
    const objectDefinitions = {};
    definitions.forEach(definition => {
      objectDefinitions[this.generateHash(definition)] = definition;
    });
    return objectDefinitions;
  }

  /**
   * It parses given object containing hotkeyDefinition to array like.
   * Each property of given object will be mapped to an object of an array. And its property name will be the value of a property named as commandName
   *
   * @param {HotkeyDefinition[] | Object} [hotkeyDefinitions={}] Contains hotkeys definitions
   * @returns {HotkeyDefinition[]}
   */
  _parseToArrayLike(hotkeyDefinitionsObj = {}) {
    const copy = { ...hotkeyDefinitionsObj };
    return Object.entries(copy).map(entryValue =>
      this._parseToHotKeyObj(entryValue[0], entryValue[1])
    );
  }

  /**
   * Return HotkeyDefinition object like based on given property name and property value
   * @param {string} propertyName property name of hotkey definition object
   * @param {object} propertyValue property value of hotkey definition object
   */
  _parseToHotKeyObj(propertyName, propertyValue) {
    return {
      commandName: propertyName,
      ...propertyValue,
    };
  }

  /**
   * (Unbinds and) binds the specified command to one or more key combinations.
   * When the hotkey combination is triggered, the command name and active contexts
   * are used to locate and execute the appropriate command.
   *
   * @param hotkey - The hotkey definition object.
   * @param options.persist - Whether new keys for a registered command are stored as the user's.
   * @throws {Error} Throws an error if no commandName is provided.
   */
  registerHotkeys(hotkeyDefinition: Hotkey, { persist = true } = {}): void {
    const { commandName, commandOptions = {}, context, keys } = hotkeyDefinition;
    if (!commandName) {
      throw new Error(`No command was defined for hotkey "${keys}"`);
    }

    const commandHash = this.generateHash({ commandName, commandOptions });
    const existingHotkey = this.hotkeyDefinitions[commandHash];

    // If the hotkey has already been registered with the same keys, skip re-registration.
    if (existingHotkey && toCombination(existingHotkey.keys) === toCombination(keys)) {
      console.debug('HotkeysManager: Identical hotkey registration skipped.');
      return;
    }

    this.hotkeyDefinitions[commandHash] = { ...hotkeyDefinition, commandOptions };

    if (existingHotkey) {
      if (persist) {
        this._storeKeys([hotkeyDefinition]);
      }
      this._releaseKeys(existingHotkey);
    }

    this._bindHotkeys(commandName, commandOptions, context, keys);
  }

  private _isRegistered(hotkeyDefinition): boolean {
    return !!this.hotkeyDefinitions[this.generateHash(hotkeyDefinition)];
  }

  private _storeKeys(hotkeyDefinitions) {
    if (!hotkeyDefinitions.length) {
      return;
    }
    const preferredKeys = readPreferredKeys();
    hotkeyDefinitions.forEach(definition => {
      preferredKeys[this.generateHash(definition)] = definition.keys ?? '';
    });
    localStorage.setItem(PREFERRED_KEYS, JSON.stringify(preferredKeys));
  }

  /**
   * Frees the previous keys of a command. If another command has the same keys
   * now, as in a swap of two hotkeys, they go to that command.
   */
  private _releaseKeys({ commandName, keys }) {
    const owner = Object.values(this.hotkeyDefinitions)
      .filter(definition => toCombination(definition.keys) === toCombination(keys))
      .at(-1);
    if (owner) {
      this._bindHotkeys(owner.commandName, owner.commandOptions, owner.context, owner.keys);
    } else {
      this._unbindHotkeys(commandName, keys);
    }
  }

  /**
   * Binds one or more set of hotkey combinations for a given command
   *
   * @private
   * @param {string} commandName - The name of the command to trigger when hotkeys are used
   * @param {string[]} keys - One or more key combinations that should trigger command
   * @returns {undefined}
   */
  _bindHotkeys(commandName, commandOptions = {}, context, keys) {
    const combinedKeys = toCombination(keys);
    if (!combinedKeys) {
      return;
    }

    mouseTrapAPI.bind(combinedKeys, evt => {
      // A focused control can consume navigation keys. In particular, Home
      // and End on a cine slider change the phase, not the image slice.
      if (evt.defaultPrevented) {
        return;
      }
      evt.preventDefault();
      evt.stopPropagation();
      this._commandsManager.runCommand(commandName, { evt, ...commandOptions }, context);
      this._broadcastEvent(HotkeysManager.EVENTS.HOTKEY_PRESSED, {
        commandName,
        commandOptions,
        keys: combinedKeys,
        context,
        evt,
      });
    });
  }

  /**
   * unbinds one or more set of hotkey combinations for a given command
   *
   * @private
   * @param {string} commandName - The name of the previously bound command
   * @param {string[]} keys - One or more sets of previously bound keys
   * @returns {undefined}
   */
  _unbindHotkeys(commandName, keys) {
    const combinedKeys = toCombination(keys);
    if (combinedKeys) {
      mouseTrapAPI.unbind(combinedKeys);
    }
  }
}

export default HotkeysManager;
