import { expect } from "@open-wc/testing";

import { keyboardManager } from "./keyboard-manager";

// Suite registration groups independent tests, not runtime logic.
// oxlint-disable-next-line max-lines-per-function
describe("keyboard-manager", () => {
  beforeEach(() => {
    keyboardManager.clear();
  });

  it("parsekey", () => {
    const mockEvent = (
      key: string,
      code: string,
      modifiers: {
        ctrl?: boolean;
        alt?: boolean;
        shift?: boolean;
        meta?: boolean;
      } = {},
    ) =>
      ({
        key,
        code,
        ctrlKey: modifiers.ctrl || false,
        altKey: modifiers.alt || false,
        shiftKey: modifiers.shift || false,
        metaKey: modifiers.meta || false,
      }) as KeyboardEvent;

    const tests = [
      // Regular keys
      [mockEvent("a", "KeyA"), "a"],
      [mockEvent("A", "KeyA", { shift: true }), "A"],
      [mockEvent("1", "Digit1"), "1"],
      [mockEvent("!", "Digit1", { shift: true }), "!"],

      // Special keys
      [mockEvent(" ", "Space"), "<Space>"],
      [mockEvent("Enter", "Enter"), "<CR>"],
      [mockEvent("Escape", "Escape"), "<Esc>"],
      [mockEvent("Tab", "Tab"), "<Tab>"],
      [mockEvent("Backspace", "Backspace"), "<BS>"],

      // Arrow keys
      [mockEvent("ArrowUp", "ArrowUp"), "<Up>"],
      [mockEvent("ArrowDown", "ArrowDown"), "<Down>"],

      // Function keys
      [mockEvent("F5", "F5"), "<F5>"],

      // Angle brackets and special chars
      [mockEvent("<", "Comma", { shift: true }), "<Lt>"],
      [mockEvent(">", "Period", { shift: true }), "<Gt>"],
      [mockEvent("|", "Backslash", { shift: true }), "<Bar>"],
      [mockEvent("\\", "Backslash"), "<Bslash>"],

      // With Ctrl
      [mockEvent("s", "KeyS", { ctrl: true }), "<C-s>"],
      [mockEvent("a", "KeyA", { ctrl: true }), "<C-a>"],
      [mockEvent(" ", "Space", { ctrl: true }), "<C-Space>"],
      [mockEvent("Enter", "Enter", { ctrl: true }), "<C-CR>"],

      // With Alt
      [mockEvent("x", "KeyX", { alt: true }), "<M-x>"],

      // Multiple modifiers
      [mockEvent("s", "KeyS", { ctrl: true, shift: true }), "<C-S-s>"],
      [mockEvent("p", "KeyP", { ctrl: true, alt: true }), "<C-M-p>"],
      [mockEvent("ArrowUp", "ArrowUp", { ctrl: true }), "<C-Up>"],
    ];

    tests.forEach(([event, expected]) => {
      const result = (keyboardManager as any).parseKey(event);
      expect(result).to.equal(expected);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("registered commands", () => {
    type Modifiers = { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean };
    const press = (key: string, modifiers: Modifiers = {}) =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key, cancelable: true, ...modifiers }),
      );
    const counter = () => {
      const handler = () => {
        handler.calls++;
      };
      handler.calls = 0;
      return handler;
    };

    it("runs a single-key command", () => {
      const handler = counter();
      keyboardManager.register("a", handler);
      press("a");
      expect(handler.calls).to.equal(1);
    });

    it("runs a sequence only when it is complete", () => {
      const handler = counter();
      keyboardManager.register("ab", handler);
      press("a");
      expect(handler.calls).to.equal(0);
      press("b");
      expect(handler.calls).to.equal(1);
    });

    it("runs the command whose ending matches a shared prefix", () => {
      const ab = counter();
      const ac = counter();
      keyboardManager.register("ab", ab);
      keyboardManager.register("ac", ac);
      press("a");
      press("c");
      expect([ab.calls, ac.calls]).to.deep.equal([0, 1]);
    });

    it("runs a prefix command after the timeout, and the longer one at once", async () => {
      const previous = keyboardManager.comboTimeoutDuration;
      keyboardManager.comboTimeoutDuration = 20;
      const a = counter();
      const ab = counter();
      keyboardManager.register("a", a);
      keyboardManager.register("ab", ab);

      press("a");
      press("b");
      expect([a.calls, ab.calls]).to.deep.equal([0, 1]);

      press("a");
      expect(a.calls).to.equal(0);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect([a.calls, ab.calls]).to.deep.equal([1, 1]);
      keyboardManager.comboTimeoutDuration = previous;
    });

    it("throws when the same command is registered twice", () => {
      keyboardManager.register("a", () => {});
      expect(() => keyboardManager.register("a", () => {})).to.throw(
        /already registered/,
      );
    });

    it("matches modifiers exactly", () => {
      const save = counter();
      const both = counter();
      keyboardManager.register("<C-s>", save);
      keyboardManager.register("<C-M-p>", both);
      press("s");
      expect(save.calls).to.equal(0);
      press("s", { ctrlKey: true });
      press("p", { ctrlKey: true, altKey: true });
      expect([save.calls, both.calls]).to.deep.equal([1, 1]);
    });

    it("runs sequences that start with or contain special keys", () => {
      const middle = counter();
      const start = counter();
      keyboardManager.register("a<CR>b<Esc>", middle);
      keyboardManager.register("<CR>ab", start);
      for (const key of ["a", "Enter", "b", "Escape"]) {
        press(key);
      }
      for (const key of ["Enter", "a", "b"]) {
        press(key);
      }
      expect([middle.calls, start.calls]).to.deep.equal([1, 1]);
    });

    it("stops running a command once it is unregistered", () => {
      const handler = counter();
      const unregister = keyboardManager.register("a<CR>b", handler);
      unregister();
      unregister();
      for (const key of ["a", "Enter", "b"]) {
        press(key);
      }
      expect(handler.calls).to.equal(0);
      expect(() => keyboardManager.register("a<CR>b", handler)).not.to.throw();
    });

    it("keeps sibling commands when one is unregistered", () => {
      const enter = counter();
      const escape = counter();
      const unregister = keyboardManager.register("a<CR>", enter);
      keyboardManager.register("a<Esc>", escape);
      unregister();
      press("a");
      press("Enter");
      press("a");
      press("Escape");
      expect([enter.calls, escape.calls]).to.deep.equal([0, 1]);
    });

    it("runs a prefix command at once after its extension is unregistered", () => {
      const a = counter();
      keyboardManager.register("a", a);
      const unregister = keyboardManager.register("a<CR>", () => {});
      unregister();
      press("a");
      expect(a.calls).to.equal(1);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("parseCommand", () => {
    it("simple string - single character", () => {
      const result = (keyboardManager as any).parseCommand("a");
      expect(result).to.deep.equal(["a"]);
    });

    it("simple string - multiple characters", () => {
      const result = (keyboardManager as any).parseCommand("abc");
      expect(result).to.deep.equal(["a", "b", "c"]);
    });

    it("single special key", () => {
      const result = (keyboardManager as any).parseCommand("<CR>");
      expect(result).to.deep.equal(["<CR>"]);
    });

    it("special key with characters before", () => {
      const result = (keyboardManager as any).parseCommand("a<CR>");
      expect(result).to.deep.equal(["a", "<CR>"]);
    });

    it("special key with characters after", () => {
      const result = (keyboardManager as any).parseCommand("<CR>b");
      expect(result).to.deep.equal(["<CR>", "b"]);
    });

    it("special key in the middle", () => {
      const result = (keyboardManager as any).parseCommand("a<CR>b");
      expect(result).to.deep.equal(["a", "<CR>", "b"]);
    });

    it("multiple special keys", () => {
      const result = (keyboardManager as any).parseCommand("<C-a><C-b>");
      expect(result).to.deep.equal(["<C-a>", "<C-b>"]);
    });

    it("complex command with multiple special keys and characters", () => {
      const result = (keyboardManager as any).parseCommand("a<CR>b<Esc>c");
      expect(result).to.deep.equal(["a", "<CR>", "b", "<Esc>", "c"]);
    });

    it("empty string returns empty array", () => {
      const result = (keyboardManager as any).parseCommand("");
      expect(result).to.deep.equal([]);
    });

    it("throws error on unclosed bracket", () => {
      expect(() => (keyboardManager as any).parseCommand("a<CR")).to.throw(
        /Unclosed bracket/,
      );
    });

    it("throws error on unclosed bracket at start", () => {
      expect(() => (keyboardManager as any).parseCommand("<CR")).to.throw(
        /Unclosed bracket/,
      );
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("handleKey execution", () => {
    it("single character command executes immediately", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };

      keyboardManager.commands = {
        children: {
          a: { _handler: handler },
        },
      };

      keyboardManager.handleKey("a");

      expect(executed).to.equal(true);
      expect(keyboardManager.currentSequence).to.deep.equal([]);
    });

    it("multi-character sequence executes after completion", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };

      keyboardManager.commands = {
        children: {
          a: {
            children: {
              b: {
                children: {
                  c: { _handler: handler },
                },
              },
            },
          },
        },
      };

      keyboardManager.handleKey("a");
      expect(executed).to.equal(false);

      keyboardManager.handleKey("b");
      expect(executed).to.equal(false);

      keyboardManager.handleKey("c");
      expect(executed).to.equal(true);
    });

    it("partial sequence interrupted resets", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };

      keyboardManager.commands = {
        children: {
          a: {
            children: {
              b: { _handler: handler },
            },
          },
        },
      };

      keyboardManager.handleKey("a");
      expect(keyboardManager.currentSequence).to.deep.equal(["a"]);

      keyboardManager.handleKey("x");
      expect(executed).to.equal(false);
      expect(keyboardManager.currentSequence).to.deep.equal([]);
    });

    it("branch node (has children) sets timeout", () => {
      return new Promise((resolve) => {
        keyboardManager.comboTimeoutDuration = 50;
        let executed = false;
        const handler = () => {
          executed = true;
        };

        keyboardManager.commands = {
          children: {
            a: {
              _handler: handler,
              children: {
                b: { _handler: () => {} },
              },
            },
          },
        };

        keyboardManager.handleKey("a");

        expect(executed).to.equal(false);

        setTimeout(() => {
          expect(executed).to.equal(true);
          resolve();
        }, 100);
      });
    });

    it("sequential commands execute independently", () => {
      let count = 0;
      const handler = () => {
        count++;
      };

      keyboardManager.commands = {
        children: {
          a: { _handler: handler },
          b: { _handler: handler },
        },
      };

      keyboardManager.handleKey("a");
      expect(count).to.equal(1);

      keyboardManager.handleKey("b");
      expect(count).to.equal(2);
    });

    it("invalid first character resets", () => {
      keyboardManager.commands = {
        children: {
          a: { _handler: () => {} },
        },
      };

      keyboardManager.handleKey("x");

      expect(keyboardManager.currentSequence).to.deep.equal([]);
    });

    it("empty command tree with input resets", () => {
      keyboardManager.commands = { children: {} };

      keyboardManager.handleKey("a");

      expect(keyboardManager.currentSequence).to.deep.equal([]);
    });

    it("typing same command twice executes twice", () => {
      let count = 0;
      const handler = () => {
        count++;
      };

      keyboardManager.commands = {
        children: {
          a: { _handler: handler },
        },
      };

      keyboardManager.handleKey("a");
      expect(count).to.equal(1);

      keyboardManager.handleKey("a");
      expect(count).to.equal(2);
    });

    it("partial sequence timeout resets", () => {
      return new Promise<void>((resolve) => {
        keyboardManager.comboTimeoutDuration = 50;

        keyboardManager.commands = {
          children: {
            a: {
              children: {
                b: { _handler: () => {} },
              },
            },
          },
        };

        keyboardManager.handleKey("a");
        expect(keyboardManager.currentSequence).to.deep.equal(["a"]);

        setTimeout(() => {
          expect(keyboardManager.currentSequence).to.deep.equal([]);
          resolve();
        }, 100);
      });
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("preventDefault behavior", () => {
    const mockEvent = (
      key: string,
      code: string,
      modifiers: {
        ctrl?: boolean;
        alt?: boolean;
        shift?: boolean;
        meta?: boolean;
      } = {},
    ) => {
      const preventDefaultFn = { called: false };
      return {
        key,
        code,
        ctrlKey: modifiers.ctrl || false,
        altKey: modifiers.alt || false,
        shiftKey: modifiers.shift || false,
        metaKey: modifiers.meta || false,
        preventDefault: () => {
          preventDefaultFn.called = true;
        },
        preventDefaultFn,
      } as any;
    };

    it("basic preventDefault with flag, without flag, and unmatched keys", () => {
      let executedWith = false;
      let executedWithout = false;
      const handlerWith = () => {
        executedWith = true;
      };
      const handlerWithout = () => {
        executedWithout = true;
      };

      keyboardManager.register("a", handlerWith, true);
      keyboardManager.register("b", handlerWithout, false);

      const eventA = mockEvent("a", "KeyA");
      (keyboardManager as any).onKeyDown(eventA);
      expect(executedWith).to.equal(true);
      expect(eventA.preventDefaultFn.called).to.equal(true);

      const eventB = mockEvent("b", "KeyB");
      (keyboardManager as any).onKeyDown(eventB);
      expect(executedWithout).to.equal(true);
      expect(eventB.preventDefaultFn.called).to.equal(false);

      const eventX = mockEvent("x", "KeyX");
      (keyboardManager as any).onKeyDown(eventX);
      expect(eventX.preventDefaultFn.called).to.equal(false);
    });

    it("multi-key sequence calls preventDefault on all keys", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };

      keyboardManager.register("abc", handler, true);

      const eventA = mockEvent("a", "KeyA");
      (keyboardManager as any).onKeyDown(eventA);
      expect(executed).to.equal(false);
      expect(eventA.preventDefaultFn.called).to.equal(true);

      const eventB = mockEvent("b", "KeyB");
      (keyboardManager as any).onKeyDown(eventB);
      expect(executed).to.equal(false);
      expect(eventB.preventDefaultFn.called).to.equal(true);

      const eventC = mockEvent("c", "KeyC");
      (keyboardManager as any).onKeyDown(eventC);
      expect(executed).to.equal(true);
      expect(eventC.preventDefaultFn.called).to.equal(true);
    });

    it("shared prefix - preventDefault takes precedence", () => {
      let executedXY = false;
      let _executedXZ = false;
      const handlerXY = () => {
        executedXY = true;
      };
      const handlerXZ = () => {
        _executedXZ = true;
      };

      keyboardManager.register("xy", handlerXY, false);
      keyboardManager.register("xz", handlerXZ, true);

      const eventX = mockEvent("x", "KeyX");
      (keyboardManager as any).onKeyDown(eventX);
      expect(eventX.preventDefaultFn.called).to.equal(true);

      const eventY = mockEvent("y", "KeyY");
      (keyboardManager as any).onKeyDown(eventY);
      expect(executedXY).to.equal(true);
      expect(eventY.preventDefaultFn.called).to.equal(true);
    });

    it("shared prefix - registration order independence", () => {
      let executedXY = false;
      let _executedXZ = false;
      const handlerXY = () => {
        executedXY = true;
      };
      const handlerXZ = () => {
        _executedXZ = true;
      };

      keyboardManager.register("xz", handlerXZ, true);
      keyboardManager.register("xy", handlerXY, false);

      const eventX = mockEvent("x", "KeyX");
      (keyboardManager as any).onKeyDown(eventX);
      expect(eventX.preventDefaultFn.called).to.equal(true);

      const eventY = mockEvent("y", "KeyY");
      (keyboardManager as any).onKeyDown(eventY);
      expect(executedXY).to.equal(true);
      expect(eventY.preventDefaultFn.called).to.equal(true);
    });
  });

  // Suite registration groups independent tests, not runtime logic.
  // oxlint-disable-next-line max-lines-per-function
  describe("Integration: onKeyDown → parseKey → handleKey flow", () => {
    const mockEvent = (
      key: string,
      code: string,
      modifiers: {
        ctrl?: boolean;
        alt?: boolean;
        shift?: boolean;
        meta?: boolean;
      } = {},
    ) =>
      ({
        key,
        code,
        ctrlKey: modifiers.ctrl || false,
        altKey: modifiers.alt || false,
        shiftKey: modifiers.shift || false,
        metaKey: modifiers.meta || false,
      }) as KeyboardEvent;

    it("simple key press executes handler", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };
      keyboardManager.register("a", handler);

      const event = mockEvent("a", "KeyA");
      (keyboardManager as any).onKeyDown(event);

      expect(executed).to.equal(true);
    });

    it("key sequence with Enter executes handler", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };
      keyboardManager.register("a<CR>", handler);

      const event1 = mockEvent("a", "KeyA");
      (keyboardManager as any).onKeyDown(event1);
      expect(executed).to.equal(false);

      const event2 = mockEvent("Enter", "Enter");
      (keyboardManager as any).onKeyDown(event2);
      expect(executed).to.equal(true);
    });

    it("Ctrl+s shortcut executes handler", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };
      keyboardManager.register("<C-s>", handler);

      const event = mockEvent("s", "KeyS", { ctrl: true });
      (keyboardManager as any).onKeyDown(event);

      expect(executed).to.equal(true);
    });

    it("complex sequence with modifiers and special keys", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };
      keyboardManager.register("g<C-a><CR>", handler);

      const event1 = mockEvent("g", "KeyG");
      (keyboardManager as any).onKeyDown(event1);
      expect(executed).to.equal(false);

      const event2 = mockEvent("a", "KeyA", { ctrl: true });
      (keyboardManager as any).onKeyDown(event2);
      expect(executed).to.equal(false);

      const event3 = mockEvent("Enter", "Enter");
      (keyboardManager as any).onKeyDown(event3);
      expect(executed).to.equal(true);
    });

    it("Control key press is ignored", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };
      keyboardManager.register("a", handler);

      const event = mockEvent("Control", "ControlLeft", { ctrl: true });
      (keyboardManager as any).onKeyDown(event);

      expect(executed).to.equal(false);
      expect(keyboardManager.currentSequence).to.deep.equal([]);
    });

    it("wrong sequence resets and doesn't execute", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };
      keyboardManager.register("abc", handler);

      const event1 = mockEvent("a", "KeyA");
      (keyboardManager as any).onKeyDown(event1);
      expect(keyboardManager.currentSequence).to.deep.equal(["a"]);

      const event2 = mockEvent("x", "KeyX");
      (keyboardManager as any).onKeyDown(event2);
      expect(keyboardManager.currentSequence).to.deep.equal([]);
      expect(executed).to.equal(false);
    });

    it("Shift+A produces uppercase A", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };
      keyboardManager.register("A", handler);

      const event = mockEvent("A", "KeyA", { shift: true });
      (keyboardManager as any).onKeyDown(event);

      expect(executed).to.equal(true);
    });

    it("special characters like < > are parsed correctly", () => {
      let executed = false;
      const handler = () => {
        executed = true;
      };
      keyboardManager.register("<Lt>", handler);

      const event = mockEvent("<", "Comma", { shift: true });
      (keyboardManager as any).onKeyDown(event);

      expect(executed).to.equal(true);
    });
  });
});
