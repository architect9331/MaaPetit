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
    expect(env.PI_MAAPETIT_SELECTED_HWND).toBe('42');
    expect(JSON.parse(env.PI_MAAPETIT_SELECTED_WINDOW)).toMatchObject({
      windowName: 'PetitPlanet - Moonlight',
      className: 'SDL_app',
    });
  });
});
