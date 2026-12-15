import allowNativeKeysPlugin from './allowNativeKeysPlugin';

/** Minimal Mousetrap stand-in exposing the prototype the plugin wraps. */
function makeMousetrap(originalReturn = false) {
  const original = jest.fn(() => originalReturn);
  function Mousetrap() {}
  Mousetrap.prototype.stopCallback = original;
  return { Mousetrap, original };
}

/** Builds `<parent><child/></parent>` in the document and returns both. */
function mount(parentAttributes = {}) {
  const parent = document.createElement('div');
  Object.entries(parentAttributes).forEach(([name, value]) => parent.setAttribute(name, value));

  const child = document.createElement('span');
  parent.appendChild(child);
  document.body.appendChild(parent);

  return { parent, child };
}

describe('allowNativeKeysPlugin', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('stops a hotkey that lands inside a modal dialog', () => {
    // A modal renders role="dialog" and focuses its content on open, so the
    // keydown target is the dialog or something inside it.
    const { child } = mount({ role: 'dialog' });
    const { Mousetrap } = makeMousetrap();
    allowNativeKeysPlugin(Mousetrap);

    expect(Mousetrap.prototype.stopCallback.call({}, {}, child, 'ctrl+c')).toBe(true);
  });

  it('stops every combo there, not just the clipboard ones', () => {
    // ctrl+a is the case a selection test could never reach: its native meaning
    // is select-all, so nothing is selected at the moment it is pressed.
    const { parent } = mount({ role: 'dialog' });
    const { Mousetrap } = makeMousetrap();
    allowNativeKeysPlugin(Mousetrap);

    ['ctrl+a', 'ctrl+v', 'ctrl+x', 'ctrl+shift+c', 'r'].forEach(combo => {
      expect(Mousetrap.prototype.stopCallback.call({}, {}, parent, combo)).toBe(true);
    });
  });

  it('stops a hotkey inside an element marked .ohif-text-select', () => {
    const { child } = mount({ class: 'ohif-text-select', tabindex: '-1' });
    const { Mousetrap } = makeMousetrap();
    allowNativeKeysPlugin(Mousetrap);

    expect(Mousetrap.prototype.stopCallback.call({}, {}, child, 'ctrl+c')).toBe(true);
  });

  it('lets a hotkey through everywhere else, so bound commands still fire', () => {
    // A viewport carries neither marker, and a text selection sitting elsewhere
    // in the document is no longer consulted, so its hotkeys are unaffected.
    const { child } = mount({ class: 'viewport-element' });
    const { Mousetrap, original } = makeMousetrap(false);
    allowNativeKeysPlugin(Mousetrap);

    expect(Mousetrap.prototype.stopCallback.call({}, {}, child, 'ctrl+c')).toBe(false);
    expect(original).toHaveBeenCalled();
  });

  it('forwards every argument Mousetrap passes, including the sequence', () => {
    const { Mousetrap, original } = makeMousetrap(false);
    allowNativeKeysPlugin(Mousetrap);

    const event = {};
    Mousetrap.prototype.stopCallback.call({}, event, document.body, 'ctrl+k', 'ctrl+k p');

    expect(original).toHaveBeenCalledWith(event, document.body, 'ctrl+k', 'ctrl+k p');
  });

  it('keeps the wrapped stopCallback in charge outside those regions', () => {
    // The pause plugin's stopCallback sits underneath this one: while paused it
    // returns true for every combo, and that must still win.
    const { Mousetrap } = makeMousetrap(true);
    allowNativeKeysPlugin(Mousetrap);

    expect(Mousetrap.prototype.stopCallback.call({}, {}, document.body, 'ctrl+c')).toBe(true);
  });

  describe('Enter and Space on a focused control', () => {
    // jsdom has no browser UI around the page, so whether the page itself has
    // focus is set by hand: it does, unless a test leaves it.
    let pageHasFocus;

    // Chrome fires no focus events while the page is unfocused: focus() still
    // moves focus, but the page hears about it only when it gets focus back.
    function holdBackFocusWhileAway(event) {
      if (!pageHasFocus) {
        event.stopImmediatePropagation();
      }
    }

    beforeEach(() => {
      pageHasFocus = true;
      jest.spyOn(document, 'hasFocus').mockImplementation(() => pageHasFocus);
      window.addEventListener('focusin', holdBackFocusWhileAway, true);
    });

    afterEach(() => {
      window.removeEventListener('focusin', holdBackFocusWhileAway, true);
      jest.restoreAllMocks();
    });

    /** Focus moves to the browser UI or another window. */
    function leavePage() {
      pageHasFocus = false;
      window.dispatchEvent(new Event('blur'));
    }

    /**
     * Focus comes back to the page, in Chrome's order: the page's own focus
     * event first, then focusin on whatever element has focus by then.
     */
    function returnToPage() {
      pageHasFocus = true;
      window.dispatchEvent(new Event('focus'));
      if (document.activeElement !== document.body) {
        document.activeElement.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      }
    }

    /** Installs the plugin; returns its stopCallback bound to a fake event. */
    function install() {
      const { Mousetrap, original } = makeMousetrap(false);
      allowNativeKeysPlugin(Mousetrap);
      const stop = (element, combo) =>
        Mousetrap.prototype.stopCallback.call({}, {}, element, combo);
      return { stop, original };
    }

    /** Dispatches a key event on whatever has focus, as a real key press would. */
    function key(type, name) {
      document.activeElement.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true }));
    }

    function mountButton() {
      const button = document.createElement('button');
      document.body.appendChild(button);
      return button;
    }

    function press(name) {
      key('keydown', name);
      key('keyup', name);
    }

    function pointerDownOn(element) {
      element.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    }

    /**
     * Mounts an element and focuses it the way a user would: `keyboard` presses
     * Tab, which moves focus between its keydown and keyup; `pointer` presses
     * the mouse on it first; `script` just calls focus() with no input before it.
     */
    function focusControl(tagName, attributes = {}, how = 'keyboard') {
      const element = document.createElement(tagName);
      Object.entries(attributes).forEach(([name, value]) => element.setAttribute(name, value));
      document.body.appendChild(element);

      if (how === 'keyboard') {
        key('keydown', 'Tab');
        element.focus();
        key('keyup', 'Tab');
      } else {
        if (how === 'pointer') {
          pointerDownOn(element);
        }
        element.focus();
      }

      return element;
    }

    it('hands Enter and Space back to the browser on a button reached with the keyboard', () => {
      const { stop, original } = install();
      const button = focusControl('button');

      expect(stop(button, 'enter')).toBe(true);
      expect(stop(button, 'space')).toBe(true);
      expect(original).not.toHaveBeenCalled();
    });

    it('covers ARIA controls such as menu items and role="button"', () => {
      const { stop } = install();

      [
        ['div', { role: 'menuitem', tabindex: '-1' }],
        ['span', { role: 'button', tabindex: '0' }],
      ].forEach(([tagName, attributes]) => {
        const element = focusControl(tagName, attributes);
        expect(stop(element, 'enter')).toBe(true);
      });
    });

    it('keeps the hotkey when the button was focused by a mouse click', () => {
      // Clicking a toolbar button leaves focus on it; Enter should still run
      // acceptPreview rather than click the button a second time.
      const { stop } = install();
      const button = focusControl('button', {}, 'pointer');

      expect(stop(button, 'enter')).toBe(false);
    });

    it('keeps the hotkey when other keys are pressed after the click', () => {
      // Click a panel tab, press v to flip, then Space to reset. Chromium's
      // :focus-visible starts matching the tab at the first key press, which
      // is why the plugin doesn't rely on it.
      const { stop } = install();
      const tab = focusControl('button', {}, 'pointer');
      press('v');
      press('+');

      expect(stop(tab, 'space')).toBe(false);
      expect(stop(tab, 'enter')).toBe(false);
    });

    it('counts Tab into the page from the browser UI, which sends the page no key events', () => {
      // Tab from the address bar: Chrome moves focus to the first control while
      // the page is still unfocused, then gives the page focus. A control that
      // a script focused while the user was away arrives the same way, so it
      // counts too; the plugin's comment explains that trade.
      const { stop } = install();
      const button = mountButton();
      leavePage();
      button.focus();
      returnToPage();

      expect(stop(button, 'enter')).toBe(true);
      expect(stop(button, 'space')).toBe(true);
    });

    it('counts Tab in from the browser UI after a control was clicked', () => {
      // Click a toolbar button, click the address bar, Tab back in: Chrome takes
      // focus off the clicked button and onto the first control.
      const { stop } = install();
      const clicked = focusControl('button', {}, 'pointer');
      const firstControl = mountButton();
      leavePage();
      firstControl.focus();
      returnToPage();

      expect(stop(firstControl, 'space')).toBe(true);
      expect(stop(clicked, 'space')).toBe(false);
    });

    it('keeps a clicked control on its hotkeys when focus returns to it from another window or tab', () => {
      const { stop } = install();
      const button = focusControl('button', {}, 'pointer');
      leavePage();
      returnToPage();

      expect(stop(button, 'space')).toBe(false);
    });

    it('keeps keyboard focus when focus returns to the same control', () => {
      const { stop } = install();
      const button = focusControl('button');
      leavePage();
      returnToPage();

      expect(stop(button, 'enter')).toBe(true);
    });

    it('treats a click into the page from outside as pointer focus', () => {
      const { stop } = install();
      const button = mountButton();
      leavePage();
      returnToPage();
      pointerDownOn(button);
      button.focus();

      expect(stop(button, 'space')).toBe(false);
    });

    it('gives Enter and Space back to the hotkeys once the pointer is used again', () => {
      const { stop } = install();
      const button = focusControl('button');
      const { child: viewport } = mount({ class: 'viewport-element' });
      pointerDownOn(viewport);

      expect(stop(button, 'space')).toBe(false);
    });

    it('keeps the hotkey when focus arrived with no user input', () => {
      // A script focusing a control on load, say, before the user has done anything.
      const { stop } = install();
      const button = focusControl('button', {}, 'script');

      expect(stop(button, 'enter')).toBe(false);
    });

    it('keeps other hotkeys working while a button has keyboard focus', () => {
      const { stop } = install();
      const button = focusControl('button');

      ['r', 'ctrl+z', 'esc', 'shift+enter'].forEach(combo => {
        expect(stop(button, combo)).toBe(false);
      });
    });

    it('keeps Enter and Space bound when focus is not on a control', () => {
      const { stop } = install();
      const viewport = focusControl('div', { class: 'viewport-element', tabindex: '0' });

      expect(stop(viewport, 'enter')).toBe(false);
      expect(stop(document.body, 'space')).toBe(false);
    });
  });

  it('tolerates a target with no closest(), such as document', () => {
    const { Mousetrap, original } = makeMousetrap(false);
    allowNativeKeysPlugin(Mousetrap);

    expect(Mousetrap.prototype.stopCallback.call({}, {}, document, 'ctrl+c')).toBe(false);
    expect(original).toHaveBeenCalled();
  });
});
