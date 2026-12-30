// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_LANGUAGES, UI_DICTIONARIES, getDictionary } from './i18n';
import {
  WORKSPACE_COPY,
  getCommandGroupLabel,
  getCommandLabel,
  getMenuLabel,
  getShortcutActionLabel,
} from './i18n-workspace';
import { MODES_COPY, getModesCopy } from './i18n-modes';
import { EDITOR_COPY, getEditorCopy } from './i18n-editor';
import { PANELS_COPY, getPanelsCopy } from './i18n-panels';
import {
  applyStudioPreferencesToRoot,
  isAppLanguage,
  isRtlLanguage,
  resetStudioPreferences,
  updateStudioPreferences,
  type AppLanguage,
} from './studio-preferences';
import { StudioErrorBoundary } from './ErrorBoundary';

afterEach(() => {
  window.localStorage.clear();
  resetStudioPreferences();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('data-language');
  document.documentElement.removeAttribute('data-dir');
  document.body.innerHTML = '';
});

function collectStrings(obj: unknown, path = ''): Array<{ path: string; value: unknown }> {
  if (typeof obj !== 'object' || obj === null) {
    return [{ path, value: obj }];
  }
  const out: Array<{ path: string; value: unknown }> = [];
  for (const [key, val] of Object.entries(obj)) {
    const nextPath = path ? `${path}.${key}` : key;
    if (typeof val === 'object' && val !== null) {
      out.push(...collectStrings(val, nextPath));
    } else {
      out.push({ path: nextPath, value: val });
    }
  }
  return out;
}

describe('6-language i18n and RTL preferences', () => {
  it('registers all six languages with complete non-empty dictionary entries', () => {
    const expectedIds: AppLanguage[] = ['en', 'fa', 'ar', 'zh', 'ko', 'ru'];
    expect(APP_LANGUAGES.map((l) => l.id)).toEqual(expectedIds);

    const englishKeys = collectStrings(UI_DICTIONARIES.en).map((entry) => entry.path);
    for (const id of expectedIds) {
      expect(isAppLanguage(id)).toBe(true);
      const dict = getDictionary(id);
      const entries = collectStrings(dict);
      expect(entries.map((entry) => entry.path)).toEqual(englishKeys);
      for (const entry of entries) {
        expect(typeof entry.value, `${id}.${entry.path}`).toBe('string');
        expect((entry.value as string).trim().length, `${id}.${entry.path}`).toBeGreaterThan(0);
      }
    }
    expect(isAppLanguage('de')).toBe(false);
  });

  it('marks only Persian and Arabic as RTL and syncs DOM attributes', () => {
    expect(isRtlLanguage('fa')).toBe(true);
    expect(isRtlLanguage('ar')).toBe(true);
    for (const ltr of ['en', 'zh', 'ko', 'ru'] as const) {
      expect(isRtlLanguage(ltr)).toBe(false);
    }

    const prefsFa = updateStudioPreferences({ language: 'fa' });
    applyStudioPreferencesToRoot(prefsFa);
    expect(document.documentElement.lang).toBe('fa');
    expect(document.documentElement.dataset.language).toBe('fa');
    expect(document.documentElement.dataset.dir).toBe('rtl');

    const prefsAr = updateStudioPreferences({ language: 'ar' });
    applyStudioPreferencesToRoot(prefsAr);
    expect(document.documentElement.dataset.dir).toBe('rtl');

    const prefsKo = updateStudioPreferences({ language: 'ko' });
    applyStudioPreferencesToRoot(prefsKo);
    expect(document.documentElement.lang).toBe('ko');
    expect(document.documentElement.dataset.dir).toBe('ltr');
  });

  it('renders StudioErrorBoundary recovery UI localized to the selected language', () => {
    updateStudioPreferences({ language: 'fa' });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

    function Boom(): never {
      throw new Error('Test workspace failure');
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        createElement(StudioErrorBoundary, null, createElement(Boom)),
      );
    });

    const fallback = container.querySelector('[data-testid="studio-error-boundary"]');
    expect(fallback).not.toBeNull();
    expect(fallback?.getAttribute('dir')).toBe('rtl');
    expect(fallback?.textContent).toContain('در محیط کار مشکلی پیش آمد');
    expect(fallback?.textContent).toContain('Test workspace failure');
    expect(container.querySelector('[data-testid="error-boundary-reload"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="error-boundary-reset-ui"]')).not.toBeNull();

    act(() => {
      root.unmount();
    });
    container.remove();
    spy.mockRestore();
  });

  it('registers complete workspace strings and localizes menus, commands, groups, and shortcuts', () => {
    const expectedIds: AppLanguage[] = ['en', 'fa', 'ar', 'zh', 'ko', 'ru'];
    const enKeys = Object.keys(WORKSPACE_COPY.en);
    for (const id of expectedIds) {
      const copy = WORKSPACE_COPY[id];
      expect(Object.keys(copy)).toEqual(enKeys);
      for (const [key, value] of Object.entries(copy)) {
        expect(typeof value, `${id}.ws.${key}`).toBe('string');
        expect((value as string).trim().length, `${id}.ws.${key}`).toBeGreaterThan(0);
      }
    }

    expect(getMenuLabel('fa', 'file', 'File')).toBe('فایل');
    expect(getMenuLabel('ar', 'edit', 'Edit')).toBe('تحرير');
    expect(getMenuLabel('zh', 'view', 'View')).toBe('视图');
    expect(getMenuLabel('ko', 'object', 'Object')).toBe('개체');
    expect(getMenuLabel('ru', 'file', 'File')).toBe('Файл');
    expect(getMenuLabel('en', 'file', 'File')).toBe('File');

    expect(getCommandLabel('fa', 'file.save', 'Save')).toBe('ذخیره');
    expect(getCommandLabel('ar', 'edit.undo', 'Undo')).toBe('تراجع');
    expect(getCommandLabel('zh', 'object.group', 'Group')).toBe('编组');
    expect(getCommandLabel('ko', 'view.zoom-fit', 'Zoom to Fit')).toBe('화면에 맞추기');
    expect(getCommandLabel('ru', 'file.export', 'Export…')).toBe('Экспорт…');
    expect(getCommandLabel('en', 'file.save', 'Save')).toBe('Save');

    expect(getCommandGroupLabel('fa', 'Object')).toBe('آبجکت');
    expect(getShortcutActionLabel('fa', 'Save project')).toBe('ذخیره پروژه');
    expect(getShortcutActionLabel('zh', 'Command Palette')).toBe('命令面板');
  });

  it('registers complete EcoMotion, EcoFlow, and EcoCode strings for all six languages', () => {
    const expectedIds: AppLanguage[] = ['en', 'fa', 'ar', 'zh', 'ko', 'ru'];
    const enKeys = Object.keys(MODES_COPY.en);
    for (const id of expectedIds) {
      const copy = getModesCopy(id);
      expect(Object.keys(copy)).toEqual(enKeys);
      for (const [key, value] of Object.entries(copy)) {
        expect(typeof value, `${id}.modes.${key}`).toBe('string');
        expect((value as string).trim().length, `${id}.modes.${key}`).toBeGreaterThan(0);
      }
    }

    expect(getModesCopy('fa').tabLayers).toBe('لایه‌ها');
    expect(getModesCopy('fa').emMotionPresets).toBe('الگوهای آماده انیمیشن');
    expect(getModesCopy('fa').efAddNode).toBe('افزودن نود');
    expect(getModesCopy('fa').cwSyncToDesign).toBe('همگام‌سازی با Design');
    expect(getModesCopy('ar').tabMotion).toBe('الحركة');
    expect(getModesCopy('zh').efAutoLayout).toBe('自动排列');
    expect(getModesCopy('ko').cwExport).toBe('내보내기');
    expect(getModesCopy('ru').emClips).toBe('Клипы');
    expect(getModesCopy('en').tabAssets).toBe('Assets');
  });

  it('registers complete core editor and EcoBot strings for all six languages', () => {
    const expectedIds: AppLanguage[] = ['en', 'fa', 'ar', 'zh', 'ko', 'ru'];
    const enKeys = Object.keys(EDITOR_COPY.en);
    for (const id of expectedIds) {
      const copy = getEditorCopy(id);
      expect(Object.keys(copy)).toEqual(enKeys);
      for (const [key, value] of Object.entries(copy)) {
        expect(typeof value, `${id}.editor.${key}`).toBe('string');
        expect((value as string).trim().length, `${id}.editor.${key}`).toBeGreaterThan(0);
      }
    }

    expect(getEditorCopy('fa').inspTitle).toBe('بازرس ویژگی‌ها');
    expect(getEditorCopy('fa').zoomOut).toBe('کوچک‌نمایی');
    expect(getEditorCopy('fa').ebAskPlaceholder).toBe('از EcoBot بپرسید…');
    expect(getEditorCopy('ar').inspFill).toBe('التعبئة');
    expect(getEditorCopy('zh').shortcutsTitle).toBe('键盘快捷键');
    expect(getEditorCopy('ko').inspEffects).toBe('효과');
    expect(getEditorCopy('ru').ebSettings).toBe('Настройки EcoBot');
    expect(getEditorCopy('en').inspTabDesign).toBe('Design');
  });

  it('registers complete Prototype, EcoMotion, Paint, EcoFlow preview, and EcoBot panel strings for all six languages', () => {
    const expectedIds: AppLanguage[] = ['en', 'fa', 'ar', 'zh', 'ko', 'ru'];
    const enKeys = Object.keys(PANELS_COPY.en);
    for (const id of expectedIds) {
      const copy = getPanelsCopy(id);
      expect(Object.keys(copy)).toEqual(enKeys);
      for (const [key, value] of Object.entries(copy)) {
        expect(typeof value, `${id}.panels.${key}`).toBe('string');
        expect((value as string).trim().length, `${id}.panels.${key}`).toBeGreaterThan(0);
      }
    }

    expect(getPanelsCopy('en').ebKeySaved).toBe('Key saved');
    expect(getPanelsCopy('fa').ppInteractions).toBe('تعامل‌ها');
    expect(getPanelsCopy('fa').prRestart).toBe('شروع مجدد');
    expect(getPanelsCopy('ar').geStiffness).toBe('الصلابة');
    expect(getPanelsCopy('zh').exTitle).toContain('EcoMotion');
    expect(getPanelsCopy('ko').pcSolid).toBe('단색');
    expect(getPanelsCopy('ru').ebTestConn).toBe('Проверить');
  });
});
