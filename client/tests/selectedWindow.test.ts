import { describe, expect, it } from 'vitest';
import {
  findSelectedWindow,
  selectedWindowEnvVars,
  toSelectedWindowInfo,
} from '@/utils/selectedWindow';
import type { Win32Window } from '@/types/maa';

const window = (handle: number, window_name: string, class_name: string): Win32Window => ({
  handle,
  window_name,
  class_name,
});

describe('selectedWindow', () => {
  it('uses the saved handle while it still matches', () => {
    const selected = {
      handle: 7,
      windowName: 'PetitPlanet - Moonlight',
      className: 'SDL_app',
    };
    const windows = [
      window(7, 'PetitPlanet - Moonlight', 'SDL_app'),
      window(8, 'PetitPlanet - Moonlight', 'SDL_app'),
    ];
    expect(findSelectedWindow(windows, selected)?.handle).toBe(7);
  });

  it('rematches by title/class after a restart changed the handle', () => {
    const selected = {
      handle: 5,
      windowName: 'PetitPlanet - Moonlight',
      className: 'SDL_app',
    };
    expect(findSelectedWindow([window(8, 'PetitPlanet - Moonlight', 'SDL_app')], selected)?.handle).toBe(8);
  });

  it('does not accept a reused handle with a different window', () => {
    const selected = {
      handle: 5,
      windowName: 'PetitPlanet - Moonlight',
      className: 'SDL_app',
    };
    expect(findSelectedWindow([window(5, 'Notepad', 'Notepad')], selected)).toBeUndefined();
  });

  it('does not fall back to a parent window of the same class/process', () => {
    const selected = {
      handle: 5,
      windowName: 'PetitPlanet - Moonlight',
      className: 'SDL_app',
    };
    // The selected window is gone; a same-class menu window of the streaming
    // application exists. A class-only match must not be accepted.
    expect(
      findSelectedWindow([window(9, 'Moonlight V+ for PC', 'SDL_app')], selected),
    ).toBeUndefined();
  });

  it('requires both saved title and class to match', () => {
    const selected = {
      handle: 5,
      windowName: 'PetitPlanet - Moonlight',
      className: 'SDL_app',
    };
    const windows = [
      window(5, 'PetitPlanet - Moonlight', 'Qt6121QWindowIcon'),
      window(6, 'elcamx - Moonlight', 'SDL_app'),
    ];
    expect(findSelectedWindow(windows, selected)).toBeUndefined();
  });

  it('keeps a handle-only selection tied to that handle', () => {
    const selected = { handle: 5 };
    expect(findSelectedWindow([window(5, 'PetitPlanet - Moonlight', 'SDL_app')], selected)?.handle).toBe(5);
    expect(findSelectedWindow([window(6, 'PetitPlanet - Moonlight', 'SDL_app')], selected)).toBeUndefined();
  });

  it('does not guess between two identical windows without the saved handle', () => {
    const selected = { windowName: 'PetitPlanet - Moonlight', className: 'SDL_app' };
    const windows = [
      window(5, 'PetitPlanet - Moonlight', 'SDL_app'),
      window(6, 'PetitPlanet - Moonlight', 'SDL_app'),
    ];
    expect(findSelectedWindow(windows, selected)).toBeUndefined();
    // With the saved handle still present, that window wins.
    expect(
      findSelectedWindow(windows, { handle: 6, windowName: 'PetitPlanet - Moonlight', className: 'SDL_app' })?.handle,
    ).toBe(6);
  });

  it('accepts a class-only selection and rounds its title/class case and padding', () => {
    expect(
      findSelectedWindow([window(5, 'Moonlight', 'SDL_APP')], { className: ' SDL_app ' })?.handle,
    ).toBe(5);
    expect(
      findSelectedWindow([window(5, 'Été - Moonlight', 'SDL_app')], { windowName: 'été - moonlight' })
        ?.handle,
    ).toBe(5);
    expect(selectedWindowEnvVars({ className: 'SDL_app' })).toHaveProperty(
      'PI_MAAPETIT_SELECTED_WINDOW',
    );
  });

  it('means automatic detection when nothing is selected', () => {
    expect(findSelectedWindow([window(1, '星布谷地', 'UnityWndClass')], undefined)).toBeUndefined();
    expect(selectedWindowEnvVars(undefined)).toEqual({});
  });

  it('passes the selection to the Agent through PI_* variables', () => {
    const info = toSelectedWindowInfo(window(42, 'PetitPlanet - Moonlight', 'SDL_app'), 'C:\\moonlight.exe');
    expect(info).toEqual({
      handle: 42,
      windowName: 'PetitPlanet - Moonlight',
      className: 'SDL_app',
      processPath: 'C:\\moonlight.exe',
    });
    const env = selectedWindowEnvVars(info);
    expect(Object.keys(env)).toEqual(['PI_MAAPETIT_SELECTED_WINDOW']);
    expect(JSON.parse(env.PI_MAAPETIT_SELECTED_WINDOW)).toMatchObject({
      windowName: 'PetitPlanet - Moonlight',
      className: 'SDL_app',
    });
  });
});
